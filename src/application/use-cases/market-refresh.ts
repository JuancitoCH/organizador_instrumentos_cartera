/**
 * Pure market-refresh model for a `.cartera` document.
 *
 * Live quotes arrive already normalized by the market adapter. This module
 * filters them to open positions, replaces the stored quotes, advances the
 * valuation date, and records the matching snapshot. Instruments without a
 * fresh quote keep their previous price and are reported as missing, so the
 * dashboard can surface them as stale instead of silently dropping them.
 *
 * This module never touches the DOM, storage, or the network, and it never
 * mutates the document it receives.
 */

import Decimal from 'decimal.js';
import { isIsoDate } from '../../domain/dates';
import { buildSnapshot, type SnapshotPositionInput } from '../../domain/snapshot';
import type { Instrument, PriceQuote, Snapshot } from '../../domain/types';
import { data912PanelFor } from '../../domain/instrument-panel';
import { validateCarteraDocument } from '../../domain/document/schema';
import type { CarteraDocument } from '../../domain/document/types';
import { effectiveFxByPlatform } from '../queries/fx';

export interface MarketRefreshOptions {
  /** ISO date (YYYY-MM-DD) of the refresh. */
  date: string;
  /** ISO datetime used for `updatedAt`. Defaults to now. */
  now?: string;
}

export interface MarketRefreshResult {
  document: CarteraDocument;
  snapshot: Snapshot;
  updatedInstrumentIds: string[];
  missingInstrumentIds: string[];
}

export type MarketRefreshErrorCode =
  | 'INVALID_DATE'
  | 'DATE_BEFORE_VALUATION'
  | 'NO_QUOTES';

export class MarketRefreshError extends Error {
  readonly code: MarketRefreshErrorCode;

  constructor(code: MarketRefreshErrorCode, message: string) {
    super(message);
    this.name = 'MarketRefreshError';
    this.code = code;
  }
}

/** Instruments with at least one open position (net signed quantity > 0). */
export function openInstruments(document: CarteraDocument): Instrument[] {
  const quantityByPosition = new Map<string, Decimal>();

  for (const lot of document.lots) {
    const quantity = new Decimal(lot.quantity);
    const current = quantityByPosition.get(lot.positionId) ?? new Decimal(0);
    quantityByPosition.set(
      lot.positionId,
      lot.side === 'buy' ? current.plus(quantity) : current.minus(quantity),
    );
  }

  const openInstrumentIds = new Set<string>();
  for (const position of document.positions) {
    const quantity = quantityByPosition.get(position.id);
    if (quantity !== undefined && quantity.gt(0)) {
      openInstrumentIds.add(position.instrumentId);
    }
  }

  return document.instruments.filter((instrument) => openInstrumentIds.has(instrument.id));
}

/**
 * Open instruments Data912 can quote. Legacy manual instruments whose type
 * maps to a panel are included so the first refresh can link them.
 */
export function refreshableInstruments(document: CarteraDocument): Instrument[] {
  return openInstruments(document).filter(
    (instrument) => isFciLinked(instrument) || data912PanelFor(instrument) !== null,
  );
}

/** Open instruments priced from Data912 (everything refreshable except linked FCI). */
export function data912Instruments(document: CarteraDocument): Instrument[] {
  return refreshableInstruments(document).filter((instrument) => !isFciLinked(instrument));
}

/** Open FCI instruments linked to an ArgentinaDatos fund. */
export function fciInstruments(document: CarteraDocument): Instrument[] {
  return refreshableInstruments(document).filter(isFciLinked);
}

function isFciLinked(instrument: Instrument): boolean {
  return instrument.dataSource === 'argentinadatos' && instrument.fciFund !== undefined;
}

/**
 * Applies live quotes and records one snapshot for the refresh date.
 *
 * Quotes for closed or unknown instruments are ignored. A missing quote never
 * removes the stored price: the old quote stays in the document and the
 * returned `missingInstrumentIds` lets the caller explain that it was reused.
 */
