import { describe, expect, it } from 'vitest';
import { computeCpp, type CppInstrument } from '../src/engine/cpp';
import { EngineError, type EngineErrorCode } from '../src/engine/errors';
import type { Currency, Lot, QuoteBasis, Side } from '../src/engine/types';

let sequence = 0;

interface LotInput {
  side: Side;
  quantity: string;
  price: string;
  date?: string;
  currency?: Currency;
  fxRate?: string;
  fees?: string;
  positionId?: string;
}

function makeLot(input: LotInput): Lot {
  sequence += 1;
  const lot: Lot = {
    id: `lot-${sequence}`,
    positionId: input.positionId ?? 'position-1',
    side: input.side,
    date: input.date ?? '2026-01-01',
    quantity: input.quantity,
    price: input.price,
    currency: input.currency ?? 'USD',
  };

  if (input.fxRate !== undefined) {
    lot.fxRate = input.fxRate;
  }
  if (input.fees !== undefined) {
    lot.fees = input.fees;
  }

  return lot;
}

function makeInstrument(overrides: Partial<CppInstrument> = {}): CppInstrument {
  return {
    quoteBasis: 'per_unit',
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

function expectErrorCode(fn: () => unknown, code: EngineErrorCode): void {
  expect(captureError(fn).code).toBe(code);
}

describe('computeCpp', () => {
  it('computes weighted average cost and realized P&L (acceptance test 1)', () => {
    const buys = [
      makeLot({ side: 'buy', quantity: '100', price: '10' }),
      makeLot({ side: 'buy', quantity: '50', price: '20' }),
    ];

    const afterBuys = computeCpp(buys, makeInstrument());
    expect(afterBuys.quantity).toBe('150');
    expect(afterBuys.costUsd).toBe('2000');
    expect(afterBuys.avgCostUsd).toBe('13.33333333333333333333333333');

    const result = computeCpp(
      [...buys, makeLot({ side: 'sell', quantity: '30', price: '25' })],
      makeInstrument(),
    );

    expect(result.quantity).toBe('120');
    expect(result.costUsd).toBe('1600');
    expect(result.avgCostUsd).toBe('13.33333333333333333333333333');
    expect(result.realizedPnlUsd).toBe('350');
  });

  it('adds buy fees to the cost basis (acceptance test 2)', () => {
    const result = computeCpp(
      [makeLot({ side: 'buy', quantity: '100', price: '10', fees: '1' })],
      makeInstrument(),
    );

    expect(result.quantity).toBe('100');
    expect(result.costUsd).toBe('1001');
    expect(result.avgCostUsd).toBe('10.01');
    expect(result.realizedPnlUsd).toBe('0');
  });

  it('subtracts sell fees from proceeds', () => {
    const result = computeCpp(
      [
        makeLot({ side: 'buy', quantity: '10', price: '10' }),
        makeLot({ side: 'sell', quantity: '4', price: '20', fees: '2' }),
      ],
      makeInstrument(),
    );

    expect(result.quantity).toBe('6');
    expect(result.costUsd).toBe('60');
    expect(result.realizedPnlUsd).toBe('38');
  });

  it('processes lots chronologically regardless of input order', () => {
    const result = computeCpp(
      [
        makeLot({ side: 'sell', quantity: '5', price: '15', date: '2026-02-01' }),
        makeLot({ side: 'buy', quantity: '10', price: '10', date: '2026-01-01' }),
      ],
      makeInstrument(),
    );

    expect(result.quantity).toBe('5');
    expect(result.costUsd).toBe('50');
    expect(result.realizedPnlUsd).toBe('25');
  });

  it('resets the cost basis when the position is fully closed', () => {
    const result = computeCpp(
      [
        makeLot({ side: 'buy', quantity: '7', price: '12.5' }),
        makeLot({ side: 'sell', quantity: '7', price: '14.5' }),
      ],
      makeInstrument(),
    );

    expect(result.quantity).toBe('0');
    expect(result.costUsd).toBe('0');
    expect(result.avgCostUsd).toBe('0');
    expect(result.realizedPnlUsd).toBe('14');
  });

  it('converts ARS lots and fees to USD using ARS per USD', () => {
    const result = computeCpp(
      [
        makeLot({
          side: 'buy',
          quantity: '1000',
          price: '100',
          currency: 'ARS',
          fxRate: '1000',
          fees: '500',
        }),
      ],
      makeInstrument({ currency: 'ARS' }),
    );

    // 1000 * 100 ARS = 100,000 ARS -> 100 USD; 500 ARS fee -> 0.5 USD.
    expect(result.costUsd).toBe('100.5');
    expect(result.avgCostUsd).toBe('0.1005');
  });

  it('uses the instrument quote basis for bond CPP (acceptance test 3)', () => {
    const instrument = makeInstrument({ quoteBasis: 'percent_of_par', currency: 'ARS' });
    const buy = makeLot({
      side: 'buy',
      quantity: '10000',
      price: '98.5',
      currency: 'ARS',
      fxRate: '1570',
    });

    const afterBuy = computeCpp([buy], instrument);
    // 10,000 VN at 98.5% of par = 9,850 ARS; 9,850 / 1,570 = 6.273885... USD.
    expect(afterBuy.costUsd).toBe('6.273885350318471337579617834');
    expect(afterBuy.avgCostUsd).toBe('0.0006273885350318471337579617834');

    const afterSell = computeCpp(
      [buy, makeLot({ side: 'sell', quantity: '4000', price: '100', currency: 'ARS', fxRate: '1600' })],
      instrument,
    );

    // 4,000 VN at 100% of par = 4,000 ARS; 4,000 / 1,600 = 2.5 USD proceeds.
    // The removed cost is 40% of the original 6.273885... USD.
    expect(afterSell.quantity).toBe('6000');
    expect(afterSell.costUsd).toBe('3.7643312101910828025477707');
    expect(afterSell.realizedPnlUsd).toBe('-0.009554140127388535031847134');
  });

  it('rejects an oversell with a typed error and no state mutation (acceptance test 8)', () => {
    const lots = [
      makeLot({ side: 'buy', quantity: '5', price: '10' }),
      makeLot({ side: 'sell', quantity: '10', price: '10' }),
    ];
    const original = lots.map((lot) => ({ ...lot }));

    const error = captureError(() => computeCpp(lots, makeInstrument()));

    expect(error.code).toBe('OVERSELL');
    expect(error.details['requested']).toBe('10');
    expect(error.details['available']).toBe('5');
    expect(lots).toEqual(original);
  });

  it('requires an ARS FX rate', () => {
    expectErrorCode(
      () =>
        computeCpp(
          [makeLot({ side: 'buy', quantity: '100', price: '50', currency: 'ARS' })],
          makeInstrument({ currency: 'ARS' }),
        ),
      'MISSING_FX',
    );
  });

  it('rejects non-positive FX rates with a typed error', () => {
    expectErrorCode(
      () =>
        computeCpp(
          [
            makeLot({
              side: 'buy',
              quantity: '100',
              price: '50',
              currency: 'ARS',
              fxRate: '0',
            }),
          ],
          makeInstrument({ currency: 'ARS' }),
        ),
      'INVALID_FX',
    );
  });

  it('rejects negative buy fees', () => {
    expectErrorCode(
      () =>
        computeCpp(
          [makeLot({ side: 'buy', quantity: '100', price: '10', fees: '-1' })],
          makeInstrument(),
        ),
      'INVALID_FEE',
    );
  });

  it('rejects negative sell fees', () => {
    expectErrorCode(
      () =>
        computeCpp(
          [
            makeLot({ side: 'buy', quantity: '100', price: '10' }),
            makeLot({ side: 'sell', quantity: '10', price: '10', fees: '-1' }),
          ],
          makeInstrument(),
        ),
      'INVALID_FEE',
    );
  });

  it('preserves input order for same-date lots', () => {
    const sellFirst = [
      makeLot({ side: 'sell', quantity: '5', price: '15', date: '2026-01-01' }),
      makeLot({ side: 'buy', quantity: '5', price: '10', date: '2026-01-01' }),
    ];

    expectErrorCode(() => computeCpp(sellFirst, makeInstrument()), 'OVERSELL');

    const buyFirst = [
      makeLot({ side: 'buy', quantity: '5', price: '10', date: '2026-01-01' }),
      makeLot({ side: 'sell', quantity: '5', price: '15', date: '2026-01-01' }),
    ];
    const result = computeCpp(buyFirst, makeInstrument());

    expect(result.quantity).toBe('0');
    expect(result.realizedPnlUsd).toBe('25');
  });

  it('rejects lots from different positions', () => {
    expectErrorCode(
      () =>
        computeCpp(
          [
            makeLot({ side: 'buy', quantity: '1', price: '10' }),
            makeLot({ side: 'buy', quantity: '1', price: '10', positionId: 'position-2' }),
          ],
          makeInstrument(),
        ),
      'MIXED_LOTS',
    );
  });

  it('rejects lots with different currencies', () => {
    expectErrorCode(
      () =>
        computeCpp(
          [
            makeLot({ side: 'buy', quantity: '1', price: '10' }),
            makeLot({ side: 'buy', quantity: '1', price: '10', currency: 'ARS', fxRate: '1000' }),
          ],
          makeInstrument(),
        ),
      'MIXED_LOTS',
    );
  });

  it('rejects lots whose currency does not match the instrument', () => {
    expectErrorCode(
      () =>
        computeCpp(
          [makeLot({ side: 'buy', quantity: '1', price: '10' })],
          makeInstrument({ currency: 'ARS' }),
        ),
      'MIXED_LOTS',
    );
  });

  it('rejects malformed lot dates', () => {
    expectErrorCode(
      () => computeCpp([makeLot({ side: 'buy', quantity: '1', price: '10', date: '2026-02-30' })], makeInstrument()),
      'INVALID_DATE',
    );
    expectErrorCode(
      () => computeCpp([makeLot({ side: 'buy', quantity: '1', price: '10', date: '01/01/2026' })], makeInstrument()),
      'INVALID_DATE',
    );
  });

  it('rejects unknown lot sides', () => {
    const lot = {
      ...makeLot({ side: 'buy', quantity: '1', price: '10' }),
      side: 'dividend' as Side,
    };

    expectErrorCode(() => computeCpp([lot], makeInstrument()), 'INVALID_SIDE');
  });

  it('rejects a zero trade price (zero is valuation-only)', () => {
    expectErrorCode(
      () => computeCpp([makeLot({ side: 'buy', quantity: '1', price: '0' })], makeInstrument()),
      'INVALID_PRICE',
    );
  });

  it('rejects an unsupported quote basis even with no lots', () => {
    expectErrorCode(
      () => computeCpp([], makeInstrument({ quoteBasis: 'per_bond' as QuoteBasis })),
      'INVALID_QUOTE_BASIS',
    );
  });

  it('produces exact decimal strings without float drift (acceptance test 12)', () => {
    const result = computeCpp(
      [
        makeLot({ side: 'buy', quantity: '0.1', price: '0.2' }),
        makeLot({ side: 'buy', quantity: '0.2', price: '0.2' }),
      ],
      makeInstrument(),
    );

    expect(result.quantity).toBe('0.3');
    expect(result.costUsd).toBe('0.06');
    expect(result.avgCostUsd).toBe('0.2');

    const closed = computeCpp(
      [
        makeLot({ side: 'buy', quantity: '0.1', price: '0.2' }),
        makeLot({ side: 'buy', quantity: '0.2', price: '0.2' }),
        makeLot({ side: 'sell', quantity: '0.3', price: '0.2' }),
      ],
      makeInstrument(),
    );

    expect(closed.quantity).toBe('0');
    expect(closed.costUsd).toBe('0');
    expect(closed.realizedPnlUsd).toBe('0');
  });
});
