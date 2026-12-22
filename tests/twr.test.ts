import { describe, expect, it } from 'vitest';
import { EngineError, type EngineErrorCode } from '../src/engine/errors';
import {
  computeInstrumentGains,
  computePerformance,
  computeTWR,
  tradesFromPositions,
  type Trade,
} from '../src/engine/twr';
import type { Side, Snapshot, SnapshotPosition } from '../src/engine/types';

function makePosition(
  instrumentId: string,
  valueUsd: string,
  platformId = 'plat-1',
  quantity = '1',
): SnapshotPosition {
  return {
    instrumentId,
    platformId,
    quantity,
    priceNative: valueUsd,
    currency: 'USD',
    valueUsd,
    costUsd: '0',
    weightPct: '0',
    unrealizedPnlUsd: '0',
    daysHeld: '0',
  };
}

function makeSnapshot(
  date: string,
  valueUsd = '1000',
  positions: SnapshotPosition[] = [makePosition('inst-1', valueUsd)],
): Snapshot {
  return {
    date,
    // Cash is deliberately large: performance must not read the total.
    totalValueUsd: '999999',
    totalCostUsd: '700',
    realizedPnlUsd: '0',
    unrealizedPnlUsd: '0',
    twr: '0',
    fxByPlatform: {},
    positions,
  };
}

function trade(
  date: string,
  amountUsd: string,
  side: Side = 'buy',
  instrumentId = 'inst-1',
): Trade {
  return { date, instrumentId, side, amountUsd };
}

function expectErrorCode(fn: () => unknown, code: EngineErrorCode): EngineError {
  try {
    fn();
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    expect(error.code).toBe(code);
    return error;
  }
  throw new Error('Expected the function to throw an EngineError.');
}

describe('computePerformance', () => {
  it('returns one point per snapshot with value, cost, return, and gain', () => {
    const points = computePerformance(
      [makeSnapshot('2026-01-31', '1650'), makeSnapshot('2026-01-01', '1000')],
      [trade('2026-01-31', '500')],
    );

    expect(points).toEqual([
      {
        date: '2026-01-01',
        valueUsd: '1000',
        costUsd: '700',
        periodReturnPct: '0',
        periodGainUsd: '0',
        cumulative: '0',
      },
      {
        date: '2026-01-31',
        valueUsd: '1650',
        costUsd: '700',
        periodReturnPct: '10',
        periodGainUsd: '150',
        cumulative: '0.1',
      },
    ]);
  });

  it('counts sells at the end of the interval', () => {
    const points = computePerformance(
      [makeSnapshot('2026-01-01', '1000'), makeSnapshot('2026-01-02', '0')],
      [trade('2026-01-02', '1100', 'sell')],
    );

    expect(points[1]?.cumulative).toBe('0.1');
    expect(points[1]?.periodGainUsd).toBe('100');
  });

  it('returns zero for an empty base and accepts negative sale proceeds', () => {
    const empty = computePerformance(
      [makeSnapshot('2026-01-01', '0'), makeSnapshot('2026-01-02', '10')],
      [],
    );
    expect(empty[1]?.periodReturnPct).toBe('0');
    expect(empty[1]?.periodGainUsd).toBe('10');

    const fees = computePerformance(
      [makeSnapshot('2026-01-01', '100'), makeSnapshot('2026-01-02', '0')],
      [trade('2026-01-02', '-5', 'sell')],
    );
    expect(fees[1]?.periodGainUsd).toBe('-105');
    expect(fees[1]?.cumulative).toBe('-1.05');
  });
});

