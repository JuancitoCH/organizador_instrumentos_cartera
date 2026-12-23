/**
 * Pure presentation model for the real `.cartera` dashboard.
 *
 * This module joins a validated v2 document with the calculation engine. It
 * never touches the DOM, storage, or the network, and it never mutates the
 * document it receives. Missing quotes become `incomplete` issues before the
 * engine runs; engine failures become `error` states with Spanish copy.
 */

import Decimal from 'decimal.js';
import {
  computePerformance,
  computePortfolio,
  isEngineError,
  isZero,
  nativeValue,
  tradesFromPositions,
  type Currency,
  type EngineErrorCode,
  type FxRate,
  type Instrument,
  type InstrumentType,
  type Lot,
  type PerformancePoint,
  type Platform,
  type PortfolioInput,
  type PortfolioPositionResult,
  type PriceQuote,
  type QuoteBasis,
  type Snapshot,
  type Trade,
} from '../../domain';
import { daysBetween } from '../../domain/dates';
import type { CarteraDocument } from '../../domain/document/types';
import { effectiveFxByPlatform, globalFxOn } from './fx';
import { buildPositionInputs } from './positions';

export interface DashboardIssue {
  kind: 'price' | 'fx';
  instrumentId?: string;
  platformId?: string;
  label: string;
}

export interface DashboardError {
  code: string;
  message: string;
}

