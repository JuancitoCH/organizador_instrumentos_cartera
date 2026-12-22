/**
 * Pure valuation editor model for a `.cartera` document.
 *
 * `buildValuationDraft` collects the manual prices and FX rates the user must
 * review for the current holdings. `applyValuation` turns that form submission
 * into a new v2 document with updated manual quotes and one snapshot for the
 * valuation date.
 *
 * This module never touches the DOM, storage, or the network, and it never
 * mutates the document it receives.
 */

import Decimal from 'decimal.js';
import { isIsoDate } from '../../domain/dates';
import { buildSnapshot, type SnapshotPositionInput } from '../../domain/snapshot';
import type {
  Currency,
  FxRate,
  Instrument,
  Platform,
  PriceQuote,
  Snapshot,
} from '../../domain/types';
import { validateCarteraDocument } from '../../domain/document/schema';
import type { CarteraDocument } from '../../domain/document/types';
import { effectiveFxByPlatform, effectiveFxFor, globalFxOn } from '../queries/fx';
import { parseDecimalInput } from './operations';

/** Form field that must be corrected after a validation failure. */
export type ValuationField =
  | 'date'
  | 'cash'
  | 'globalFx'
  | 'externalFlow'
  | `price:${string}`
  | `fx:${string}`;

export interface ValuationInput {
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /** Cash balance in USD. Blank keeps the current value. */
  cashUsd?: string;
  /** Manual native price per instrument id. */
  prices: Record<string, string>;
  /** Manual ARS per 1 USD per platform id. Blank falls back to `globalFx`. */
  fxRates: Record<string, string>;
  /** Portfolio-wide ARS per 1 USD. Blank keeps the current global rate. */
  globalFx?: string;
  /** Source of a newly entered global FX rate. Defaults to manual. */
  globalFxSource?: FxRate['source'];
  /** Net external contribution in USD for the valuation date; blank leaves flows unchanged. */
  externalFlowUsd?: string;
  /** Optional note for the net external flow. */
  externalFlowNote?: string;
}

export interface ValuationOptions {
  /** ISO date treated as "today". Defaults to the local calendar date. */
  today?: string;
  /** ISO datetime used for `updatedAt` and quote timestamps. Defaults to now. */
  now?: string;
}

export interface ValuationDraftInstrument {
  id: string;
  ticker: string;
  name: string;
  platformNames: string[];
  currency: Currency;
  unitLabel: string;
  /** Latest stored quote, or null when the instrument has none. */
  currentPrice: string | null;
}

export interface ValuationDraftPlatform {
  id: string;
  name: string;
  /** True when the platform holds at least one ARS position. */
  requiresFx: boolean;
  /**
   * Platform override when it wins the date-aware comparison, or null when the
   * global rate wins or no rate exists. A null keeps the global fallback path
   * reachable in the form.
   */
  currentFxRate: string | null;
}

export interface ValuationDraft {
  date: string;
  cashUsd: string;
  instruments: ValuationDraftInstrument[];
  platforms: ValuationDraftPlatform[];
  /** Current portfolio-wide fallback, or null when it was never set. */
  globalFx: { rate: string; date: string; source: FxRate['source'] } | null;
}

export interface ValuationResult {
  document: CarteraDocument;
  snapshot: Snapshot;
}

/** Validation failure tied to the form field that must be corrected. */
export class ValuationInputError extends Error {
  readonly field: ValuationField;

  constructor(field: ValuationField, message: string) {
    super(message);
    this.name = 'ValuationInputError';
    this.field = field;
  }
}

/**
 * Builds the manual valuation form model from a validated v2 document.
 *
 * Instruments appear once when at least one of their positions has lots.
 * Platforms appear once per referenced position, and `requiresFx` is true only
 * when the platform holds at least one ARS position with lots. Latest values
 * win by date; later array entries win on date ties.
 */
