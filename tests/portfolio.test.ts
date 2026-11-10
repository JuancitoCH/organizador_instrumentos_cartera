import { describe, expect, it } from 'vitest';
import { computePortfolio, type PortfolioInput } from '../src/engine/portfolio';
import { EngineError, type EngineErrorCode } from '../src/engine/errors';
import type { FxRate, Instrument, Lot, Platform, PriceQuote } from '../src/engine/types';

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

function makeInstrument(overrides: Partial<Instrument> = {}): Instrument {
  return {
    id: 'inst-1',
    ticker: 'TEST',
    name: 'Test instrument',
    type: 'stock_us',
    currency: 'USD',
    unitKind: 'unit',
    unitLabel: 'units',
    quoteBasis: 'per_unit',
    dataSource: 'manual',
    ...overrides,
  };
}

function makePlatform(overrides: Partial<Platform> = {}): Platform {
  return { id: 'plat-1', name: 'Platform', ...overrides };
}

function makePrice(
  instrumentId: string,
  price: string,
  overrides: Partial<PriceQuote> = {},
): PriceQuote {
  return {
    instrumentId,
    date: '2026-12-31',
    price,
    currency: 'USD',
    source: 'manual',
    timestamp: '2026-12-31T00:00:00.000Z',
    ...overrides,
  };
}