export interface DashboardHolding {
  instrumentId: string;
  platformId: string;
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
  /** Dividends and interest received. */
  incomeUsd: Decimal;
  daysHeld: number;
  priceDate: string;
  priceTimestamp: string;
  priceSource: PriceQuote['source'];
  fxDate: string | null;
  priceStale: boolean;
  fxStale: boolean;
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

export interface DashboardCompositionEntry {
  name: string;
  weightPct: Decimal;
}

export interface DashboardPerformance {
  /** One point per snapshot up to the valuation date, oldest first. */
  points: PerformancePoint[];
  /** The same snapshots and the ledger trades, for gains by instrument. */
  snapshots: Snapshot[];
  trades: Trade[];
  /** Ticker and name of every instrument in the file, sold ones included. */
  instrumentNames: Record<string, { ticker: string; name: string }>;
}

/** The global ARS/USD rate in force on the valuation date. */
export interface DashboardReferenceFx {
  arsPerUsd: Decimal;
  date: string;
  source: FxRate['source'];
}

export interface Dashboard {
  source: 'real' | 'demo';
  fileName: string | null;
  asOf: string;
  totalValueUsd: Decimal;
  investedValueUsd: Decimal;
  totalCostUsd: Decimal;
  realizedPnlUsd: Decimal;
  unrealizedPnlUsd: Decimal;
  /** Dividends and interest, closed positions included. */
  incomeUsd: Decimal;
  totalPnlUsd: Decimal;
  cashUsd: Decimal;
  cashWeightPct: Decimal;
  weightsSumPct: Decimal;
  /** Null until a global rate is loaded. Only used to show pesos next to dollars. */
  referenceFx: DashboardReferenceFx | null;
  twrPct: Decimal | null;
  twrAsOf: string | null;
  /** Null when there are no snapshots or the portfolio cannot be valued. */
  performance: DashboardPerformance | null;
  stalePriceDays: number;
  holdings: DashboardHolding[];
  composition: DashboardCompositionEntry[];
  incomplete: DashboardIssue[];
  error: DashboardError | null;
  dirty: boolean;
}

export interface DashboardOptions {
  fileName?: string | null;
  dirty?: boolean;
}

interface IndexedDocument {
  instruments: Map<string, Instrument>;
  platforms: Map<string, Platform>;
  prices: Map<string, PriceQuote>;
  fxByPlatform: Map<string, FxRate>;
}

const ENGINE_MESSAGES: Partial<Record<EngineErrorCode, string>> = {
  MISSING_PRICE: 'Falta el precio de un instrumento.',
  MISSING_FX: 'Falta el tipo de cambio ARS/USD de una plataforma.',
  OVERSELL: 'Una venta supera la tenencia disponible.',
  INVALID_DATE: 'Hay una fecha inválida en la cartera.',
  DUPLICATE_POSITION: 'Hay una posición duplicada para el mismo instrumento y plataforma.',
  INVALID_PRICE: 'Hay un precio inválido para la fecha de valuación.',
  INVALID_FX: 'Hay un tipo de cambio inválido.',
};

const GENERIC_ERROR_MESSAGE = 'No se pudo calcular la cartera.';
const MISSING_REFERENCE_MESSAGE =
  'El archivo referencia un instrumento o una plataforma que no existe.';

/** Stored unit labels are plural; a price is for one of them. */
const SINGULAR_UNITS: Record<string, string> = {
  CEDEARs: 'CEDEAR',
  acciones: 'acción',
  unidades: 'unidad',
  cuotapartes: 'cuotaparte',
};

/** Human-readable unit for a native price, derived from its quote basis. */
export function derivePriceUnitLabel(instrument: Instrument): string {
  switch (instrument.quoteBasis) {
    case 'per_unit':
    case 'per_cuotaparte':
      return `por ${SINGULAR_UNITS[instrument.unitLabel] ?? instrument.unitLabel}`;
    case 'per_100_vn':
      return `por 100 ${instrument.unitLabel}`;
    case 'percent_of_par':
      return '% del valor nominal';
    default:
      // Runtime data may bypass the TypeScript union (e.g. imported files).
      return instrument.unitLabel.length > 0 ? `por ${instrument.unitLabel}` : 'por unidad';
  }
}

/**
 * Builds the dashboard view model from a validated v2 document.
 *
 * Open positions (net signed quantity > 0) must have a price, and ARS
 * instruments must have a platform FX rate dated on or before the valuation
 * date. When either is missing the dashboard reports `incomplete` issues
 * instead of asking the engine to value a fake zero quote.
 */
export function buildDashboard(
  document: CarteraDocument,
  options: DashboardOptions = {},
): Dashboard {
  const positions = buildPositionInputs(document);
  if (positions === null) {
    return emptyDashboard(document, options, {
      error: { code: 'INVALID_REFERENCE', message: MISSING_REFERENCE_MESSAGE },
    });
  }

  const index = indexDocument(document);
  const incomplete = collectIncompleteIssues(positions, index);
  if (incomplete.length > 0) {
    return emptyDashboard(document, options, { incomplete });
  }

  try {
    const result = computePortfolio({
      positions,
      prices: index.prices,
      fxByPlatform: index.fxByPlatform,
      cashUsd: document.cashUsd,
      asOf: document.valuationAsOf,
    });

    const holdings: DashboardHolding[] = [];
    for (const position of result.positions) {
      if (isZero(position.quantity)) {
        continue;
      }

      const instrument = index.instruments.get(position.instrumentId);
      const platform = index.platforms.get(position.platformId);
      const price = index.prices.get(position.instrumentId);

      if (instrument === undefined || platform === undefined) {
        return emptyDashboard(document, options, {
          error: { code: 'INVALID_REFERENCE', message: MISSING_REFERENCE_MESSAGE },
        });
      }
      if (price === undefined) {
        return emptyDashboard(document, options, { error: engineMessage('MISSING_PRICE') });
      }

      const fx =
        instrument.currency === 'ARS' ? index.fxByPlatform.get(platform.id) : undefined;
      if (instrument.currency === 'ARS' && fx === undefined) {
        return emptyDashboard(document, options, { error: engineMessage('MISSING_FX') });
      }

      holdings.push(
        toHolding(
          position,
          instrument,
          platform,
          price,
          fx,
          document.valuationAsOf,
          document.settings.stalePriceDays,
        ),
      );
    }

    const cashUsd = new Decimal(document.cashUsd);
    // One slice per instrument, even when it is held on several platforms.
    const byInstrument = new Map<string, DashboardCompositionEntry>();
    for (const holding of holdings) {
      const weightPct = (byInstrument.get(holding.instrumentId)?.weightPct ?? new Decimal(0)).plus(
        holding.weightPct,
      );
      byInstrument.set(holding.instrumentId, { name: holding.ticker, weightPct });
    }
    const composition = [...byInstrument.values()];
    if (cashUsd.gt(0)) {
      composition.push({
        name: 'Efectivo',
        weightPct: new Decimal(result.cashWeightPct),
      });
    }

    const performance = buildPerformance(document, positions);
    const twr = latestTwr(performance);
    const globalFx = globalFxOn(document.globalFx, document.valuationAsOf);

    return {
      source: 'real',
      fileName: options.fileName ?? null,
      asOf: document.valuationAsOf,
      totalValueUsd: new Decimal(result.totalValueUsd),
      investedValueUsd: new Decimal(result.investedValueUsd),
      totalCostUsd: new Decimal(result.totalCostUsd),
      realizedPnlUsd: new Decimal(result.realizedPnlUsd),
      unrealizedPnlUsd: new Decimal(result.unrealizedPnlUsd),
      incomeUsd: new Decimal(result.incomeUsd),
      totalPnlUsd: new Decimal(result.totalPnlUsd),
      cashUsd,
      cashWeightPct: new Decimal(result.cashWeightPct),
      weightsSumPct: new Decimal(result.weightsSumPct),
      referenceFx:
        globalFx === null
          ? null
          : {
              arsPerUsd: new Decimal(globalFx.arsPerUsd),
              date: globalFx.date,
              source: globalFx.source,
            },
      twrPct: twr.twrPct,
      twrAsOf: twr.twrAsOf,
      performance,
      stalePriceDays: document.settings.stalePriceDays,
      holdings,
      composition,
      incomplete: [],
      error: null,
      dirty: options.dirty ?? false,
    };
  } catch (error) {
    if (isEngineError(error)) {
      return emptyDashboard(document, options, { error: engineMessage(error.code) });
    }
    throw error;
  }
}

function indexDocument(document: CarteraDocument): IndexedDocument {
  const instruments = new Map(document.instruments.map((item) => [item.id, item] as const));
  const platforms = new Map(document.platforms.map((item) => [item.id, item] as const));
  const prices = new Map(document.prices.map((item) => [item.instrumentId, item] as const));
  const fxByPlatform = effectiveFxByPlatform(
    document.fxRates,
    document.globalFx,
    document.valuationAsOf,
    platforms.keys(),
  );

  return { instruments, platforms, prices, fxByPlatform };
}

function collectIncompleteIssues(
  positions: PortfolioInput['positions'],
  index: IndexedDocument,
): DashboardIssue[] {
  const issues: DashboardIssue[] = [];

  for (const { instrument, platform, lots } of positions) {
    const netQuantity = signedQuantity(lots);
    // Match the engine's zero tolerance: dust is not an open position and
    // therefore must not demand quotes.
    if (!netQuantity.gt(0) || isZero(netQuantity)) {
      continue;
    }

    if (!index.prices.has(instrument.id)) {
      issues.push({
        kind: 'price',
        instrumentId: instrument.id,
        platformId: platform.id,
        label: `Falta el precio de ${instrument.ticker}.`,
      });
    }

    if (instrument.currency === 'ARS' && !index.fxByPlatform.has(platform.id)) {
      issues.push({
        kind: 'fx',
        instrumentId: instrument.id,
        platformId: platform.id,
        label: `Falta el tipo de cambio de ${platform.name}.`,
      });
    }
  }

  return issues;
}

function signedQuantity(lots: readonly Lot[]): Decimal {
  let total = new Decimal(0);

  for (const lot of lots) {
    const quantity = new Decimal(lot.quantity);
    total = lot.side === 'buy' ? total.plus(quantity) : total.minus(quantity);
  }

  return total;
}

function toHolding(
  position: PortfolioPositionResult,
  instrument: Instrument,
  platform: Platform,
  price: PriceQuote,
  fx: FxRate | undefined,
  asOf: string,
  stalePriceDays: number,
): DashboardHolding {
  const quantityDecimal = new Decimal(position.quantity);
  const priceDecimal = new Decimal(price.price);
  const costUsdDecimal = new Decimal(position.costUsd);

  return {
    instrumentId: instrument.id,
    platformId: platform.id,
    ticker: instrument.ticker,
    name: instrument.name,
    type: instrument.type,
    platform: platform.name,
    quantity: position.quantity,
    unitLabel: instrument.unitLabel,
    price: price.price,
    currency: instrument.currency,
    quoteBasis: instrument.quoteBasis,
    priceUnitLabel: derivePriceUnitLabel(instrument),
    fxRate: fx?.arsPerUsd ?? null,
    costUsd: position.costUsd,
    incomeUsd: new Decimal(position.incomeUsd),
    daysHeld: Number(position.daysHeld),
    priceDate: price.date,
    priceTimestamp: price.timestamp,
    priceSource: price.source,
    fxDate: fx?.date ?? null,
    priceStale: daysBetween(price.date, asOf).gt(stalePriceDays),
    fxStale: fx !== undefined && fx.date < asOf,
    fxRateDecimal: fx === undefined ? null : new Decimal(fx.arsPerUsd),
    quantityDecimal,
    priceDecimal,
    costUsdDecimal,
    nativeValue: new Decimal(
      nativeValue(position.quantity, price.price, instrument.quoteBasis),
    ),
    valueUsd: new Decimal(position.marketValueUsd),
    cppUsd: new Decimal(position.avgCostUsd),
    pnlUsd: new Decimal(position.unrealizedPnlUsd),
    pnlPct: new Decimal(position.unrealizedPnlPct),
    weightPct: new Decimal(position.weightPct),
  };
}

/**
 * Computed from the ledger at read time instead of the stored `twr`, so files
 * written with an older convention show correct numbers.
 */
function buildPerformance(
  document: CarteraDocument,
  positions: PortfolioInput['positions'],
): DashboardPerformance | null {
  const snapshots = document.snapshots
    .filter((snapshot) => snapshot.date <= document.valuationAsOf)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (snapshots.length === 0) {
    return null;
  }

  const trades = tradesFromPositions(positions);
  const instrumentNames = Object.fromEntries(
    document.instruments.map((item) => [item.id, { ticker: item.ticker, name: item.name }]),
  );
  return {
    points: computePerformance(snapshots, trades),
    snapshots,
    trades,
    instrumentNames,
  };
}

function latestTwr(performance: DashboardPerformance | null): {
  twrPct: Decimal | null;
  twrAsOf: string | null;
} {
  const latest = performance?.points.at(-1);

  if (performance === null || performance.points.length < 2 || latest === undefined) {
    return { twrPct: null, twrAsOf: null };
  }

  return {
    twrPct: new Decimal(latest.cumulative).times(100),
    twrAsOf: latest.date,
  };
}

function engineMessage(code: EngineErrorCode): DashboardError {
  return {
    code,
    message: ENGINE_MESSAGES[code] ?? GENERIC_ERROR_MESSAGE,
  };
}

function emptyDashboard(
  document: CarteraDocument,
  options: DashboardOptions,
  state: { incomplete?: DashboardIssue[]; error?: DashboardError },
): Dashboard {
  return {
    source: 'real',
    fileName: options.fileName ?? null,
    asOf: document.valuationAsOf,
    totalValueUsd: new Decimal(0),
    investedValueUsd: new Decimal(0),
    totalCostUsd: new Decimal(0),
    realizedPnlUsd: new Decimal(0),
    unrealizedPnlUsd: new Decimal(0),
    incomeUsd: new Decimal(0),
    totalPnlUsd: new Decimal(0),
    cashUsd: new Decimal(0),
    cashWeightPct: new Decimal(0),
    weightsSumPct: new Decimal(0),
    referenceFx: null,
    twrPct: null,
    twrAsOf: null,
    performance: null,
    stalePriceDays: document.settings.stalePriceDays,
    holdings: [],
    composition: [],
    incomplete: state.incomplete ?? [],
    error: state.error ?? null,
    dirty: options.dirty ?? false,
  };
}