export function buildValuationDraft(document: CarteraDocument): ValuationDraft {
  const instrumentsById = new Map(document.instruments.map((item) => [item.id, item] as const));
  const lotsByPosition = new Map<string, number>();

  for (const lot of document.lots) {
    lotsByPosition.set(lot.positionId, (lotsByPosition.get(lot.positionId) ?? 0) + 1);
  }

  const platformIdsByInstrument = new Map<string, Set<string>>();
  const platformsWithPositions = new Set<string>();
  const platformsWithArsHoldings = new Set<string>();

  for (const position of document.positions) {
    platformsWithPositions.add(position.platformId);

    const hasLots = (lotsByPosition.get(position.id) ?? 0) > 0;
    if (!hasLots) {
      continue;
    }

    const instrument = instrumentsById.get(position.instrumentId);
    if (instrument === undefined) {
      continue;
    }

    const platformIds = platformIdsByInstrument.get(instrument.id);
    if (platformIds === undefined) {
      platformIdsByInstrument.set(instrument.id, new Set([position.platformId]));
    } else {
      platformIds.add(position.platformId);
    }

    if (instrument.currency === 'ARS') {
      platformsWithArsHoldings.add(position.platformId);
    }
  }

  const instruments = document.instruments
    .filter((instrument) => platformIdsByInstrument.has(instrument.id))
    .map((instrument) => {
      const platformIds = platformIdsByInstrument.get(instrument.id) ?? new Set<string>();

      return {
        id: instrument.id,
        ticker: instrument.ticker,
        name: instrument.name,
        platformNames: document.platforms
          .filter((platform) => platformIds.has(platform.id))
          .map((platform) => platform.name),
        currency: instrument.currency,
        unitLabel: instrument.unitLabel,
        currentPrice: latestPrice(document.prices, instrument.id),
      };
    });

  const platforms = document.platforms
    .filter((platform) => platformsWithPositions.has(platform.id))
    .map((platform) => {
      const winner = effectiveFxFor(
        document.fxRates,
        document.globalFx,
        document.valuationAsOf,
        platform.id,
      );
      return {
        id: platform.id,
        name: platform.name,
        requiresFx: platformsWithArsHoldings.has(platform.id),
        // Only prefill an explicit platform override when it actually wins.
        // Prefilling a losing override would shadow a newer global rate.
        currentFxRate:
          winner?.source === 'platform' ? winner.rate.arsPerUsd : null,
      };
    });

  return {
    date: document.valuationAsOf,
    cashUsd: document.cashUsd,
    instruments,
    platforms,
    globalFx:
      document.globalFx === null
        ? null
        : {
            rate: document.globalFx.arsPerUsd,
            date: document.globalFx.date,
            source: document.globalFx.source,
          },
  };
}

/**
 * Applies one manual valuation and records its snapshot.
 *
 * The source document is never mutated. Every user input failure throws
 * `ValuationInputError` with a Spanish message and the offending field; engine
 * failures (for example an inconsistent portfolio state) propagate unchanged.
 */
