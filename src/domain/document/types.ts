/**
 * Document types for the plaintext `.cartera` payload.
 *
 * The portfolio entities reuse the engine types verbatim so storage and
 * calculation can never drift into two incompatible models.
 */

import type {
  ExternalFlow,
  FxRate,
  Instrument,
  Lot,
  Payout,
  Platform,
  Position,
  PriceQuote,
  Snapshot,
} from '../types';

/** Schema version written by the current build. */
export const CURRENT_SCHEMA_VERSION = 5;

/**
 * One portfolio-wide ARS/USD reference rate.
 *
 * Platform FX rates remain optional overrides. When a platform has no rate on
 * or before the valuation date, this global rate is used instead.
 */
export interface GlobalFxRate {
  /** ISO date (YYYY-MM-DD) when the rate was observed or entered. */
  date: string;
  /** ARS per 1 USD. Positive decimal string. */
  arsPerUsd: string;
  source: FxRate['source'];
}

export interface CarteraSettings {
  locale: 'es-AR';
  displayCurrency: 'USD' | 'ARS';
  stalePriceDays: number;
  theme: 'light' | 'dark' | 'system';
}

/** Fields shared by every document version. */
export interface CarteraDocumentBase {
  /** ISO datetime with timezone. */
  createdAt: string;
  /** ISO datetime with timezone. */
  updatedAt: string;
  baseCurrency: 'USD';
  platforms: Platform[];
  instruments: Instrument[];
  positions: Position[];
  lots: Lot[];
  fxRates: FxRate[];
  externalFlows: ExternalFlow[];
  snapshots: Snapshot[];
  settings: CarteraSettings;
}

/**
 * v5 adds payouts, the date the cash balance was last typed (`cashAsOf`) and
 * the cash amount each lot or payout moved (D27).
 */
export interface CarteraDocument extends CarteraDocumentBase {
  schemaVersion: 5;
  payouts: Payout[];
  /** Date the cash balance was last typed by hand. ISO date (YYYY-MM-DD). */
  cashAsOf: string;
  /** Valuation date for `cashUsd` and `prices`. ISO date (YYYY-MM-DD). */
  valuationAsOf: string;
  /** Cash balance in USD. Non-negative decimal string. */
  cashUsd: string;
  /** One current valuation quote per instrument. */
  prices: PriceQuote[];
  /** Portfolio-wide ARS/USD fallback. `null` until the user sets one. */
  globalFx: GlobalFxRate | null;
}
