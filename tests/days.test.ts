import { describe, expect, it } from 'vitest';
import { computeDaysHeld } from '../src/engine/days';
import { EngineError, type EngineErrorCode } from '../src/engine/errors';
import type { Lot, Side } from '../src/engine/types';

let sequence = 0;

function makeLot(overrides: Partial<Lot> = {}): Lot {
  sequence += 1;
  return {
    id: `lot-${sequence}`,
    positionId: 'position-1',
    side: 'buy',
    date: '2026-01-01',
    quantity: '100',
    price: '10',
    currency: 'USD',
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

describe('computeDaysHeld', () => {
  it('computes the weighted average holding period (acceptance test 10)', () => {
    const lots = [
      makeLot({ date: '2026-01-01', quantity: '100' }),
      makeLot({ date: '2026-07-01', quantity: '100' }),
    ];

    // (100 * 364 + 100 * 183) / 200 = 273.5
    expect(computeDaysHeld(lots, '2026-12-31')).toBe('273.5');
  });

  it('keeps proportional days after a partial sell', () => {
    const lots = [
      makeLot({ date: '2026-01-01', quantity: '100' }),
      makeLot({ date: '2026-07-01', quantity: '100' }),
      makeLot({ side: 'sell', date: '2026-10-01', quantity: '100' }),
    ];

    // Every lot is scaled by 0.5, so the pool composition stays 50/50.
    expect(computeDaysHeld(lots, '2026-12-31')).toBe('273.5');
  });

  it('resets to the new lot after a full close and reopen (acceptance test 11)', () => {
    const lots = [
      makeLot({ date: '2026-01-01', quantity: '100' }),
      makeLot({ side: 'sell', date: '2026-06-01', quantity: '100' }),
      makeLot({ date: '2026-07-01', quantity: '100' }),
    ];

    expect(computeDaysHeld(lots, '2026-12-31')).toBe('183');
  });

  it('returns zero for an empty or fully closed position', () => {
    expect(computeDaysHeld([], '2026-12-31')).toBe('0');
    expect(
      computeDaysHeld(
        [
          makeLot({ date: '2026-01-01', quantity: '100' }),
          makeLot({ side: 'sell', date: '2026-06-01', quantity: '100' }),
        ],
        '2026-12-31',
      ),
    ).toBe('0');
  });

  it('rejects an oversell and reports the available quantity', () => {
    const error = expectErrorCode(
      () =>
        computeDaysHeld(
          [
            makeLot({ date: '2026-01-01', quantity: '5' }),
            makeLot({ side: 'sell', date: '2026-01-02', quantity: '10' }),
          ],
          '2026-12-31',
        ),
      'OVERSELL',
    );

    expect(error.details['requested']).toBe('10');
    expect(error.details['available']).toBe('5');
  });

  it('rejects invalid lot dates and an invalid asOf date', () => {
    expectErrorCode(
      () => computeDaysHeld([makeLot({ date: '2026-02-30' })], '2026-12-31'),
      'INVALID_DATE',
    );
    expectErrorCode(
      () => computeDaysHeld([makeLot({ date: '01/01/2026' })], '2026-12-31'),
      'INVALID_DATE',
    );
    expectErrorCode(() => computeDaysHeld([], '2026-13-01'), 'INVALID_DATE');
  });

  it('keeps input order for same-date lots', () => {
    expectErrorCode(
      () =>
        computeDaysHeld(
          [
            makeLot({ side: 'sell', date: '2026-01-01', quantity: '5' }),
            makeLot({ side: 'buy', date: '2026-01-01', quantity: '5' }),
          ],
          '2026-12-31',
        ),
      'OVERSELL',
    );

    expect(
      computeDaysHeld(
        [
          makeLot({ side: 'buy', date: '2026-01-01', quantity: '5' }),
          makeLot({ side: 'sell', date: '2026-01-01', quantity: '5' }),
        ],
        '2026-12-31',
      ),
    ).toBe('0');
  });

  it('rejects unknown lot sides', () => {
    const lot: Lot = {
      ...makeLot(),
      side: 'dividend' as Side,
    };

    expectErrorCode(() => computeDaysHeld([lot], '2026-12-31'), 'INVALID_SIDE');
  });

  it('rejects lots from different positions', () => {
    expectErrorCode(
      () =>
        computeDaysHeld(
          [
            makeLot({ date: '2026-01-01' }),
            makeLot({ date: '2026-01-02', positionId: 'position-2' }),
          ],
          '2026-12-31',
        ),
      'MIXED_LOTS',
    );
  });

  it('rejects lots with different currencies', () => {
    expectErrorCode(
      () =>
        computeDaysHeld(
          [
            makeLot({ date: '2026-01-01' }),
            makeLot({ date: '2026-01-02', currency: 'ARS', fxRate: '1000' }),
          ],
          '2026-12-31',
        ),
      'MIXED_LOTS',
    );
  });

  it('rejects lots dated after asOf', () => {
    const onlyLot = makeLot({ date: '2026-06-01' });
    const error = expectErrorCode(() => computeDaysHeld([onlyLot], '2026-01-01'), 'INVALID_DATE');

    expect(error.details['lotId']).toBe(onlyLot.id);
    expect(error.details['value']).toBe('2026-06-01');
    expect(error.details['asOf']).toBe('2026-01-01');

    const futureLot = makeLot({ date: '2026-07-01' });
    const laterError = expectErrorCode(
      () =>
        computeDaysHeld(
          [makeLot({ date: '2026-01-01' }), futureLot],
          '2026-06-01',
        ),
      'INVALID_DATE',
    );

    expect(laterError.details['lotId']).toBe(futureLot.id);
    expect(laterError.details['value']).toBe('2026-07-01');
    expect(laterError.details['asOf']).toBe('2026-06-01');
  });
});