export function applyMarketRefresh(
  source: CarteraDocument,
  quotes: readonly PriceQuote[],
  options: MarketRefreshOptions,
): MarketRefreshResult {
  const date = options.date.trim();
  if (!isIsoDate(date)) {
    throw new MarketRefreshError('INVALID_DATE', 'La fecha de actualización no es válida.');
  }
  if (date < source.valuationAsOf) {
    throw new MarketRefreshError(
      'DATE_BEFORE_VALUATION',
      'La valuación actual es posterior a la fecha de actualización.',
    );
  }

  const open = refreshableInstruments(source);
  const openById = new Map(open.map((instrument) => [instrument.id, instrument] as const));
  const quotesById = new Map<string, PriceQuote>();

  for (const quote of quotes) {
    const instrument = openById.get(quote.instrumentId);
    if (instrument === undefined || quote.currency !== instrument.currency) continue;
    if (!isIsoDate(quote.date) || !new Decimal(quote.price).gt(0)) continue;
    quotesById.set(quote.instrumentId, quote);
  }

  if (quotesById.size === 0) {
    throw new MarketRefreshError('NO_QUOTES', 'El mercado no devolvió cotizaciones para la cartera.');
  }

  const snapshotDate = date > source.valuationAsOf ? date : source.valuationAsOf;
  const now = options.now ?? new Date().toISOString();
  const updatedIds = new Set(quotesById.keys());
  const prices = [
    ...source.prices.filter((quote) => !updatedIds.has(quote.instrumentId)),
    ...quotesById.values(),
  ];

  const instruments = source.instruments.map((instrument) =>
    updatedIds.has(instrument.id) ? linkInstrument(instrument) : instrument,
  );
  const instrumentsById = new Map(
    instruments.map((instrument) => [instrument.id, instrument] as const),
  );
  const platformsById = new Map(
    source.platforms.map((platform) => [platform.id, platform] as const),
  );
  const lotsByPosition = new Map<string, CarteraDocument['lots']>();
  for (const lot of source.lots) {
    const lots = lotsByPosition.get(lot.positionId);
    if (lots === undefined) lotsByPosition.set(lot.positionId, [lot]);
    else lots.push(lot);
  }

  const positions: SnapshotPositionInput[] = source.positions.map((position) => {
    const instrument = instrumentsById.get(position.instrumentId);
    const platform = platformsById.get(position.platformId);
    if (instrument === undefined || platform === undefined) {
      throw new Error(`Invariant violated: unknown position reference "${position.id}".`);
    }

    return {
      instrument,
      platform,
      lots: lotsByPosition.get(position.id) ?? [],
    };
  });

  const snapshot = buildSnapshot({
    date: snapshotDate,
    positions,
    prices: latestPriceMap(prices, snapshotDate),
    fxByPlatform: effectiveFxByPlatform(
      source.fxRates,
      source.globalFx,
      snapshotDate,
      source.platforms.map((platform) => platform.id),
    ),
    cashUsd: source.cashUsd,
    previousSnapshots: source.snapshots.filter((entry) => entry.date < snapshotDate),
  });

  const document = validateCarteraDocument({
    ...source,
    updatedAt: now,
    valuationAsOf: snapshotDate,
    instruments,
    prices,
    snapshots: [
      ...source.snapshots.filter((entry) => entry.date < snapshotDate),
      snapshot,
    ],
  });

  return {
    document,
    snapshot,
    updatedInstrumentIds: [...quotesById.keys()],
    missingInstrumentIds: open
      .filter((instrument) => !quotesById.has(instrument.id))
      .map((instrument) => instrument.id),
  };
}

function linkInstrument(instrument: Instrument): Instrument {
  if (instrument.dataSource !== 'manual') return instrument;
  const data912Panel = data912PanelFor(instrument);
  if (data912Panel === null) return instrument;
  return { ...instrument, dataSource: 'data912', data912Panel };
}

function latestPriceMap(
  quotes: readonly PriceQuote[],
  asOf: string,
): Map<string, PriceQuote> {
  const result = new Map<string, PriceQuote>();

  for (const quote of quotes) {
    if (quote.date > asOf) continue;

    const current = result.get(quote.instrumentId);
    // `>=` keeps the later array entry when two quotes share a date.
    if (current === undefined || quote.date >= current.date) {
      result.set(quote.instrumentId, quote);
    }
  }

  return result;
}
