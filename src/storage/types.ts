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
  Platform,
  Position,
  PriceQuote,
  Snapshot,
} from '../engine/types';

/** Schema version written by the current build. */
export const CURRENT_SCHEMA_VERSION = 4;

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
interface CarteraDocumentBase {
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

/** v1 document shape. Kept only for migration typing. */
export interface CarteraDocumentV1 extends CarteraDocumentBase {
  schemaVersion: 1;
}

/** v2 document shape. Kept only for migration typing. */
export interface CarteraDocumentV2 extends CarteraDocumentBase {
  schemaVersion: 2;
  /** Valuation date for `cashUsd` and `prices`. ISO date (YYYY-MM-DD). */
  valuationAsOf: string;
  /** Cash balance in USD. Non-negative decimal string. */
  cashUsd: string;
  /** One current valuation quote per instrument. */
  prices: PriceQuote[];
}

/** v3 document shape. Same fields as v4; kept only for migration typing. */
export interface CarteraDocumentV3 extends Omit<CarteraDocument, 'schemaVersion'> {
  schemaVersion: 3;
}

/**
 * v4 adds ArgentinaDatos as an FCI price source (`Instrument.fciFund`). The
 * shape is otherwise identical to v3; the version bump keeps older builds from
 * opening a file whose FCI links they would not understand.
 */
export interface CarteraDocument extends CarteraDocumentBase {
  schemaVersion: 4;
  /** Valuation date for `cashUsd` and `prices`. ISO date (YYYY-MM-DD). */
  valuationAsOf: string;
  /** Cash balance in USD. Non-negative decimal string. */
  cashUsd: string;
  /** One current valuation quote per instrument. */
  prices: PriceQuote[];
  /** Portfolio-wide ARS/USD fallback. `null` until the user sets one. */
  globalFx: GlobalFxRate | null;
}
