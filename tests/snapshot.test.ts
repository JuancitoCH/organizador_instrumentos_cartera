import { describe, expect, it } from 'vitest';
import { EngineError, type EngineErrorCode } from '../src/engine/errors';
import { buildSnapshot, invalidateSnapshots } from '../src/engine/snapshot';
import type {
  ExternalFlow,
  FxRate,
  Instrument,
  Lot,
  Platform,
  PriceQuote,
  Snapshot,
} from '../src/engine/types';

let sequence = 0;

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

function makeFx(
  platformId: string,
  arsPerUsd: string,
  overrides: Partial<FxRate> = {},
): FxRate {
  return { date: '2026-12-31', platformId, arsPerUsd, source: 'manual', ...overrides };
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

describe('buildSnapshot', () => {
  it('builds a first snapshot with zero TWR and quote metadata', () => {
    const instrument = makeInstrument();
    const platform = makePlatform();

    const snapshot = buildSnapshot({
      date: '2026-01-31',
      positions: [
        {
          instrument,
          platform,
          lots: [makeLot({ date: '2026-01-01', quantity: '100', price: '10' })],
        },
      ],
      prices: new Map([
        [instrument.id, makePrice(instrument.id, '12', { date: '2026-01-31' })],
      ]),
      fxByPlatform: new Map(),
      cashUsd: '0',
      flows: [],
      previousSnapshots: [],
    });

    expect(snapshot.date).toBe('2026-01-31');
    expect(snapshot.totalValueUsd).toBe('1200');
    expect(snapshot.totalCostUsd).toBe('1000');
    expect(snapshot.realizedPnlUsd).toBe('0');
    expect(snapshot.unrealizedPnlUsd).toBe('200');
    expect(snapshot.twr).toBe('0');
    expect(snapshot.fxByPlatform).toEqual({});
    expect(snapshot.positions).toHaveLength(1);

    const [position] = snapshot.positions;
    expect(position).toMatchObject({
      instrumentId: 'inst-1',
      platformId: 'plat-1',
      quantity: '100',
      priceNative: '12',
      currency: 'USD',
      valueUsd: '1200',
      costUsd: '1000',
      weightPct: '100',
      unrealizedPnlUsd: '200',
      daysHeld: '30',
    });
    expect(position?.priceStale).toBe(false);
    expect(position?.priceSource).toBe('manual');
    expect(position?.fxStale).toBeUndefined();
    expect(position?.fxSource).toBeUndefined();
  });

  it('chains TWR on a second snapshot with a contribution', () => {
    const instrument = makeInstrument();
    const platform = makePlatform();
    const lots = [makeLot({ date: '2026-01-01', quantity: '100', price: '10' })];
    const flow = makeFlow({ date: '2026-02-01', amountUsd: '500' });

    const first = buildSnapshot({
      date: '2026-01-31',
      positions: [{ instrument, platform, lots }],
      prices: new Map([
        [instrument.id, makePrice(instrument.id, '10', { date: '2026-01-31' })],
      ]),
      fxByPlatform: new Map(),
      cashUsd: '0',
      flows: [flow],
      previousSnapshots: [],
    });

    expect(first.twr).toBe('0');

    const second = buildSnapshot({
      date: '2026-02-28',
      positions: [{ instrument, platform, lots }],
      prices: new Map([
        [instrument.id, makePrice(instrument.id, '11.5', { date: '2026-02-28' })],
      ]),
      fxByPlatform: new Map(),
      cashUsd: '500',
      flows: [flow],
      previousSnapshots: [first],
    });

    // 1,650 / (1,000 + 500) - 1 = 0.10
    expect(second.totalValueUsd).toBe('1650');
    expect(second.twr).toBe('0.1');
    expect(first.twr).toBe('0');
  });

  it('flags stale price and FX quotes and records their sources', () => {
    const instrument = makeInstrument({
      id: 'al30',
      ticker: 'AL30',
      type: 'bond',
      currency: 'ARS',
      unitKind: 'vn',
      unitLabel: 'VN',
      quoteBasis: 'percent_of_par',
    });
    const platform = makePlatform({ id: 'iol', name: 'IOL' });

    const snapshot = buildSnapshot({
      date: '2026-02-28',
      positions: [
        {
          instrument,
          platform,
          lots: [
            makeLot({
              positionId: 'pos-al30',
              date: '2026-01-01',
              quantity: '10000',
              price: '98.5',
              currency: 'ARS',
              fxRate: '1000',
            }),
          ],
        },
      ],
      prices: new Map([
        [
          'al30',
          makePrice('al30', '106', {
            date: '2026-02-20',
            currency: 'ARS',
            source: 'data912',
          }),
        ],
      ]),
      fxByPlatform: new Map([
        ['iol', makeFx('iol', '1000', { date: '2026-02-15', source: 'mep' })],
      ]),
      cashUsd: '0',
      flows: [],
      previousSnapshots: [],
    });

    const [position] = snapshot.positions;
    expect(position?.priceNative).toBe('106');
    expect(position?.currency).toBe('ARS');
    // 10,000 VN at 106% of par = 10,600 ARS -> 10.6 USD at FX 1,000.
    expect(position?.valueUsd).toBe('10.6');
    expect(position?.priceStale).toBe(true);
    expect(position?.fxStale).toBe(true);
    expect(position?.priceSource).toBe('data912');
    expect(position?.fxSource).toBe('mep');
    expect(snapshot.fxByPlatform).toEqual({ iol: '1000' });
  });

  it('does not flag quotes dated on the snapshot date as stale', () => {
    const instrument = makeInstrument({
      id: 'al30',
      currency: 'ARS',
      quoteBasis: 'percent_of_par',
    });
    const platform = makePlatform({ id: 'iol' });

    const snapshot = buildSnapshot({
      date: '2026-02-28',
      positions: [
        {
          instrument,
          platform,
          lots: [
            makeLot({
              positionId: 'pos-al30',
              date: '2026-01-01',
              quantity: '10000',
              price: '98.5',
              currency: 'ARS',
              fxRate: '1000',
            }),
          ],
        },
      ],
      prices: new Map([
        [
          'al30',
          makePrice('al30', '106', { date: '2026-02-28', currency: 'ARS' }),
        ],
      ]),
      fxByPlatform: new Map([
        ['iol', makeFx('iol', '1000', { date: '2026-02-28' })],
      ]),
      cashUsd: '0',
      flows: [],
      previousSnapshots: [],
    });

    const [position] = snapshot.positions;
    expect(position?.priceStale).toBe(false);
    expect(position?.fxStale).toBe(false);
  });

  it('invalidates snapshots dated on or after a lot change', () => {
    const snapshots = [
      makeSnapshot('2026-01-31'),
      makeSnapshot('2026-02-28'),
      makeSnapshot('2026-03-31'),
    ];

    const kept = invalidateSnapshots(snapshots, '2026-03-01');
    expect(kept.map((snapshot) => snapshot.date)).toEqual(['2026-01-31', '2026-02-28']);
    expect(snapshots).toHaveLength(3);
    expect(invalidateSnapshots(snapshots, '2026-01-31')).toEqual([]);

    expectErrorCode(
      () => invalidateSnapshots(snapshots, '2026-02-30'),
      'INVALID_DATE',
    );
  });

  it('builds a snapshot for a closed position without a quote', () => {
    const instrument = makeInstrument();
    const platform = makePlatform();

    const snapshot = buildSnapshot({
      date: '2026-01-31',
      positions: [
        {
          instrument,
          platform,
          lots: [
            makeLot({ date: '2026-01-01', quantity: '100', price: '10' }),
            makeLot({ side: 'sell', date: '2026-01-15', quantity: '100', price: '15' }),
          ],
        },
      ],
      prices: new Map(),
      fxByPlatform: new Map(),
      cashUsd: '1500',
      flows: [],
      previousSnapshots: [],
    });

    expect(snapshot.totalValueUsd).toBe('1500');
    expect(snapshot.realizedPnlUsd).toBe('500');

    const [position] = snapshot.positions;
    expect(position?.quantity).toBe('0');
    expect(position?.priceNative).toBe('0');
    expect(position?.valueUsd).toBe('0');
    expect(position?.weightPct).toBe('0');
    expect(position?.daysHeld).toBe('0');
    expect(position?.priceStale).toBeUndefined();
    expect(position?.priceSource).toBeUndefined();
  });

  it('filters future lots without mutating them', () => {
    const instrument = makeInstrument();
    const platform = makePlatform();
    const lots = [
      makeLot({ date: '2026-01-01', quantity: '50', price: '10' }),
      makeLot({ date: '2026-01-31', quantity: '10', price: '10' }),
      makeLot({ date: '2026-05-01', quantity: '100', price: '10' }),
    ];

    const snapshot = buildSnapshot({
      date: '2026-01-31',
      positions: [{ instrument, platform, lots }],
      prices: new Map([
        [instrument.id, makePrice(instrument.id, '10', { date: '2026-01-31' })],
      ]),
      fxByPlatform: new Map(),
      cashUsd: '0',
      flows: [],
      previousSnapshots: [],
    });

    // The lot dated on the snapshot date is included; the May lot is not.
    const [position] = snapshot.positions;
    expect(position?.quantity).toBe('60');
    expect(position?.costUsd).toBe('600');
    expect(snapshot.totalValueUsd).toBe('600');
    expect(lots).toHaveLength(3);
    expect(lots.map((lot) => lot.date)).toEqual([
      '2026-01-01',
      '2026-01-31',
      '2026-05-01',
    ]);
  });

  it('does not mutate its inputs', () => {
    const instrument = makeInstrument();
    const platform = makePlatform();
    const lots = [
      makeLot({ date: '2026-01-01' }),
      makeLot({ date: '2026-05-01' }),
    ];
    const positions = [{ instrument, platform, lots }];
    const prices = new Map([
      [instrument.id, makePrice(instrument.id, '10', { date: '2026-01-31' })],
    ]);
    const fxByPlatform = new Map<string, FxRate>();
    const flows = [makeFlow({ date: '2026-01-31', amountUsd: '100' })];
    const previousSnapshots = [makeSnapshot('2026-01-15', '1000')];
    const before = JSON.stringify({ positions, flows, previousSnapshots });
    const lotsBefore = lots.map((lot) => ({ ...lot }));

    buildSnapshot({
      date: '2026-01-31',
      positions,
      prices,
      fxByPlatform,
      cashUsd: '0',
      flows,
      previousSnapshots,
    });

    expect(JSON.stringify({ positions, flows, previousSnapshots })).toBe(before);
    expect(lots).toEqual(lotsBefore);
    expect(positions[0]?.lots).toBe(lots);
    expect(prices.size).toBe(1);
    expect(fxByPlatform.size).toBe(0);
  });

  it('rejects a snapshot date already present in previousSnapshots', () => {
    const error = expectErrorCode(
      () =>
        buildSnapshot({
          date: '2026-01-31',
          positions: [],
          prices: new Map(),
          fxByPlatform: new Map(),
          cashUsd: '100',
          flows: [],
          previousSnapshots: [makeSnapshot('2026-01-31', '100')],
        }),
      'DUPLICATE_SNAPSHOT',
    );

    expect(error.details['date']).toBe('2026-01-31');
  });

  it('rejects a previous snapshot dated after the new snapshot', () => {
    const error = expectErrorCode(
      () =>
        buildSnapshot({
          date: '2026-01-31',
          positions: [],
          prices: new Map(),
          fxByPlatform: new Map(),
          cashUsd: '100',
          flows: [],
          previousSnapshots: [makeSnapshot('2026-02-28', '100')],
        }),
      'INVALID_SNAPSHOT_ORDER',
    );

    expect(error.details['value']).toBe('2026-02-28');
    expect(error.details['date']).toBe('2026-01-31');
  });

  it('rejects an invalid snapshot date', () => {
    expectErrorCode(
      () =>
        buildSnapshot({
          date: '2026-02-30',
          positions: [],
          prices: new Map(),
          fxByPlatform: new Map(),
          cashUsd: '0',
          flows: [],
          previousSnapshots: [],
        }),
      'INVALID_DATE',
    );
  });
});
