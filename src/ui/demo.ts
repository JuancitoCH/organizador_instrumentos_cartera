import Decimal from 'decimal.js';
import type { Currency, InstrumentType, QuoteBasis } from '../engine/types';
import type {
  Dashboard,
  DashboardCompositionEntry,
  DashboardHolding,
} from './dashboard';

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
  totalPnlUsd: demoPortfolio.totalPnlUsd,
  cashUsd: demoPortfolio.cashUsd,
  cashWeightPct: demoPortfolio.cashWeightPct,
  weightsSumPct: demoPortfolio.positionsWeightPct,
  twrPct: demoPortfolio.twrPct,
  twrAsOf: DEMO_AS_OF,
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
