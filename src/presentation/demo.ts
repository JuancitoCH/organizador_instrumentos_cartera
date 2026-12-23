import Decimal from 'decimal.js';
import { computePerformance, type Trade } from '../domain/twr';
import type { Currency, InstrumentType, QuoteBasis, Snapshot } from '../domain/types';
import type {
  Dashboard,
  DashboardCompositionEntry,
  DashboardHolding,
  DashboardPerformance,
} from '../application/queries/dashboard';

/**
 * Demo-only Decimal constructor. The UI must not call `Decimal.set`:
 * the calculation engine owns the global decimal.js configuration.
 */
const DemoDecimal = Decimal.clone({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export const DEMO_AS_OF = '2026-10-28';
export const DEMO_TWR_PCT = '7.42';
export const DEMO_CASH_USD = '1250';

interface DemoRow {
  id: string;
  ticker: string;
  name: string;
  type: InstrumentType;
  platform: string;
  quantity: string;
  unitLabel: string;
  price: string;
  currency: Currency;
  quoteBasis: QuoteBasis;
  priceUnitLabel: string;
  fxRate: string | null;
  costUsd: string;
  daysHeld: number;
}

export interface DemoHolding extends DemoRow {
  fxRateDecimal: Decimal | null;
  quantityDecimal: Decimal;
  priceDecimal: Decimal;
  costUsdDecimal: Decimal;
  nativeValue: Decimal;
  valueUsd: Decimal;
  cppUsd: Decimal;
  pnlUsd: Decimal;
  pnlPct: Decimal;
  weightPct: Decimal;
}

export interface DemoPortfolio {
  holdings: DemoHolding[];
  cashUsd: Decimal;
  positionsValueUsd: Decimal;
  totalCostUsd: Decimal;
  totalValueUsd: Decimal;
  totalPnlUsd: Decimal;
  positionsWeightPct: Decimal;
  cashWeightPct: Decimal;
  twrPct: Decimal;
}

const ROWS: DemoRow[] = [
  {
    id: 'aapl',
    ticker: 'AAPL',
    name: 'Apple CEDEAR',
    type: 'cedear',
    platform: 'IOL',
    quantity: '120',
    unitLabel: 'CEDEARs',
    price: '28560',
    currency: 'ARS',
    quoteBasis: 'per_unit',
    priceUnitLabel: 'por CEDEAR',
    fxRate: '1570',
    costUsd: '1980',
    daysHeld: 412,
  },
  {
    id: 'ggal',
    ticker: 'GGAL',
    name: 'Grupo Galicia',
    type: 'stock_ar',
    platform: 'Bull',
    quantity: '300',
    unitLabel: 'acciones',
    price: '6200',
    currency: 'ARS',
    quoteBasis: 'per_unit',
    priceUnitLabel: 'por acción',
    fxRate: '1564.31',
    costUsd: '1050',
    daysHeld: 210,
  },
  {
    id: 'al30',
    ticker: 'AL30',
    name: 'Bonar 2030',
    type: 'bond',
    platform: 'IOL',
    quantity: '10000',
    unitLabel: 'VN',
    price: '84920',
    currency: 'ARS',
    quoteBasis: 'per_100_vn',
    priceUnitLabel: 'por 100 VN',
    fxRate: '1570',
    costUsd: '5100',
    daysHeld: 180,
  },
  {
    id: 'bba27',
    ticker: 'BBA27',
    name: 'Bono BBA27',
    type: 'note',
    platform: 'Bull',
    quantity: '5000',
    unitLabel: 'VN',
    price: '106',
    currency: 'USD',
    quoteBasis: 'percent_of_par',
    priceUnitLabel: '% del valor nominal',
    fxRate: null,
    costUsd: '5150',
    daysHeld: 95,
  },
  {
    id: 'fci-balanz',
    ticker: 'FCI',
    name: 'Balanz Capital Ahorro',
    type: 'fci',
    platform: 'Balanz',
    quantity: '25',
    unitLabel: 'cuotapartes',
    price: '1234.56',
    currency: 'ARS',
    quoteBasis: 'per_cuotaparte',
    priceUnitLabel: 'por cuotaparte',
    fxRate: '1570',
    costUsd: '18.50',
    daysHeld: 60,
  },
];

/** Native value for a quote basis. Mirrors the engine contract; demo-only. */
export function demoNativeValue(quantity: Decimal, price: Decimal, basis: QuoteBasis): Decimal {
  switch (basis) {
    case 'per_unit':
    case 'per_cuotaparte':
      return quantity.times(price);
    case 'per_100_vn':
      return quantity.div(100).times(price);
    case 'percent_of_par':
      return quantity.times(price).div(100);
  }
}

function buildHolding(row: DemoRow): DemoHolding {
  const quantityDecimal = new DemoDecimal(row.quantity);
  const priceDecimal = new DemoDecimal(row.price);
  const costUsdDecimal = new DemoDecimal(row.costUsd);
  const fxRateDecimal = row.fxRate === null ? null : new DemoDecimal(row.fxRate);
  const nativeValue = demoNativeValue(quantityDecimal, priceDecimal, row.quoteBasis);
  const valueUsd = fxRateDecimal === null ? nativeValue : nativeValue.div(fxRateDecimal);
  const pnlUsd = valueUsd.minus(costUsdDecimal);
  const pnlPct = costUsdDecimal.isZero() ? new DemoDecimal(0) : pnlUsd.div(costUsdDecimal).times(100);
  const cppUsd = quantityDecimal.isZero() ? new DemoDecimal(0) : costUsdDecimal.div(quantityDecimal);

  return {
    ...row,
    fxRateDecimal,
    quantityDecimal,
    priceDecimal,
    costUsdDecimal,
    nativeValue,
    valueUsd,
    cppUsd,
    pnlUsd,
    pnlPct,
    weightPct: new DemoDecimal(0),
  };
}

function buildPortfolio(): DemoPortfolio {
  const cashUsd = new DemoDecimal(DEMO_CASH_USD);
  const holdings = ROWS.map(buildHolding);
  const positionsValueUsd = holdings.reduce((sum, holding) => sum.plus(holding.valueUsd), new DemoDecimal(0));
  const totalCostUsd = holdings.reduce((sum, holding) => sum.plus(holding.costUsdDecimal), new DemoDecimal(0));
  const totalValueUsd = positionsValueUsd.plus(cashUsd);
  const totalPnlUsd = positionsValueUsd.minus(totalCostUsd);

  for (const holding of holdings) {
    holding.weightPct = totalValueUsd.isZero()
      ? new DemoDecimal(0)
      : holding.valueUsd.div(totalValueUsd).times(100);
  }

  return {
    holdings,
    cashUsd,
    positionsValueUsd,
    totalCostUsd,
    totalValueUsd,
    totalPnlUsd,
    positionsWeightPct: totalValueUsd.isZero()
      ? new DemoDecimal(0)
      : positionsValueUsd.div(totalValueUsd).times(100),
    cashWeightPct: totalValueUsd.isZero() ? new DemoDecimal(0) : cashUsd.div(totalValueUsd).times(100),
    twrPct: new DemoDecimal(DEMO_TWR_PCT),
  };
}

export const demoPortfolio: DemoPortfolio = buildPortfolio();

function toDashboardHolding(holding: DemoHolding): DashboardHolding {
  return {
    instrumentId: holding.id,
    platformId: holding.platform.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'other',
    ticker: holding.ticker,
    name: holding.name,
    type: holding.type,
    platform: holding.platform,
    quantity: holding.quantity,
    unitLabel: holding.unitLabel,
    price: holding.price,
    currency: holding.currency,
    quoteBasis: holding.quoteBasis,
    priceUnitLabel: holding.priceUnitLabel,
    fxRate: holding.fxRate,
    costUsd: holding.costUsd,
    incomeUsd: new DemoDecimal(0),
    daysHeld: holding.daysHeld,
    priceDate: DEMO_AS_OF,
    priceTimestamp: `${DEMO_AS_OF}T00:00:00.000Z`,
    priceSource: 'manual',
    fxDate: holding.fxRate === null ? null : DEMO_AS_OF,
    priceStale: false,
    fxStale: false,
    fxRateDecimal: holding.fxRateDecimal,
    quantityDecimal: holding.quantityDecimal,
    priceDecimal: holding.priceDecimal,
    costUsdDecimal: holding.costUsdDecimal,
    nativeValue: holding.nativeValue,
    valueUsd: holding.valueUsd,
    cppUsd: holding.cppUsd,
    pnlUsd: holding.pnlUsd,
    pnlPct: holding.pnlPct,
    weightPct: holding.weightPct,
  };
}

const DEMO_COMPOSITION: DashboardCompositionEntry[] = [
  ...demoPortfolio.holdings.map((holding) => ({
    name: holding.ticker,
    weightPct: holding.weightPct,
  })),
  { name: 'Efectivo', weightPct: demoPortfolio.cashWeightPct },
];

const DEMO_DAYS = 90;

/** Purchases inside the sample window, as days before the valuation date. */
const DEMO_BUYS: ReadonlyArray<{ id: string; daysAgo: number; amountUsd: string }> = [
  { id: 'fci-balanz', daysAgo: 60, amountUsd: '18.50' },
  { id: 'aapl', daysAgo: 38, amountUsd: '900' },
];

/** Repeating daily returns in basis points: mostly small, with some bad days. */
const DEMO_WAVE = [42, -18, 25, 61, -47, 12, -73, 38, 55, -9, 17, -31, 66, -22];

function demoDate(daysAgo: number): string {
  const date = new Date(`${DEMO_AS_OF}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

/**
 * A deterministic history that ends at the demo positions. The daily returns are
 * scaled so they chain to `DEMO_TWR_PCT`, and the points come from the engine.
 */
function buildDemoPerformance(): DashboardPerformance {
  const target = new DemoDecimal(DEMO_TWR_PCT).div(100).plus(1);
  const raw = Array.from({ length: DEMO_DAYS }, (_, day) =>
    new DemoDecimal(DEMO_WAVE[(day * 5 + Math.floor(day / 9) * 3) % DEMO_WAVE.length] ?? 0)
      .div(10000)
      .plus(1),
  );
  const rawGrowth = raw.reduce((product, factor) => product.times(factor), new DemoDecimal(1));
  const correction = target.div(rawGrowth).pow(new DemoDecimal(1).div(DEMO_DAYS));
  /** `factors[t]` is the growth from day t - 1 to day t; day 0 is the start. */
  const factors = [new DemoDecimal(1), ...raw.map((factor) => factor.times(correction))];
  const buysOn = (day: number): Decimal =>
    DEMO_BUYS.filter((buy) => DEMO_DAYS - buy.daysAgo === day).reduce(
      (sum, buy) => sum.plus(buy.amountUsd),
      new DemoDecimal(0),
    );

  // Walk back from today: V(t-1) = V(t) / factor(t) - buys(t).
  const totals: Decimal[] = [];
  totals[DEMO_DAYS] = demoPortfolio.positionsValueUsd;
  for (let day = DEMO_DAYS; day > 0; day -= 1) {
    totals[day - 1] = (totals[day] as Decimal).div(factors[day] as Decimal).minus(buysOn(day));
  }

  // AAPL takes what the others leave, so each day adds up to the total.
  const others = demoPortfolio.holdings.filter((holding) => holding.id !== 'aapl');
  const growth: Decimal[] = [new DemoDecimal(1)];
  for (let day = 1; day <= DEMO_DAYS; day += 1) {
    growth[day] = (growth[day - 1] as Decimal).times(factors[day] as Decimal);
  }

  const snapshots: Snapshot[] = totals.map((total, day) => {
    const daysAgo = DEMO_DAYS - day;
    let rest = total;
    const values = others.flatMap((holding, index) => {
      const bought = DEMO_BUYS.find((buy) => buy.id === holding.id);
      if (bought !== undefined && daysAgo > bought.daysAgo) return [];
      // Each instrument follows the market with its own ripple, flat today.
      const ripple = new DemoDecimal(((daysAgo * (index + 3)) % 11) - 5)
        .times(daysAgo === 0 ? 0 : 1)
        .div(2000)
        .plus(1);
      const value = holding.valueUsd
        .times(growth[day] as Decimal)
        .div(growth[DEMO_DAYS] as Decimal)
        .times(ripple);
      rest = rest.minus(value);
      return [{ holding, value }];
    });
    const aapl = demoPortfolio.holdings.find((holding) => holding.id === 'aapl') as DemoHolding;
    const cost = DEMO_BUYS.filter((buy) => buy.daysAgo < daysAgo).reduce(
      (sum, buy) => sum.minus(buy.amountUsd),
      demoPortfolio.totalCostUsd,
    );

    return {
      date: demoDate(daysAgo),
      totalValueUsd: total.plus(demoPortfolio.cashUsd).toString(),
      totalCostUsd: cost.toString(),
      realizedPnlUsd: '0',
      unrealizedPnlUsd: total.minus(cost).toString(),
      twr: '0',
      fxByPlatform: {},
      positions: [{ holding: aapl, value: rest }, ...values].map(({ holding, value }) => ({
        instrumentId: holding.id,
        platformId: holding.platform.toLowerCase(),
        quantity: holding.quantity,
        priceNative: holding.price,
        currency: holding.currency,
        valueUsd: value.toString(),
        costUsd: holding.costUsd,
        weightPct: '0',
        unrealizedPnlUsd: '0',
        daysHeld: String(Math.max(holding.daysHeld - daysAgo, 0)),
      })),
    };
  });
  const trades: Trade[] = DEMO_BUYS.map((buy) => ({
    date: demoDate(buy.daysAgo),
    instrumentId: buy.id,
    side: 'buy',
    amountUsd: buy.amountUsd,
  }));

  return {
    points: computePerformance(snapshots, trades),
    snapshots,
    trades,
    instrumentNames: Object.fromEntries(
      ROWS.map((row) => [row.id, { ticker: row.ticker, name: row.name }]),
    ),
  };
}

/** Read-only demo dashboard used by the UI without a `.cartera` session. */
export const demoDashboard: Dashboard = {
  source: 'demo',
  fileName: null,
  asOf: DEMO_AS_OF,
  totalValueUsd: demoPortfolio.totalValueUsd,
  investedValueUsd: demoPortfolio.positionsValueUsd,
  totalCostUsd: demoPortfolio.totalCostUsd,
  realizedPnlUsd: new DemoDecimal(0),
  unrealizedPnlUsd: demoPortfolio.totalPnlUsd,
  incomeUsd: new DemoDecimal(0),
  totalPnlUsd: demoPortfolio.totalPnlUsd,
  cashUsd: demoPortfolio.cashUsd,
  cashWeightPct: demoPortfolio.cashWeightPct,
  weightsSumPct: demoPortfolio.positionsWeightPct,
  referenceFx: { arsPerUsd: new DemoDecimal('1570'), date: DEMO_AS_OF, source: 'mep' },
  twrPct: demoPortfolio.twrPct,
  twrAsOf: DEMO_AS_OF,
  performance: buildDemoPerformance(),
  stalePriceDays: 7,
  holdings: demoPortfolio.holdings.map(toDashboardHolding),
  composition: DEMO_COMPOSITION,
  incomplete: [],
  error: null,
  dirty: false,
};

export interface DemoInstrumentOption {
  id: string;
  label: string;
  quoteBasis: QuoteBasis;
  priceUnitLabel: string;
}

export const demoInstrumentOptions: DemoInstrumentOption[] = ROWS.map((row) => ({
  id: row.id,
  label: `${row.ticker} (${row.name})`,
  quoteBasis: row.quoteBasis,
  priceUnitLabel: row.priceUnitLabel,
}));
