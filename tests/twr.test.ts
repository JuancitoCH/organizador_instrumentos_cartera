import { describe, expect, it } from 'vitest';
import { EngineError, type EngineErrorCode } from '../src/engine/errors';
import { computeTWR } from '../src/engine/twr';
import type { ExternalFlow, Snapshot } from '../src/engine/types';

let sequence = 0;

function makeSnapshot(date: string, totalValueUsd = '1000'): Snapshot {
  return {
    date,
    totalValueUsd,
    totalCostUsd: '0',
    realizedPnlUsd: '0',
    unrealizedPnlUsd: '0',
    twr: '0',
    fxByPlatform: {},
    positions: [],
  };
}

function makeFlow(overrides: Partial<ExternalFlow> = {}): ExternalFlow {
  sequence += 1;
  return {
    id: `flow-${sequence}`,
    date: '2026-01-01',
    amountUsd: '0',
    ...overrides,
  };
}

function captureError(fn: () => unknown): EngineError {
  try {
    fn();
  } catch (error) {
    if (error instanceof EngineError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the function to throw an EngineError.');
}

function expectErrorCode(fn: () => unknown, code: EngineErrorCode): EngineError {
  const error = captureError(fn);
  expect(error.code).toBe(code);
  return error;
}

describe('computeTWR', () => {
  it('chains a start-of-day contribution (acceptance test 7)', () => {
    const result = computeTWR(
      [makeSnapshot('2026-01-01', '1000'), makeSnapshot('2026-01-31', '1650')],
      [makeFlow({ date: '2026-01-31', amountUsd: '500' })],
    );

    expect(result.twr).toBe('0.1');
    expect(result.periods).toEqual([
      { from: '2026-01-01', to: '2026-01-31', returnPct: '10' },
    ]);
  });

  it('sorts snapshots and chains multiple periods', () => {
    const snapshots = [
      makeSnapshot('2026-03-01', '1155'),
      makeSnapshot('2026-01-01', '1000'),
      makeSnapshot('2026-02-01', '1100'),
    ];

    const result = computeTWR(snapshots, [
      makeFlow({ date: '2026-02-01', amountUsd: '100' }),
      makeFlow({ date: '2026-03-01', amountUsd: '-50' }),
    ]);

    // Period 1: 1,100 / (1,000 + 100) - 1 = 0.
    // Period 2: 1,155 / (1,100 - 50) - 1 = 0.10.
    expect(result.twr).toBe('0.1');
    expect(result.periods).toEqual([
      { from: '2026-01-01', to: '2026-02-01', returnPct: '0' },
      { from: '2026-02-01', to: '2026-03-01', returnPct: '10' },
    ]);
  });

  it('assigns a flow dated between snapshots to the next interval', () => {
    const result = computeTWR(
      [makeSnapshot('2026-01-01', '1000'), makeSnapshot('2026-01-31', '1650')],
      [makeFlow({ date: '2026-01-15', amountUsd: '500' })],
    );

    expect(result.twr).toBe('0.1');
    expect(result.periods[0]?.returnPct).toBe('10');
  });

  it('ignores flows on or before the first snapshot as initial capital', () => {
    const result = computeTWR(
      [makeSnapshot('2026-01-31', '1000'), makeSnapshot('2026-02-28', '1100')],
      [
        makeFlow({ date: '2025-12-31', amountUsd: '50000' }),
        makeFlow({ date: '2026-01-31', amountUsd: '50000' }),
      ],
    );

    expect(result.twr).toBe('0.1');
    expect(result.periods).toEqual([
      { from: '2026-01-31', to: '2026-02-28', returnPct: '10' },
    ]);
  });

  it('returns zero TWR and no periods for empty or single-snapshot input', () => {
    expect(computeTWR([], [])).toEqual({ twr: '0', periods: [] });

    expect(
      computeTWR([makeSnapshot('2026-01-01', '1000')], [
        makeFlow({ date: '2026-01-31', amountUsd: '500' }),
      ]),
    ).toEqual({ twr: '0', periods: [] });
  });

  it('computes the plain return when there are no external flows', () => {
    const result = computeTWR(
      [makeSnapshot('2026-01-01', '1000'), makeSnapshot('2026-01-31', '1200')],
      [],
    );

    expect(result.twr).toBe('0.2');
    expect(result.periods[0]?.returnPct).toBe('20');
  });

  it('rejects a non-positive adjusted starting value', () => {
    const error = expectErrorCode(
      () =>
        computeTWR(
          [makeSnapshot('2026-01-01', '100'), makeSnapshot('2026-01-31', '0')],
          [makeFlow({ date: '2026-01-31', amountUsd: '-150' })],
        ),
      'INVALID_TWR_BASE',
    );

    expect(error.details['from']).toBe('2026-01-01');
    expect(error.details['to']).toBe('2026-01-31');
    expect(error.details['startValueUsd']).toBe('100');
    expect(error.details['flowsUsd']).toBe('-150');
    expect(error.details['adjustedStartUsd']).toBe('-50');

    expectErrorCode(
      () =>
        computeTWR(
          [makeSnapshot('2026-01-01', '0'), makeSnapshot('2026-01-31', '10')],
          [],
        ),
      'INVALID_TWR_BASE',
    );
  });

  it('rejects duplicate snapshot dates', () => {
    const error = expectErrorCode(
      () =>
        computeTWR(
          [makeSnapshot('2026-01-01', '1000'), makeSnapshot('2026-01-01', '1100')],
          [],
        ),
      'DUPLICATE_SNAPSHOT',
    );

    expect(error.details['date']).toBe('2026-01-01');
  });

  it('validates snapshot and flow fields', () => {
    expectErrorCode(
      () => computeTWR([makeSnapshot('2026-02-30')], []),
      'INVALID_DATE',
    );
    expectErrorCode(
      () => computeTWR([makeSnapshot('2026-01-01', 'not-a-number')], []),
      'INVALID_DECIMAL',
    );
    expectErrorCode(
      () =>
        computeTWR(
          [makeSnapshot('2026-01-01'), makeSnapshot('2026-01-31')],
          [makeFlow({ date: '2026-13-01' })],
        ),
      'INVALID_DATE',
    );
    expectErrorCode(
      () =>
        computeTWR(
          [makeSnapshot('2026-01-01'), makeSnapshot('2026-01-31')],
          [makeFlow({ date: '2026-01-15', amountUsd: 'abc' })],
        ),
      'INVALID_DECIMAL',
    );
  });

  it('does not mutate the input snapshot order', () => {
    const snapshots = [
      makeSnapshot('2026-02-01', '1100'),
      makeSnapshot('2026-01-01', '1000'),
    ];

    computeTWR(snapshots, []);

    expect(snapshots.map((snapshot) => snapshot.date)).toEqual([
      '2026-02-01',
      '2026-01-01',
    ]);
  });
});