describe('computeTWR', () => {
  it('chains multiple periods', () => {
    const result = computeTWR(
      [
        makeSnapshot('2026-03-01', '1210'),
        makeSnapshot('2026-01-01', '1000'),
        makeSnapshot('2026-02-01', '1100'),
      ],
      [],
    );

    expect(result.twr).toBe('0.21');
    expect(result.periods).toEqual([
      { from: '2026-01-01', to: '2026-02-01', returnPct: '10' },
      { from: '2026-02-01', to: '2026-03-01', returnPct: '10' },
    ]);
  });

  it('assigns a trade between snapshots to the next interval', () => {
    const result = computeTWR(
      [makeSnapshot('2026-01-01', '1000'), makeSnapshot('2026-01-31', '1650')],
      [trade('2026-01-15', '500')],
    );

    expect(result.twr).toBe('0.1');
  });

  it('ignores trades on or before the first snapshot as initial capital', () => {
    const result = computeTWR(
      [makeSnapshot('2026-01-31', '1000'), makeSnapshot('2026-02-28', '1100')],
      [trade('2025-12-31', '50000'), trade('2026-01-31', '50000')],
    );

    expect(result.twr).toBe('0.1');
  });

  it('returns zero TWR and no periods for empty or single-snapshot input', () => {
    expect(computeTWR([], [])).toEqual({ twr: '0', periods: [] });
    expect(computeTWR([makeSnapshot('2026-01-01')], [])).toEqual({ twr: '0', periods: [] });
  });

  it('rejects duplicate snapshot dates', () => {
    const error = expectErrorCode(
      () => computeTWR([makeSnapshot('2026-01-01'), makeSnapshot('2026-01-01')], []),
      'DUPLICATE_SNAPSHOT',
    );

    expect(error.details['date']).toBe('2026-01-01');
  });

  it('validates snapshot and trade fields', () => {
    expectErrorCode(() => computeTWR([makeSnapshot('2026-02-30')], []), 'INVALID_DATE');
    expectErrorCode(
      () => computeTWR([makeSnapshot('2026-01-01', 'not-a-number')], []),
      'INVALID_DECIMAL',
    );
    const pair = [makeSnapshot('2026-01-01'), makeSnapshot('2026-01-31')];
    expectErrorCode(() => computeTWR(pair, [trade('2026-13-01', '1')]), 'INVALID_DATE');
    expectErrorCode(() => computeTWR(pair, [trade('2026-01-15', 'abc')]), 'INVALID_DECIMAL');
  });

  it('does not mutate the input order', () => {
    const snapshots = [makeSnapshot('2026-02-01'), makeSnapshot('2026-01-01')];
    const trades = [trade('2026-02-01', '1'), trade('2026-01-15', '1')];

    computeTWR(snapshots, trades);

    expect(snapshots.map((item) => item.date)).toEqual(['2026-02-01', '2026-01-01']);
    expect(trades.map((item) => item.date)).toEqual(['2026-02-01', '2026-01-15']);
  });
});

describe('tradesFromPositions', () => {
  it('converts ARS lots and adds or deducts fees', () => {
    const lot = {
      positionId: 'pos',
      date: '2026-01-01',
      quantity: '10',
      price: '2000',
      currency: 'ARS' as const,
      fxRate: '1000',
      fees: '1000',
    };
    const trades = tradesFromPositions([
      {
        instrument: { id: 'inst-1', currency: 'ARS', quoteBasis: 'per_unit' },
        lots: [
          { ...lot, id: 'a', side: 'buy' },
          { ...lot, id: 'b', side: 'sell' },
        ],
      },
    ]);

    expect(trades.map((item) => item.amountUsd)).toEqual(['21', '19']);
  });
});

describe('computeInstrumentGains', () => {
  it('covers held and traded instruments across platforms', () => {
    const start = makeSnapshot('2026-01-01', '0', [
      makePosition('a', '100'),
      makePosition('a', '100', 'plat-2'),
      makePosition('closed', '0', 'plat-1', '0'),
    ]);
    const end = makeSnapshot('2026-01-31', '0', [makePosition('a', '300')]);

    const gains = computeInstrumentGains(start, end, [
      trade('2026-01-01', '999', 'buy', 'a'),
      trade('2026-01-10', '50', 'buy', 'a'),
      trade('2026-01-10', '40', 'buy', 'b'),
      trade('2026-01-20', '55', 'sell', 'b'),
    ]);

    expect(gains).toEqual([
      { instrumentId: 'a', gainUsd: '50' },
      { instrumentId: 'b', gainUsd: '15' },
    ]);
  });

  it('rejects a reversed range', () => {
    expectErrorCode(
      () => computeInstrumentGains(makeSnapshot('2026-02-01'), makeSnapshot('2026-01-01'), []),
      'INVALID_SNAPSHOT_ORDER',
    );
  });
});
