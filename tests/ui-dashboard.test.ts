import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import type { Instrument, Snapshot } from '../src/domain/types';
import { createEmptyCartera, type CarteraDocument } from '../src/infrastructure/persistence/cartera-file';
import { buildDashboard, derivePriceUnitLabel } from '../src/application/queries/dashboard';

const NOW = '2026-10-28T12:00:00.000Z';
const AS_OF = '2026-10-28';

function baseInstrument(overrides: Partial<Instrument> = {}): Instrument {
  return {
    id: 'inst-aapl',
    ticker: 'AAPL',
    name: 'Apple CEDEAR',
    type: 'cedear',
    currency: 'ARS',
    unitKind: 'unit',
    unitLabel: 'CEDEARs',
    quoteBasis: 'per_unit',
    dataSource: 'manual',
    ...overrides,
  };
}

function makeDocument(): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.valuationAsOf = AS_OF;
  document.cashUsd = '1250';
  document.platforms.push({ id: 'iol', name: 'IOL' });
  document.instruments.push(baseInstrument());
  document.positions.push({
    id: 'pos-aapl',
    instrumentId: 'inst-aapl',
    platformId: 'iol',
  });
  document.lots.push({
    id: 'lot-1',
    positionId: 'pos-aapl',
    side: 'buy',
    date: '2026-01-01',
    quantity: '120',
    price: '20000',
    currency: 'ARS',
    fxRate: '1000',
  });
  document.prices.push({
    instrumentId: 'inst-aapl',
    date: AS_OF,
    price: '28560',
    currency: 'ARS',
    source: 'manual',
    timestamp: '2026-10-28T12:00:00.000Z',
  });
  document.fxRates.push({
    date: AS_OF,
    platformId: 'iol',
    arsPerUsd: '1570',
    source: 'manual',
  });
  return document;
}

/** Stored `twr` is deliberately wrong: the dashboard computes it from holdings. */
function makeSnapshot(date: string, valueUsd: string): Snapshot {
  return {
    date,
    totalValueUsd: valueUsd,
    totalCostUsd: '0',
    realizedPnlUsd: '0',
    unrealizedPnlUsd: '0',
    twr: '9',
    fxByPlatform: {},
    positions: [
      {
        instrumentId: 'inst-aapl',
        platformId: 'iol',
        quantity: '1',
        priceNative: valueUsd,
        currency: 'ARS',
        valueUsd,
        costUsd: '0',
        weightPct: '0',
        unrealizedPnlUsd: '0',
        daysHeld: '0',
      },
    ],
  };
}

function closedPositionDocument(): CarteraDocument {
  const document = makeDocument();
  document.cashUsd = '0';
  document.instruments = [baseInstrument({ currency: 'USD', unitLabel: 'units' })];
  document.prices = [];
  document.fxRates = [];
  document.lots = [
    {
      id: 'buy',
      positionId: 'pos-aapl',
      side: 'buy',
      date: '2026-01-01',
      quantity: '10',
      price: '100',
      currency: 'USD',
    },
    {
      id: 'sell',
      positionId: 'pos-aapl',
      side: 'sell',
      date: '2026-06-01',
      quantity: '10',
      price: '150',
      currency: 'USD',
    },
  ];
  return document;
}

function openUsdDocument(): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.valuationAsOf = AS_OF;
  document.cashUsd = '0';
  document.platforms.push({ id: 'bull', name: 'Bull' });
  document.instruments.push(
    baseInstrument({
      id: 'inst-msft',
      ticker: 'MSFT',
      name: 'Microsoft',
      type: 'stock_us',
      currency: 'USD',
      unitLabel: 'units',
    }),
  );
  document.positions.push({
    id: 'pos-msft',
    instrumentId: 'inst-msft',
    platformId: 'bull',
  });
  document.lots.push({
    id: 'lot-msft',
    positionId: 'pos-msft',
    side: 'buy',
    date: '2026-01-01',
    quantity: '5',
    price: '400',
    currency: 'USD',
  });
  document.prices.push({
    instrumentId: 'inst-msft',
    date: AS_OF,
    price: '420',
    currency: 'USD',
    source: 'manual',
    timestamp: NOW,
  });
  return document;
}

