/**
 * Domain types for the calculation engine.
 *
 * All money, quantity, FX, and percentage values cross the public boundary as
 * decimal strings. Internally the engine uses decimal.js. See docs/06-engine-spec.md.
 */

export type Currency = 'ARS' | 'USD';

export type InstrumentType =
  | 'cedear'
  | 'stock_ar'
  | 'stock_us'
  | 'bond'
  | 'note'
  | 'etf'
  | 'fci'
  | 'cash'
  | 'other';

export type UnitKind = 'unit' | 'vn' | 'cuotaparte' | 'lamina';

export type QuoteBasis = 'per_unit' | 'per_100_vn' | 'percent_of_par' | 'per_cuotaparte';

export type Side = 'buy' | 'sell';

export type PayoutKind = 'dividend' | 'interest' | 'amortization';

export type PriceSource = 'data912' | 'argentinadatos' | 'manual';

export interface Instrument {
  id: string;
  ticker: string;
  name: string;
  type: InstrumentType;
  /** Currency of the quote. */
  currency: Currency;
  unitKind: UnitKind;
  /** Human-readable unit label, e.g. "CEDEARs", "VN", "cuotapartes", "láminas". */
  unitLabel: string;
  quoteBasis: QuoteBasis;
  /** Explanatory only; never used for valuation. */
  cedearRatio?: string;
  dataSource: PriceSource;
  data912Panel?: 'arg_cedears' | 'arg_bonds' | 'arg_notes' | 'arg_stocks' | 'usa_adrs' | 'usa_stocks';
  data912Ticker?: string;
  /**
   * Exact ArgentinaDatos fund class name (e.g. "Mercado Fondo - Clase A").
   * Required when `dataSource` is 'argentinadatos'.
   */
  fciFund?: string;
}

export interface Platform {
  id: string;
  name: string;
}

export interface Position {
  id: string;
  instrumentId: string;
  platformId: string;
}

export interface Lot {
  id: string;
  positionId: string;
  side: Side;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  quantity: string;
  /** Native currency, expressed per the instrument quote basis. */
  price: string;
  currency: Currency;
  /** ARS per 1 USD at the trade date. Required when currency is ARS. */
  fxRate?: string;
  /** Fees in the trade currency. */
  fees?: string;
  notes?: string;
  /** Signed USD amount this lot moved the cash balance by (D27). */
  cashDeltaUsd?: string;
}

/** Money received from an instrument on a platform. */
export interface Payout {
  id: string;
  instrumentId: string;
  platformId: string;
  kind: PayoutKind;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /** Net amount received, positive, in `currency`. */
  amount: string;
  /** Currency paid; it may differ from the quote currency. */
  currency: Currency;
  /** ARS per 1 USD. Required when currency is ARS. */
  fxRate?: string;
  /** Signed USD amount this payout moved the cash balance by. */
  cashDeltaUsd?: string;
  notes?: string;
}

export interface PriceQuote {
  instrumentId: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /** Native currency, expressed per the instrument quote basis. */
  price: string;
  currency: Currency;
  source: PriceSource;
  /** ISO datetime of the observation. */
  timestamp: string;
}

export interface FxRate {
  date: string;
  platformId: string;
  /** ARS per 1 USD. */
  arsPerUsd: string;
  source: 'manual' | 'mep' | 'ccl';
}

export interface ExternalFlow {
  id: string;
  date: string;
  /** Positive = contribution, negative = withdrawal. */
  amountUsd: string;
  note?: string;
}

export interface Snapshot {
  date: string;
  totalValueUsd: string;
  totalCostUsd: string;
  realizedPnlUsd: string;
  unrealizedPnlUsd: string;
  twr: string;
  fxByPlatform: Record<string, string>;
  positions: SnapshotPosition[];
}

export interface SnapshotPosition {
  instrumentId: string;
  platformId: string;
  quantity: string;
  priceNative: string;
  currency: Currency;
  valueUsd: string;
  costUsd: string;
  weightPct: string;
  unrealizedPnlUsd: string;
  daysHeld: string;
  /** True when the position reused a price older than the snapshot date. */
  priceStale?: boolean;
  /** True when the position reused an FX rate older than the snapshot date. */
  fxStale?: boolean;
  /** Source of the price used for this position. */
  priceSource?: PriceSource;
  /** Source of the FX rate used for this position. */
  fxSource?: FxRate['source'];
}

export interface PositionResult {
  quantity: string;
  costUsd: string;
  /** costUsd / quantity, 0 when quantity is 0. */
  avgCostUsd: string;
  marketValueUsd: string;
  unrealizedPnlUsd: string;
  unrealizedPnlPct: string;
  realizedPnlUsd: string;
  weightPct: string;
  daysHeld: string;
}