function makeFx(platformId: string, arsPerUsd: string): FxRate {
  return { date: '2026-12-31', platformId, arsPerUsd, source: 'manual' };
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

function twoPositionsInput(cashUsd = '0'): PortfolioInput {
  const aapl = makeInstrument({ id: 'aapl', ticker: 'AAPL' });
  const msft = makeInstrument({ id: 'msft', ticker: 'MSFT' });
  const bull = makePlatform({ id: 'bull', name: 'BULL' });
  const iol = makePlatform({ id: 'iol', name: 'IOL' });

  return {
    positions: [
      {
        instrument: aapl,
        platform: bull,
        lots: [makeLot({ quantity: '60', price: '10', positionId: 'pos-aapl' })],
      },
      {
        instrument: msft,
        platform: iol,
        lots: [makeLot({ quantity: '40', price: '10', positionId: 'pos-msft' })],
      },
    ],
    prices: new Map([
      ['aapl', makePrice('aapl', '10')],
      ['msft', makePrice('msft', '10')],
    ]),
    fxByPlatform: new Map(),
    cashUsd,
    asOf: '2026-12-31',
  };
}

describe('computePortfolio', () => {
  it('computes weights that sum to 100% (acceptance test 9)', () => {
    const result = computePortfolio(twoPositionsInput());

    expect(result.positions.map((position) => position.instrumentId)).toEqual(['aapl', 'msft']);
    expect(result.positions.map((position) => position.platformId)).toEqual(['bull', 'iol']);
    expect(result.positions.map((position) => position.marketValueUsd)).toEqual(['600', '400']);
    expect(result.positions.map((position) => position.weightPct)).toEqual(['60', '40']);
    expect(result.positions.map((position) => position.daysHeld)).toEqual(['364', '364']);
    expect(result.weightsSumPct).toBe('100');
    expect(result.totalValueUsd).toBe('1000');
    expect(result.totalCostUsd).toBe('1000');
    expect(result.realizedPnlUsd).toBe('0');
    expect(result.unrealizedPnlUsd).toBe('0');
    expect(result.totalPnlUsd).toBe('0');
  });

  it('includes cash in the total value but not in positions; cash weight is implicit', () => {
    const result = computePortfolio(twoPositionsInput('250'));

    expect(result.positions).toHaveLength(2);
    expect(result.positions.map((position) => position.weightPct)).toEqual(['48', '32']);
    expect(result.weightsSumPct).toBe('80');
    expect(result.totalValueUsd).toBe('1250');
    expect(result.totalCostUsd).toBe('1000');
  });

  it('aggregates realized and unrealized P&L', () => {
    const instrument = makeInstrument({ id: 'aapl' });
    const result = computePortfolio({
      positions: [
        {
          instrument,
          platform: makePlatform(),
          lots: [
            makeLot({ quantity: '100', price: '10', date: '2026-01-01' }),
            makeLot({ side: 'sell', quantity: '40', price: '15', date: '2026-06-01' }),
          ],
        },
      ],
      prices: new Map([['aapl', makePrice('aapl', '20')]]),
      fxByPlatform: new Map(),
      cashUsd: '0',
      asOf: '2026-12-31',
    });

    const [position] = result.positions;
    expect(position?.quantity).toBe('60');
    expect(position?.costUsd).toBe('600');
    expect(position?.marketValueUsd).toBe('1200');
    expect(position?.realizedPnlUsd).toBe('200');
    expect(position?.unrealizedPnlUsd).toBe('600');
    expect(position?.unrealizedPnlPct).toBe('100');
    expect(position?.weightPct).toBe('100');
    expect(result.totalValueUsd).toBe('1200');
    expect(result.totalCostUsd).toBe('600');
    expect(result.realizedPnlUsd).toBe('200');
    expect(result.unrealizedPnlUsd).toBe('600');
    expect(result.totalPnlUsd).toBe('800');
  });

  it('throws MISSING_PRICE with the instrument and platform when a price is absent', () => {
    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            {
              instrument: makeInstrument({ id: 'aapl', ticker: 'AAPL' }),
              platform: makePlatform({ id: 'bull' }),
              lots: [makeLot()],
            },
          ],
          prices: new Map(),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-12-31',
        }),
      'MISSING_PRICE',
    );

    expect(error.details['instrumentId']).toBe('aapl');
    expect(error.details['platformId']).toBe('bull');
    expect(error.details['asOf']).toBe('2026-12-31');
  });

  it('throws MISSING_FX with the platform when an ARS price has no FX rate', () => {
    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            {
              instrument: makeInstrument({ id: 'al30', currency: 'ARS' }),
              platform: makePlatform({ id: 'iol' }),
              lots: [makeLot({ currency: 'ARS', fxRate: '1000' })],
            },
          ],
          prices: new Map([['al30', makePrice('al30', '10', { currency: 'ARS' })]]),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-12-31',
        }),
      'MISSING_FX',
    );

    expect(error.details['platformId']).toBe('iol');
    expect(error.details['asOf']).toBe('2026-12-31');
  });

  it('does not divide by zero when the portfolio has no value', () => {
    const instrument = makeInstrument({ id: 'aapl' });
    const result = computePortfolio({
      positions: [
        {
          instrument,
          platform: makePlatform(),
          lots: [makeLot({ quantity: '100', price: '10' })],
        },
      ],
      prices: new Map([['aapl', makePrice('aapl', '0')]]),
      fxByPlatform: new Map(),
      cashUsd: '0',
      asOf: '2026-12-31',
    });

    expect(result.totalValueUsd).toBe('0');
    expect(result.positions[0]?.weightPct).toBe('0');
    expect(result.weightsSumPct).toBe('0');

    const empty = computePortfolio({
      positions: [],
      prices: new Map(),
      fxByPlatform: new Map(),
      cashUsd: '0',
      asOf: '2026-12-31',
    });

    expect(empty.totalValueUsd).toBe('0');
    expect(empty.weightsSumPct).toBe('0');
  });

  it('values a bond using its quote basis instead of quantity times price', () => {
    const bond = makeInstrument({
      id: 'al30',
      ticker: 'AL30',
      type: 'bond',
      currency: 'ARS',
      unitKind: 'vn',
      unitLabel: 'VN',
      quoteBasis: 'percent_of_par',
    });

    const result = computePortfolio({
      positions: [
        {
          instrument: bond,
          platform: makePlatform({ id: 'iol' }),
          lots: [
            makeLot({
              quantity: '10000',
              price: '98.5',
              currency: 'ARS',
              fxRate: '100',
            }),
          ],
        },
      ],
      prices: new Map([['al30', makePrice('al30', '106', { currency: 'ARS' })]]),
      fxByPlatform: new Map([['iol', makeFx('iol', '100')]]),
      cashUsd: '0',
      asOf: '2026-12-31',
    });

    const [position] = result.positions;
    // 10,000 VN at 106% of par = 10,600 ARS -> 106 USD at FX 100.
    expect(position?.marketValueUsd).toBe('106');
    expect(position?.costUsd).toBe('98.5');
    expect(position?.unrealizedPnlUsd).toBe('7.5');
    expect(position?.weightPct).toBe('100');
  });

  it('rejects an invalid asOf date', () => {
    expectErrorCode(
      () =>
        computePortfolio({
          positions: [],
          prices: new Map(),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-02-30',
        }),
      'INVALID_DATE',
    );
  });

  it('does not mutate its inputs', () => {
    const lots = [
      makeLot({ date: '2026-07-01' }),
      makeLot({ date: '2026-01-01' }),
    ];
    const input: PortfolioInput = {
      positions: [{ instrument: makeInstrument({ id: 'aapl' }), platform: makePlatform(), lots }],
      prices: new Map([['aapl', makePrice('aapl', '10')]]),
      fxByPlatform: new Map(),
      cashUsd: '0',
      asOf: '2026-12-31',
    };
    const snapshot = JSON.stringify(input.positions);
    const originalLots = [...lots];

    computePortfolio(input);

    expect(JSON.stringify(input.positions)).toBe(snapshot);
    expect(lots).toEqual(originalLots);
  });

  it('skips quote lookups for a closed USD position and keeps realized P&L', () => {
    const result = computePortfolio({
      positions: [
        {
          instrument: makeInstrument({ id: 'aapl' }),
          platform: makePlatform(),
          lots: [
            makeLot({ quantity: '100', price: '10', date: '2026-01-01' }),
            makeLot({ side: 'sell', quantity: '100', price: '15', date: '2026-06-01' }),
          ],
        },
      ],
      prices: new Map(),
      fxByPlatform: new Map(),
      cashUsd: '0',
      asOf: '2026-12-31',
    });

    const [position] = result.positions;
    expect(position?.quantity).toBe('0');
    expect(position?.costUsd).toBe('0');
    expect(position?.marketValueUsd).toBe('0');
    expect(position?.unrealizedPnlUsd).toBe('0');
    expect(position?.unrealizedPnlPct).toBe('0');
    expect(position?.weightPct).toBe('0');
    expect(position?.daysHeld).toBe('0');
    expect(position?.realizedPnlUsd).toBe('500');
    expect(result.totalValueUsd).toBe('0');
    expect(result.totalPnlUsd).toBe('500');
  });

  it('skips FX lookups for a closed ARS position and keeps realized P&L', () => {
    const instrument = makeInstrument({
      id: 'al30',
      ticker: 'AL30',
      type: 'bond',
      currency: 'ARS',
      unitKind: 'vn',
      unitLabel: 'VN',
      quoteBasis: 'percent_of_par',
    });

    const result = computePortfolio({
      positions: [
        {
          instrument,
          platform: makePlatform({ id: 'iol' }),
          lots: [
            makeLot({
              quantity: '10000',
              price: '98.5',
              currency: 'ARS',
              fxRate: '1000',
              date: '2026-01-01',
            }),
            makeLot({
              side: 'sell',
              quantity: '10000',
              price: '106',
              currency: 'ARS',
              fxRate: '1000',
              date: '2026-06-01',
            }),
          ],
        },
      ],
      prices: new Map(),
      fxByPlatform: new Map(),
      cashUsd: '0',
      asOf: '2026-12-31',
    });

    const [position] = result.positions;
    expect(position?.marketValueUsd).toBe('0');
    expect(position?.weightPct).toBe('0');
    expect(position?.daysHeld).toBe('0');
    // 10,600 ARS proceeds - 9,850 ARS cost = 750 ARS -> 0.75 USD at FX 1,000.
    expect(position?.realizedPnlUsd).toBe('0.75');
    expect(result.totalPnlUsd).toBe('0.75');
  });

  it('rejects a lot dated after asOf (asOf before the first lot)', () => {
    const lot = makeLot({ date: '2026-06-01' });
    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            { instrument: makeInstrument({ id: 'aapl' }), platform: makePlatform(), lots: [lot] },
          ],
          prices: new Map(),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-01-01',
        }),
      'INVALID_DATE',
    );

    expect(error.details['lotId']).toBe(lot.id);
    expect(error.details['value']).toBe('2026-06-01');
    expect(error.details['asOf']).toBe('2026-01-01');
  });

  it('rejects a later-dated lot instead of silently including it', () => {
    const futureLot = makeLot({ date: '2026-07-01' });
    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            {
              instrument: makeInstrument({ id: 'aapl' }),
              platform: makePlatform(),
              lots: [makeLot({ date: '2026-01-01' }), futureLot],
            },
          ],
          prices: new Map(),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-06-01',
        }),
      'INVALID_DATE',
    );

    expect(error.details['lotId']).toBe(futureLot.id);
    expect(error.details['value']).toBe('2026-07-01');
    expect(error.details['asOf']).toBe('2026-06-01');
  });

  it('rejects a price whose instrumentId does not match the position', () => {
    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            {
              instrument: makeInstrument({ id: 'aapl' }),
              platform: makePlatform(),
              lots: [makeLot({ quantity: '10', price: '10' })],
            },
          ],
          prices: new Map([['aapl', makePrice('msft', '10')]]),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-12-31',
        }),
      'INVALID_PRICE',
    );

    expect(error.details['field']).toBe('price.instrumentId');
    expect(error.details['expected']).toBe('aapl');
    expect(error.details['value']).toBe('msft');
  });

  it('rejects a price whose currency does not match the instrument', () => {
    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            {
              instrument: makeInstrument({ id: 'aapl' }),
              platform: makePlatform(),
              lots: [makeLot({ quantity: '10', price: '10' })],
            },
          ],
          prices: new Map([['aapl', makePrice('aapl', '10', { currency: 'ARS' })]]),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-12-31',
        }),
      'INVALID_PRICE',
    );

    expect(error.details['field']).toBe('price.currency');
    expect(error.details['expected']).toBe('USD');
    expect(error.details['value']).toBe('ARS');
  });

  it('rejects a price dated after asOf', () => {
    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            {
              instrument: makeInstrument({ id: 'aapl' }),
              platform: makePlatform(),
              lots: [makeLot({ quantity: '10', price: '10', date: '2026-01-01' })],
            },
          ],
          prices: new Map([['aapl', makePrice('aapl', '10', { date: '2026-07-01' })]]),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-06-01',
        }),
      'INVALID_PRICE',
    );

    expect(error.details['field']).toBe('price.date');
    expect(error.details['value']).toBe('2026-07-01');
    expect(error.details['asOf']).toBe('2026-06-01');
  });

  it('rejects FX metadata for another platform', () => {
    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            {
              instrument: makeInstrument({ id: 'al30', currency: 'ARS' }),
              platform: makePlatform({ id: 'iol' }),
              lots: [makeLot({ currency: 'ARS', fxRate: '1000' })],
            },
          ],
          prices: new Map([['al30', makePrice('al30', '10', { currency: 'ARS' })]]),
          fxByPlatform: new Map([['iol', makeFx('bull', '1000')]]),
          cashUsd: '0',
          asOf: '2026-12-31',
        }),
      'INVALID_FX',
    );

    expect(error.details['field']).toBe('fx.platformId');
    expect(error.details['expected']).toBe('iol');
    expect(error.details['value']).toBe('bull');
  });

  it('excludes cash from P&L and reports invested value and cash weight', () => {
    const result = computePortfolio({
      positions: [
        {
          instrument: makeInstrument({ id: 'aapl' }),
          platform: makePlatform(),
          lots: [
            makeLot({ quantity: '100', price: '10', date: '2026-01-01' }),
            makeLot({ side: 'sell', quantity: '40', price: '15', date: '2026-06-01' }),
          ],
        },
      ],
      prices: new Map([['aapl', makePrice('aapl', '20')]]),
      fxByPlatform: new Map(),
      cashUsd: '1000',
      asOf: '2026-12-31',
    });

    expect(result.totalValueUsd).toBe('2200');
    expect(result.investedValueUsd).toBe('1200');
    expect(result.cashWeightPct).toBe('45.45454545454545454545454545');
    expect(result.realizedPnlUsd).toBe('200');
    expect(result.unrealizedPnlUsd).toBe('600');
    expect(result.totalPnlUsd).toBe('800');
  });

  it('handles a cash-only portfolio', () => {
    const result = computePortfolio({
      positions: [],
      prices: new Map(),
      fxByPlatform: new Map(),
      cashUsd: '500',
      asOf: '2026-12-31',
    });

    expect(result.totalValueUsd).toBe('500');
    expect(result.investedValueUsd).toBe('0');
    expect(result.cashWeightPct).toBe('100');
    expect(result.weightsSumPct).toBe('0');
    expect(result.totalPnlUsd).toBe('0');
  });

  it('keeps three equal weights within 1e-9 of 100%', () => {
    const positions = ['a', 'b', 'c'].map((id) => ({
      instrument: makeInstrument({ id }),
      platform: makePlatform(),
      lots: [makeLot({ quantity: '1', price: '1', positionId: `pos-${id}` })],
    }));
    const prices = new Map(
      positions.map(({ instrument }) => [instrument.id, makePrice(instrument.id, '1')]),
    );

    const result = computePortfolio({
      positions,
      prices,
      fxByPlatform: new Map(),
      cashUsd: '0',
      asOf: '2026-12-31',
    });

    expect(Math.abs(Number(result.weightsSumPct) - 100)).toBeLessThanOrEqual(1e-9);
  });

  it('rejects duplicate instrument/platform positions', () => {
    const instrument = makeInstrument({ id: 'aapl' });
    const platform = makePlatform({ id: 'bull' });

    const error = expectErrorCode(
      () =>
        computePortfolio({
          positions: [
            { instrument, platform, lots: [makeLot({ positionId: 'pos-1' })] },
            { instrument, platform, lots: [makeLot({ positionId: 'pos-2' })] },
          ],
          prices: new Map([['aapl', makePrice('aapl', '10')]]),
          fxByPlatform: new Map(),
          cashUsd: '0',
          asOf: '2026-12-31',
        }),
      'DUPLICATE_POSITION',
    );

    expect(error.details['instrumentId']).toBe('aapl');
    expect(error.details['platformId']).toBe('bull');
  });

  it('rejects negative cash', () => {
    expectErrorCode(
      () =>
        computePortfolio({
          positions: [],
          prices: new Map(),
          fxByPlatform: new Map(),
          cashUsd: '-1',
          asOf: '2026-12-31',
        }),
      'INVALID_DECIMAL',
    );
  });
});