function multiPlatformFxDocument(): CarteraDocument {
  const document = makeDocument();
  document.instruments.push(
    baseInstrument({
      id: 'inst-ggal',
      ticker: 'GGAL',
      name: 'Grupo Galicia',
      type: 'stock_ar',
      unitLabel: 'acciones',
    }),
  );
  document.platforms.push({ id: 'bull', name: 'Bull' });
  document.positions.push({
    id: 'pos-ggal',
    instrumentId: 'inst-ggal',
    platformId: 'bull',
  });
  document.lots.push({
    id: 'lot-ggal',
    positionId: 'pos-ggal',
    side: 'buy',
    date: '2026-02-01',
    quantity: '10',
    price: '5000',
    currency: 'ARS',
    fxRate: '1000',
  });
  document.prices.push({
    instrumentId: 'inst-ggal',
    date: AS_OF,
    price: '6500',
    currency: 'ARS',
    source: 'manual',
    timestamp: NOW,
  });
  document.fxRates = [
    { date: '2026-10-20', platformId: 'iol', arsPerUsd: '1000', source: 'manual' },
    { date: AS_OF, platformId: 'iol', arsPerUsd: '1500', source: 'manual' },
    { date: AS_OF, platformId: 'iol', arsPerUsd: '1570', source: 'manual' },
    { date: '2026-10-24', platformId: 'bull', arsPerUsd: '1550', source: 'manual' },
    { date: '2026-10-25', platformId: 'bull', arsPerUsd: '1600', source: 'manual' },
    { date: '2026-10-25', platformId: 'bull', arsPerUsd: '1650', source: 'manual' },
    { date: '2026-11-01', platformId: 'bull', arsPerUsd: '9999', source: 'manual' },
  ];
  return document;
}