export function applyValuation(
  source: CarteraDocument,
  input: ValuationInput,
  options: ValuationOptions = {},
): ValuationResult {
  const today = options.today ?? localToday();
  if (!isIsoDate(today)) {
    throw new ValuationInputError('date', 'La fecha de hoy no es válida.');
  }

  const valuationDate = input.date.trim();
  if (!isIsoDate(valuationDate)) {
    throw new ValuationInputError('date', 'Ingresá una fecha válida.');
  }
  if (valuationDate > today) {
    throw new ValuationInputError('date', 'La fecha no puede ser futura.');
  }
  if (valuationDate < source.valuationAsOf) {
    throw new ValuationInputError(
      'date',
      'La fecha no puede ser anterior a la última valuación.',
    );
  }

  const draft = buildValuationDraft(source);

  let cashUsd = source.cashUsd;
  const cashInput = input.cashUsd?.trim() ?? '';
  if (cashInput !== '') {
    const parsedCash = parseDecimalInput(cashInput);
    if (parsedCash === null || parsedCash.lt(0)) {
      throw new ValuationInputError('cash', 'El efectivo debe ser cero o mayor.');
    }
    cashUsd = parsedCash.toFixed();
  }

  const pricesByInstrument = new Map<string, Decimal>();
  for (const instrument of draft.instruments) {
    const price = parseDecimalInput(input.prices[instrument.id] ?? '');
    if (price === null || price.lte(0)) {
      throw new ValuationInputError(
        `price:${instrument.id}`,
        `El precio de ${instrument.ticker} debe ser mayor a cero.`,
      );
    }
    pricesByInstrument.set(instrument.id, price);
  }

  let globalFx = source.globalFx;
  const globalFxInput = input.globalFx?.trim() ?? '';
  if (globalFxInput !== '') {
    const parsedGlobalFx = parseDecimalInput(globalFxInput);
    if (parsedGlobalFx === null || parsedGlobalFx.lte(0)) {
      throw new ValuationInputError('globalFx', 'El ARS/USD global debe ser mayor a cero.');
    }
    const fxSource = input.globalFxSource ?? 'manual';
    if (fxSource !== 'manual' && fxSource !== 'mep' && fxSource !== 'ccl') {
      throw new ValuationInputError('globalFx', 'La fuente del ARS/USD no es válida.');
    }
    globalFx = {
      date: valuationDate,
      arsPerUsd: parsedGlobalFx.toFixed(),
      source: fxSource,
    };
  }

  let externalFlows = [...source.externalFlows];
  const externalFlowInput = input.externalFlowUsd?.trim() ?? '';
  if (externalFlowInput !== '') {
    const parsedFlow = parseDecimalInput(externalFlowInput);
    if (parsedFlow === null) {
      throw new ValuationInputError(
        'externalFlow',
        'El aporte o retiro debe ser un importe válido en USD.',
      );
    }

    externalFlows = externalFlows.filter((flow) => flow.date !== valuationDate);
    if (!parsedFlow.isZero()) {
      const id = uniqueFlowId(valuationDate, externalFlows.map((flow) => flow.id));
      const note = input.externalFlowNote?.trim() ?? '';
      externalFlows.push({
        id,
        date: valuationDate,
        amountUsd: parsedFlow.toFixed(),
        ...(note === '' ? {} : { note }),
      });
    }
  }

  const fxByPlatform = new Map<string, Decimal>();
  const clearedPlatformIds = new Set<string>();
  for (const platform of draft.platforms) {
    if (!platform.requiresFx) {
      continue;
    }

    const raw = input.fxRates[platform.id]?.trim() ?? '';
    if (raw === '') {
      clearedPlatformIds.add(platform.id);
      if (globalFxOn(globalFx, valuationDate) === null) {
        throw new ValuationInputError(
          `fx:${platform.id}`,
          `Ingresá el ARS/USD global o el tipo de cambio de ${platform.name}.`,
        );
      }
      continue;
    }

    const fxRate = parseDecimalInput(raw);
    if (fxRate === null || fxRate.lte(0)) {
      throw new ValuationInputError(
        `fx:${platform.id}`,
        `El tipo de cambio de ${platform.name} debe ser mayor a cero.`,
      );
    }
    fxByPlatform.set(platform.id, fxRate);
  }

  const snapshotDate = maxDate(source.valuationAsOf, valuationDate);
  const now = options.now ?? new Date().toISOString();
  const instrumentsById = new Map(source.instruments.map((item) => [item.id, item] as const));
  const platformsById = new Map(source.platforms.map((item) => [item.id, item] as const));

  const priceUpdates: PriceQuote[] = draft.instruments.map((entry) => {
    const instrument = requireInstrument(instrumentsById, entry.id);
    return {
      instrumentId: entry.id,
      date: valuationDate,
      price: requireDecimal(pricesByInstrument, entry.id).toFixed(),
      currency: instrument.currency,
      source: 'manual',
      timestamp: now,
    };
  });
  const updatedInstrumentIds = new Set(priceUpdates.map((quote) => quote.instrumentId));
  const prices = [
    ...source.prices.filter((quote) => !updatedInstrumentIds.has(quote.instrumentId)),
    ...priceUpdates,
  ];

  const fxUpdates: FxRate[] = [];
  for (const platform of draft.platforms) {
    if (!platform.requiresFx || clearedPlatformIds.has(platform.id)) {
      continue;
    }

    fxUpdates.push({
      date: valuationDate,
      platformId: platform.id,
      arsPerUsd: requireDecimal(fxByPlatform, platform.id).toFixed(),
      source: 'manual',
    });
  }
  const updatedFxKeys = new Set(
    fxUpdates.map((rate) => `${rate.platformId}\u0000${rate.date}`),
  );
  const fxRates = [
    ...source.fxRates.filter(
      (rate) =>
        !clearedPlatformIds.has(rate.platformId) &&
        !updatedFxKeys.has(`${rate.platformId}\u0000${rate.date}`),
    ),
    ...fxUpdates,
  ];

  const positions: SnapshotPositionInput[] = source.positions.map((position) => ({
    instrument: requireInstrument(instrumentsById, position.instrumentId),
    platform: requirePlatform(platformsById, position.platformId),
    lots: source.lots.filter((lot) => lot.positionId === position.id),
  }));

  const snapshot = buildSnapshot({
    date: snapshotDate,
    positions,
    prices: latestPriceMap(prices, snapshotDate),
    fxByPlatform: effectiveFxByPlatform(
      fxRates,
      globalFx,
      snapshotDate,
      source.platforms.map((platform) => platform.id),
    ),
    cashUsd,
    previousSnapshots: source.snapshots.filter((entry) => entry.date < snapshotDate),
  });

  const document = validateCarteraDocument({
    ...source,
    updatedAt: now,
    valuationAsOf: snapshotDate,
    cashUsd,
    prices,
    fxRates,
    globalFx,
    externalFlows,
    snapshots: [
      ...source.snapshots.filter((entry) => entry.date < snapshotDate),
      snapshot,
    ],
  });

  return { document, snapshot };
}