describe('buildDashboard', () => {
  it('builds an ARS CEDEAR holding with totals, composition, days and weight', () => {
    const document = makeDocument();
    const before = JSON.stringify(document);
    const dashboard = buildDashboard(document, { fileName: 'cartera.cartera' });

    expect(JSON.stringify(document)).toBe(before);
    expect(dashboard.source).toBe('real');
    expect(dashboard.fileName).toBe('cartera.cartera');
    expect(dashboard.dirty).toBe(false);
    expect(dashboard.asOf).toBe(AS_OF);
    expect(dashboard.error).toBeNull();
    expect(dashboard.incomplete).toEqual([]);
    expect(dashboard.holdings).toHaveLength(1);

    const holding = dashboard.holdings[0];
    const expectedValue = new Decimal(3_427_200).dividedBy(1570);

    expect(holding?.ticker).toBe('AAPL');
    expect(holding?.name).toBe('Apple CEDEAR');
    expect(holding?.type).toBe('cedear');
    expect(holding?.platform).toBe('IOL');
    expect(holding?.platformId).toBe('iol');
    expect(holding?.quantity).toBe('120');
    expect(holding?.quantityDecimal.toFixed(0)).toBe('120');
    expect(holding?.unitLabel).toBe('CEDEARs');
    expect(holding?.price).toBe('28560');
    expect(holding?.priceDecimal.toFixed(0)).toBe('28560');
    expect(holding?.currency).toBe('ARS');
    expect(holding?.quoteBasis).toBe('per_unit');
    expect(holding?.priceUnitLabel).toBe('por CEDEARs');
    expect(holding?.fxRate).toBe('1570');
    expect(holding?.fxRateDecimal?.toFixed(0)).toBe('1570');
    expect(holding?.priceDate).toBe(AS_OF);
    expect(holding?.fxDate).toBe(AS_OF);
    expect(holding?.priceStale).toBe(false);
    expect(holding?.fxStale).toBe(false);
    expect(holding?.costUsd).toBe('2400');
    expect(holding?.costUsdDecimal.toFixed(2)).toBe('2400.00');
    expect(holding?.cppUsd.toFixed(2)).toBe('20.00');
    expect(holding?.daysHeld).toBe(300);
    expect(holding?.nativeValue.toFixed(2)).toBe('3427200.00');
    expect(holding?.valueUsd.toFixed(10)).toBe(expectedValue.toFixed(10));
    expect(holding?.pnlUsd.toFixed(10)).toBe(expectedValue.minus(2400).toFixed(10));
    expect(holding?.weightPct.toFixed(10)).toBe(
      expectedValue.dividedBy(expectedValue.plus(1250)).times(100).toFixed(10),
    );

    expect(dashboard.totalValueUsd.toFixed(10)).toBe(
      expectedValue.plus(1250).toFixed(10),
    );
    expect(dashboard.investedValueUsd.toFixed(10)).toBe(expectedValue.toFixed(10));
    expect(dashboard.totalCostUsd.toFixed(2)).toBe('2400.00');
    expect(dashboard.unrealizedPnlUsd.toFixed(10)).toBe(
      expectedValue.minus(2400).toFixed(10),
    );
    expect(dashboard.cashUsd.toFixed(2)).toBe('1250.00');
    expect(Number(dashboard.weightsSumPct.plus(dashboard.cashWeightPct).toFixed(6))).toBe(
      100,
    );
    expect(dashboard.composition.map((entry) => entry.name)).toEqual(['AAPL', 'Efectivo']);
    expect(dashboard.composition[0]?.weightPct.toFixed(10)).toBe(
      holding?.weightPct.toFixed(10),
    );
    expect(dashboard.twrPct).toBeNull();
    expect(dashboard.twrAsOf).toBeNull();
  });

  it('reports a missing price as incomplete instead of throwing', () => {
    const document = makeDocument();
    document.prices = [];

    const dashboard = buildDashboard(document);

    expect(dashboard.error).toBeNull();
    expect(dashboard.incomplete).toHaveLength(1);
    expect(dashboard.incomplete[0]?.kind).toBe('price');
    expect(dashboard.incomplete[0]?.instrumentId).toBe('inst-aapl');
    expect(dashboard.incomplete[0]?.platformId).toBe('iol');
    expect(dashboard.holdings).toEqual([]);
    expect(dashboard.composition).toEqual([]);
    expect(dashboard.totalValueUsd.isZero()).toBe(true);
    expect(dashboard.investedValueUsd.isZero()).toBe(true);
    expect(dashboard.cashUsd.isZero()).toBe(true);
    expect(dashboard.twrPct).toBeNull();
  });

  it('reports a missing FX rate for an ARS instrument as incomplete', () => {
    const document = makeDocument();
    document.fxRates = [];

    const dashboard = buildDashboard(document);

    expect(dashboard.error).toBeNull();
    expect(dashboard.incomplete).toHaveLength(1);
    expect(dashboard.incomplete[0]?.kind).toBe('fx');
    expect(dashboard.incomplete[0]?.platformId).toBe('iol');
    expect(dashboard.holdings).toEqual([]);
    expect(dashboard.totalValueUsd.isZero()).toBe(true);
  });

  it('marks a price dated before the valuation date as stale', () => {
    const document = makeDocument();
    const price = document.prices[0];
    if (price !== undefined) {
      price.date = '2026-10-20';
    }

    const dashboard = buildDashboard(document);

    expect(dashboard.holdings[0]?.priceStale).toBe(true);
    expect(dashboard.holdings[0]?.fxStale).toBe(false);
    expect(dashboard.holdings[0]?.priceDate).toBe('2026-10-20');
  });

  it('uses the configured stale threshold instead of flagging any older price', () => {
    const document = makeDocument();
    const price = document.prices[0];
    if (price !== undefined) {
      price.date = '2026-10-25';
    }

    const fresh = buildDashboard(document);
    document.settings.stalePriceDays = 2;
    const stale = buildDashboard(document);

    expect(fresh.holdings[0]?.priceStale).toBe(false);
    expect(fresh.stalePriceDays).toBe(7);
    expect(stale.holdings[0]?.priceStale).toBe(true);
  });

  it('marks an FX rate dated before the valuation date as stale', () => {
    const document = makeDocument();
    const fx = document.fxRates[0];
    if (fx !== undefined) {
      fx.date = '2026-10-20';
    }

    const dashboard = buildDashboard(document);

    expect(dashboard.holdings[0]?.fxDate).toBe('2026-10-20');
    expect(dashboard.holdings[0]?.fxStale).toBe(true);
    expect(dashboard.holdings[0]?.priceStale).toBe(false);
  });

  it('selects the latest FX rate per platform and keeps the last entry on equal dates', () => {
    const dashboard = buildDashboard(multiPlatformFxDocument());

    expect(dashboard.error).toBeNull();
    expect(dashboard.incomplete).toEqual([]);
    expect(dashboard.holdings).toHaveLength(2);

    const rates = new Map(
      dashboard.holdings.map((holding) => [holding.platformId, holding.fxRate] as const),
    );
    expect(rates.get('iol')).toBe('1570');
    expect(rates.get('bull')).toBe('1650');

    const dates = new Map(
      dashboard.holdings.map((holding) => [holding.platformId, holding.fxDate] as const),
    );
    expect(dates.get('iol')).toBe(AS_OF);
    expect(dates.get('bull')).toBe('2026-10-25');
  });

  it('exposes no FX data for an open USD holding', () => {
    const dashboard = buildDashboard(openUsdDocument());

    expect(dashboard.error).toBeNull();
    expect(dashboard.holdings).toHaveLength(1);

    const holding = dashboard.holdings[0];
    expect(holding?.currency).toBe('USD');
    expect(holding?.fxRate).toBeNull();
    expect(holding?.fxDate).toBeNull();
    expect(holding?.fxStale).toBe(false);
    expect(holding?.fxRateDecimal).toBeNull();
  });

  it('skips a closed position from holdings and keeps realized P&L', () => {
    const dashboard = buildDashboard(closedPositionDocument());

    expect(dashboard.error).toBeNull();
    expect(dashboard.incomplete).toEqual([]);
    expect(dashboard.holdings).toEqual([]);
    expect(dashboard.composition).toEqual([]);
    expect(dashboard.realizedPnlUsd.toFixed(2)).toBe('500.00');
    expect(dashboard.unrealizedPnlUsd.isZero()).toBe(true);
    expect(dashboard.totalPnlUsd.toFixed(2)).toBe('500.00');
    expect(dashboard.totalValueUsd.isZero()).toBe(true);
  });

  it('treats dust quantities as closed during preflight and holdings', () => {
    const paired = closedPositionDocument();
    paired.lots = [
      {
        id: 'buy',
        positionId: 'pos-aapl',
        side: 'buy',
        date: '2026-01-01',
        quantity: '1',
        price: '1',
        currency: 'USD',
      },
      {
        id: 'sell',
        positionId: 'pos-aapl',
        side: 'sell',
        date: '2026-06-01',
        quantity: '0.9999999999999',
        price: '1',
        currency: 'USD',
      },
    ];

    const pairedDashboard = buildDashboard(paired);

    expect(pairedDashboard.incomplete).toEqual([]);
    expect(pairedDashboard.error).toBeNull();
    expect(pairedDashboard.holdings).toEqual([]);

    const buyOnly = closedPositionDocument();
    buyOnly.lots = [
      {
        id: 'buy',
        positionId: 'pos-aapl',
        side: 'buy',
        date: '2026-01-01',
        quantity: '0.0000000000001',
        price: '1',
        currency: 'USD',
      },
    ];

    const buyOnlyDashboard = buildDashboard(buyOnly);

    expect(buyOnlyDashboard.incomplete).toEqual([]);
    expect(buyOnlyDashboard.error).toBeNull();
    expect(buyOnlyDashboard.holdings).toEqual([]);
  });

  it('returns an OVERSELL error state without throwing', () => {
    const document = closedPositionDocument();
    const sell = document.lots[1];
    if (sell !== undefined) {
      sell.quantity = '20';
    }

    const dashboard = buildDashboard(document);

    expect(dashboard.error?.code).toBe('OVERSELL');
    expect(dashboard.error?.message).toBe('Una venta supera la tenencia disponible.');
    expect(dashboard.holdings).toEqual([]);
    expect(dashboard.totalValueUsd.isZero()).toBe(true);
    expect(dashboard.twrPct).toBeNull();
  });

  it('maps an INVALID_DATE engine error to the dashboard error state', () => {
    const document = closedPositionDocument();
    const buy = document.lots[0];
    if (buy !== undefined) {
      buy.date = '2026-12-31';
    }

    const dashboard = buildDashboard(document);

    expect(dashboard.error?.code).toBe('INVALID_DATE');
    expect(dashboard.error?.message).toBe('Hay una fecha inválida en la cartera.');
    expect(dashboard.holdings).toEqual([]);
  });

  it('uses the latest eligible snapshot for TWR when there are at least two', () => {
    const document = makeDocument();
    document.snapshots = [
      makeSnapshot('2026-06-01', '1000'),
      makeSnapshot(AS_OF, '1074.2'),
      makeSnapshot('2026-12-31', '1500'),
    ];

    const dashboard = buildDashboard(document);

    expect(dashboard.twrPct?.toFixed(4)).toBe('7.4200');
    expect(dashboard.twrAsOf).toBe(AS_OF);
  });

  it('returns no TWR with fewer than two eligible snapshots', () => {
    const document = makeDocument();
    document.snapshots = [makeSnapshot(AS_OF, '1000')];

    expect(buildDashboard(document).twrPct).toBeNull();

    document.snapshots.push(makeSnapshot('2026-12-31', '1100'));
    expect(buildDashboard(document).twrPct).toBeNull();
  });

  it('returns an INVALID_REFERENCE error instead of throwing', () => {
    const document = makeDocument();
    document.positions.push({
      id: 'pos-missing',
      instrumentId: 'missing-instrument',
      platformId: 'iol',
    });

    const dashboard = buildDashboard(document);

    expect(dashboard.error?.code).toBe('INVALID_REFERENCE');
    expect(dashboard.holdings).toEqual([]);
    expect(dashboard.totalValueUsd.isZero()).toBe(true);
  });
});

describe('derivePriceUnitLabel', () => {
  it('covers all four quote bases', () => {
    const instrument = baseInstrument();

    expect(derivePriceUnitLabel(instrument)).toBe('por CEDEARs');
    expect(
      derivePriceUnitLabel({ ...instrument, quoteBasis: 'per_100_vn', unitLabel: 'VN' }),
    ).toBe('por 100 VN');
    expect(
      derivePriceUnitLabel({
        ...instrument,
        quoteBasis: 'percent_of_par',
        unitLabel: 'VN',
      }),
    ).toBe('% del valor nominal');
    expect(
      derivePriceUnitLabel({
        ...instrument,
        quoteBasis: 'per_cuotaparte',
        unitLabel: 'cuotapartes',
      }),
    ).toBe('por cuotapartes');
  });

  it('falls back for an unexpected runtime quote basis', () => {
    const instrument: Instrument = {
      ...baseInstrument(),
      quoteBasis: 'per_unknown' as unknown as Instrument['quoteBasis'],
    };

    expect(derivePriceUnitLabel(instrument)).toBe('por CEDEARs');
    expect(derivePriceUnitLabel({ ...instrument, unitLabel: '' })).toBe('por unidad');
  });
});