function uniqueFlowId(date: string, existingIds: string[]): string {
  const usedIds = new Set(existingIds);
  const base = `valuation-flow-${date}`;
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function latestPrice(quotes: readonly PriceQuote[], instrumentId: string): string | null {
  let latest: PriceQuote | undefined;

  for (const quote of quotes) {
    if (quote.instrumentId !== instrumentId) {
      continue;
    }
    if (latest === undefined || quote.date >= latest.date) {
      latest = quote;
    }
  }

  return latest?.price ?? null;
}

function latestPriceMap(quotes: readonly PriceQuote[], asOf: string): Map<string, PriceQuote> {
  const result = new Map<string, PriceQuote>();

  for (const quote of quotes) {
    if (quote.date > asOf) {
      continue;
    }

    const current = result.get(quote.instrumentId);
    // `>=` keeps the later array entry when two quotes share a date.
    if (current === undefined || quote.date >= current.date) {
      result.set(quote.instrumentId, quote);
    }
  }

  return result;
}

function requireInstrument(instruments: Map<string, Instrument>, id: string): Instrument {
  const instrument = instruments.get(id);

  if (instrument === undefined) {
    throw new Error(`Invariant violated: unknown instrument "${id}".`);
  }

  return instrument;
}

function requirePlatform(platforms: Map<string, Platform>, id: string): Platform {
  const platform = platforms.get(id);

  if (platform === undefined) {
    throw new Error(`Invariant violated: unknown platform "${id}".`);
  }

  return platform;
}

function requireDecimal(values: Map<string, Decimal>, id: string): Decimal {
  const value = values.get(id);

  if (value === undefined) {
    throw new Error(`Invariant violated: missing parsed value for "${id}".`);
  }

  return value;
}

function maxDate(...dates: string[]): string {
  return dates.reduce((latest, date) => (date > latest ? date : latest));
}

function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}
