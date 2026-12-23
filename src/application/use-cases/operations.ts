/**
 * Pure operation builder for a `.cartera` document.
 *
 * `applyOperation` turns one validated operation form submission into a new
 * v2 document: platform, instrument, position, lot, manual mark price, and the
 * ARS FX rate when the instrument trades in pesos. It never touches the DOM,
 * storage, or the network, and it never mutates the document it receives.
 *
 * Only buys are supported in this slice; the input type is written as a
 * discriminant so sells can be added without changing callers.
 */

import Decimal from 'decimal.js';
import { isIsoDate } from '../../domain/dates';
import { lotAmountsUsd } from '../../domain/cpp';
import { rebuildSnapshots, type LotFigures, type ReplacedLot } from '../../domain/snapshot';
import { data912PanelFor } from '../../domain/instrument-panel';
import type {
  Currency,
  FxRate,
  Instrument,
  InstrumentType,
  Lot,
  Platform,
  Position,
  PriceQuote,
  QuoteBasis,
  Side,
  Snapshot,
  UnitKind,
} from '../../domain/types';
import { validateCarteraDocument } from '../../domain/document/schema';
import type { CarteraDocument } from '../../domain/document/types';
import { effectiveFxFor, globalFxOn, type EffectiveFxSource } from '../queries/fx';
import { requirePositionInputs } from '../queries/positions';
import { applyCashDelta, reverseCashDelta, toCashDelta } from './cash';

export type OperationField =
  | 'platform'
  | 'instrument'
  | 'side'
  | 'date'
  | 'quantity'
  | 'price'
  | 'fees'
  | 'fxRate'
  | 'markPrice'
  | 'notes'
  | 'lot'
  | 'cash';

export type PlatformSelection =
  | { kind: 'existing'; id: string }
  | { kind: 'new'; name: string };

export type InstrumentSelection =
  | { kind: 'existing'; id: string }
  | {
      kind: 'new';
      ticker: string;
      name: string;
      type: InstrumentType;
      currency: Currency;
      quoteBasis: QuoteBasis;
      /** Set when the ticker came from the Data912 catalog. */
      data912Panel?: Instrument['data912Panel'];
      data912Ticker?: string;
      /** Exact ArgentinaDatos fund class; makes the instrument an auto-priced FCI. */
      fciFund?: string;
    };

export interface OperationInput {
  kind: Side;
  platform: PlatformSelection;
  instrument: InstrumentSelection;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  quantity: string;
  price: string;
  /** Trade fees, in the instrument currency. Optional. */
  fees?: string;
  /** ARS per 1 USD at the trade date. Required for ARS instruments. */
  fxRate?: string;
  /** Manual mark price. Falls back to the trade price when omitted. */
  markPrice?: string;
  notes?: string;
  /** Debit or credit the cash balance. Omitted means no. */
  movesCash?: boolean;
}

export interface OperationOptions {
  /** ISO date treated as "today". Defaults to the local calendar date. */
  today?: string;
  /** ISO datetime used for `updatedAt` and quote timestamps. Defaults to now. */
  now?: string;
  /** Rebuild snapshots on or after this date. Defaults to the trade date. */
  rebuildFrom?: string;
  /** Set when editing: the figures of the lot that the new operation replaces. */
  replacedLot?: ReplacedLot;
}

export interface OperationResult {
  document: CarteraDocument;
  platform: Platform;
  instrument: Instrument;
  position: Position;
  lot: Lot;
  price: PriceQuote;
  fxRate: FxRate | null;
}

export interface OperationCatalogPlatform {
  id: string;
  name: string;
  label: string;
  /** Effective rate at `valuationAsOf` (platform override or global winner). */
  latestFxRate: string | null;
  latestFxDate: string | null;
  /** Where `latestFxRate` came from, or null when there is no rate. */
  latestFxSource: EffectiveFxSource | null;
}

export interface OperationCatalogInstrument {
  id: string;
  ticker: string;
  name: string;
  label: string;
  type: InstrumentType;
  currency: Currency;
  quoteBasis: QuoteBasis;
  unitKind: UnitKind;
  unitLabel: string;
  latestPrice: string | null;
  latestPriceDate: string | null;
}

export interface OperationCatalog {
  platforms: OperationCatalogPlatform[];
  instruments: OperationCatalogInstrument[];
  /** Portfolio-wide ARS/USD fallback. */
  globalFxRate: string | null;
  globalFxDate: string | null;
  cashUsd: string;
  /** Date the balance was last typed by hand. */
  cashAsOf: string;
}

export interface OperationLedgerRow {
  id: string;
  date: string;
  side: Side;
  ticker: string;
  name: string;
  platform: string;
  platformId: string;
  instrumentId: string;
  quantity: string;
  price: string;
  currency: Currency;
  fxRate: string | null;
  fees: string | null;
  notes: string | null;
}

export interface OperationDraft {
  side: Side;
  platformId: string;
  instrumentId: string;
  date: string;
  quantity: string;
  price: string;
  fees: string | null;
  fxRate: string | null;
  notes: string | null;
  /** True when the lot stores the cash it moved. */
  movesCash: boolean;
  /** The stored amount, for previewing the balance after an edit. */
  cashDeltaUsd: string | null;
}

export interface DeleteOperationResult {
  document: CarteraDocument;
  lot: Lot;
  positionRemoved: boolean;
}

/** Validation failure tied to the form field that must be corrected. */
export class OperationInputError extends Error {
  readonly field: OperationField;

  constructor(field: OperationField, message: string) {
    super(message);
    this.name = 'OperationInputError';
    this.field = field;
  }
}

const NEGATIVE_AFTER_CHANGE =
  'Con este cambio el efectivo quedaría en negativo. Actualizá primero el efectivo en la valuación.';
const NEGATIVE_AFTER_DELETE =
  'Al eliminar esta operación el efectivo quedaría en negativo. Actualizá primero el efectivo en la valuación.';
const cashFormat = new Intl.NumberFormat('es-AR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const INSTRUMENT_TYPES = [
  'cedear',
  'stock_ar',
  'stock_us',
  'bond',
  'note',
  'etf',
  'fci',
  'cash',
  'other',
] as const satisfies readonly InstrumentType[];

const CURRENCIES = ['ARS', 'USD'] as const satisfies readonly Currency[];

const QUOTE_BASES = [
  'per_unit',
  'per_100_vn',
  'percent_of_par',
  'per_cuotaparte',
] as const satisfies readonly QuoteBasis[];

/**
 * es-AR-friendly decimal parser used by the operation form.
 *
 * Accepts the local convention (`1.234,56`, `28.560`) and plain decimals with
 * a dot (`1234.56`). Returns `null` for blank or malformed input.
 * The UI imports this function so the preview and the builder agree.
 */
export function parseDecimalInput(raw: string): Decimal | null {
  const trimmed = raw.trim();
  // "28.560" is twenty-eight thousand here, never 28.56: dots in groups of
  // three are thousands. A lone dot that cannot be a group is a decimal point.
  const grouped = /^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(trimmed);
  if (!grouped && !/^-?\d+(?:[.,]\d+)?$/.test(trimmed)) return null;

  const value = new Decimal((grouped ? trimmed.replace(/\./g, '') : trimmed).replace(',', '.'));
  return value.isFinite() ? value : null;
}

/**
 * Applies one buy or sell to a v3 document and returns the new document plus
 * the entities it created or reused.
 *
 * The source document is never mutated. Every failure throws
 * `OperationInputError` with a Spanish message and the offending field.
 * Sells are validated against the position's chronological quantity, so an
 * oversell never reaches the engine.
 */
export function applyOperation(
  source: CarteraDocument,
  input: OperationInput,
  options: OperationOptions = {},
): OperationResult {
  return buildOperation(source, input, options);
}

/** The lot an edit is replacing; `source` passed along no longer holds it. */
interface Replacing {
  original: CarteraDocument;
  lot: Lot;
  /** Keep the platform rates as they are instead of writing the typed FX. */
  keepRates: boolean;
}

function buildOperation(
  source: CarteraDocument,
  input: OperationInput,
  options: OperationOptions,
  replacing?: Replacing,
): OperationResult {
  const today = options.today ?? localToday();
  if (!isIsoDate(today)) {
    throw new OperationInputError('date', 'La fecha de hoy no es válida.');
  }

  const tradeDate = input.date.trim();
  if (!isIsoDate(tradeDate)) {
    throw new OperationInputError('date', 'Ingresá una fecha válida.');
  }
  if (tradeDate > today) {
    throw new OperationInputError('date', 'La fecha no puede ser futura.');
  }

  const platforms = [...source.platforms];
  const platformIds = new Set(platforms.map((item) => item.id));
  const platform = resolvePlatform(input.platform, platforms, platformIds);

  const instruments = [...source.instruments];
  const instrumentIds = new Set(instruments.map((item) => item.id));
  const instrument = resolveInstrument(input.instrument, instruments, instrumentIds);

  const quantity = parsePositive(input.quantity, 'quantity', 'La cantidad debe ser mayor a cero.');
  const price = parsePositive(input.price, 'price', 'El precio debe ser mayor a cero.');

  const fees = parseFees(input.fees);
  const markPrice = parseMarkPrice(input.markPrice, price);
  const explicitFxRate = instrument.currency === 'ARS' ? parseFxRate(input.fxRate) : null;
  const effectiveFx =
    instrument.currency === 'ARS'
      ? effectiveFxFor(source.fxRates, source.globalFx, tradeDate, platform.id)
      : null;
  if (instrument.currency === 'ARS' && explicitFxRate === null && effectiveFx === null) {
    throw new OperationInputError('fxRate', missingFxMessage(source, platform.id, tradeDate));
  }
  const fxRate =
    explicitFxRate ??
    (effectiveFx === null ? null : new Decimal(effectiveFx.rate.arsPerUsd));

  let positions = [...source.positions];
  const positionIds = new Set(positions.map((item) => item.id));
  let position = positions.find(
    (item) => item.instrumentId === instrument.id && item.platformId === platform.id,
  );
  // An edit keeps the position of the lot it took out until it knows where the
  // new one goes, so that an emptied position is not one to sell from.
  const emptied =
    replacing !== undefined && !source.lots.some((item) => item.positionId === position?.id);
  if (position === undefined || (emptied && input.kind === 'sell')) {
    if (input.kind === 'sell') {
      throw new OperationInputError(
        'instrument',
        'No hay una tenencia de ese instrumento en la plataforma.',
      );
    }
    position = {
      id: uniqueId('pos', `${instrument.id}-${platform.id}`, positionIds),
      instrumentId: instrument.id,
      platformId: platform.id,
    };
    positions.push(position);
  }

  const lots = [...source.lots];
  const available = availableQuantity(lots, position.id, tradeDate);
  if (input.kind === 'sell' && available.lt(quantity)) {
    throw new OperationInputError(
      'quantity',
      'La venta supera la tenencia disponible a esa fecha.',
    );
  }

  const lotIds = new Set(lots.map((item) => item.id));
  const lotSequence =
    lots.filter((item) => item.positionId === position.id).length + 1;
  const notes = input.notes?.trim() ?? '';

  const lot: Lot = {
    id: replacing?.lot.id ?? uniqueId('lot', `${position.id}-${lotSequence}`, lotIds),
    positionId: position.id,
    side: input.kind,
    date: tradeDate,
    quantity: quantity.toFixed(),
    price: price.toFixed(),
    currency: instrument.currency,
    ...(fxRate === null ? {} : { fxRate: fxRate.toFixed() }),
    ...(fees === null ? {} : { fees: fees.toFixed() }),
    ...(notes === '' ? {} : { notes }),
  };
  if (input.movesCash === true) {
    const { grossUsd, feeUsd } = lotAmountsUsd(lot, instrument.quoteBasis);
    lot.cashDeltaUsd = toCashDelta(
      lot.side === 'buy' ? grossUsd.plus(feeUsd).negated() : grossUsd.minus(feeUsd),
    );
  }
  if (replacing === undefined) {
    lots.push(lot);
  } else {
    keepWrittenFigures(replacing.lot, lot);
    // Same place: the order of the lots decides the order of a day's trades.
    const place = replacing.original.lots.indexOf(replacing.lot);
    lots.splice(place, 0, lot);
    positions = removeOrphanPositions(positions, lots);
    // Moved to a day with trades entered later, it may have to come after them.
    if (oversold(lots, positions)) lots.push(...lots.splice(place, 1));
  }

  const markDate = maxDate(source.valuationAsOf, today);
  const valuationAsOf = maxDate(source.valuationAsOf, markDate, tradeDate);
  const now = options.now ?? new Date().toISOString();
  const hasExplicitMark = (input.markPrice?.trim() ?? '') !== '';

  const generatedQuote: PriceQuote = {
    instrumentId: instrument.id,
    // A blank mark falls back to the trade price, so it is dated at the trade.
    // An explicit mark means "as of now" and keeps the valuation mark date.
    date: hasExplicitMark ? markDate : tradeDate,
    price: markPrice.toFixed(),
    currency: instrument.currency,
    source: 'manual',
    timestamp: now,
  };
  const currentQuote = source.prices.find((item) => item.instrumentId === instrument.id);
  const updateQuote = hasExplicitMark || currentQuote === undefined;
  const quote = currentQuote !== undefined && !hasExplicitMark ? currentQuote : generatedQuote;
  const prices = updateQuote
    ? [...source.prices.filter((item) => item.instrumentId !== instrument.id), quote]
    : [...source.prices];

  let fxRates = [...source.fxRates];
  let newFxRate: FxRate | null = null;
  if (instrument.currency === 'ARS' && explicitFxRate !== null && replacing?.keepRates !== true) {
    newFxRate = {
      date: tradeDate,
      platformId: platform.id,
      arsPerUsd: explicitFxRate.toFixed(),
      source: 'manual',
    };
    fxRates = [
      ...fxRates.filter(
        (item) => !(item.platformId === platform.id && item.date === tradeDate),
      ),
      newFxRate,
    ];
  }

  assertNoOversell(lots, positions);

  // On an edit `source.cashUsd` already has the old amount reversed, so it can
  // be negative here; only the final balance matters.
  const balance = applyCashDelta(source.cashUsd, lot.cashDeltaUsd);
  if (balance.lt(0)) {
    throw new OperationInputError(
      'cash',
      lot.side === 'buy' && lot.cashDeltaUsd !== undefined
        ? notEnoughCash(source.cashUsd)
        : NEGATIVE_AFTER_CHANGE,
    );
  }
  const cashUsd = lot.cashDeltaUsd === undefined ? source.cashUsd : balance.toFixed();

  // An edit that moves no figure (nothing touched, or only the notes) leaves
  // prices, rates, cash and history exactly as they were.
  if (replacing !== undefined && !hasExplicitMark && sameFigures(replacing.lot, lot)) {
    const { original } = replacing;
    const document = validateCarteraDocument({ ...original, updatedAt: now, lots });
    const current = original.prices.find((item) => item.instrumentId === instrument.id);
    return {
      document,
      platform,
      instrument,
      position,
      lot,
      price: current ?? generatedQuote,
      fxRate: null,
    };
  }

  const document = validateCarteraDocument({
    ...source,
    updatedAt: now,
    valuationAsOf,
    cashUsd,
    platforms,
    instruments,
    positions,
    lots,
    prices,
    fxRates,
    snapshots: rebuiltSnapshots(
      {
        ...source,
        valuationAsOf,
        cashUsd,
        platforms,
        instruments,
        positions,
        lots,
        prices,
        fxRates,
      },
      options.rebuildFrom ?? tradeDate,
      options.replacedLot === undefined
        ? undefined
        : { ...options.replacedLot, corrected: lotFigures(position, lot) },
    ),
    externalFlows: [...source.externalFlows],
    settings: { ...source.settings },
  });

  return { document, platform, instrument, position, lot, price: quote, fxRate: newFxRate };
}

/**
 * Serializable platform/instrument metadata for the operation form.
 *
 * The latest price wins by date; duplicate dates keep the later array entry.
 * Platform FX is the effective date-aware winner between the platform override
 * and the global rate at `valuationAsOf`.
 */
export function buildOperationCatalog(
  document: CarteraDocument,
  asOf = document.valuationAsOf,
): OperationCatalog {
  const latestPrice = new Map<string, PriceQuote>();
  for (const quote of document.prices) {
    latestPrice.set(quote.instrumentId, quote);
  }
  const globalFx = globalFxOn(document.globalFx, asOf);

  return {
    platforms: document.platforms.map((platform) => {
      const fx = effectiveFxFor(
        document.fxRates,
        document.globalFx,
        asOf,
        platform.id,
      );
      return {
        id: platform.id,
        name: platform.name,
        label: platform.name,
        latestFxRate: fx?.rate.arsPerUsd ?? null,
        latestFxDate: fx?.rate.date ?? null,
        latestFxSource: fx?.source ?? null,
      };
    }),
    instruments: document.instruments.map((instrument) => {
      const quote = latestPrice.get(instrument.id);
      return {
        id: instrument.id,
        ticker: instrument.ticker,
        name: instrument.name,
        label: `${instrument.ticker} · ${instrument.name}`,
        type: instrument.type,
        currency: instrument.currency,
        quoteBasis: instrument.quoteBasis,
        unitKind: instrument.unitKind,
        unitLabel: instrument.unitLabel,
        latestPrice: quote?.price ?? null,
        latestPriceDate: quote?.date ?? null,
      };
    }),
    globalFxRate: globalFx?.arsPerUsd ?? null,
    globalFxDate: globalFx?.date ?? null,
    cashUsd: document.cashUsd,
    cashAsOf: document.cashAsOf,
  };
}

/**
 * Replaces one existing lot in place, keeping its id.
 *
 * The edited operation can change side, platform, instrument, date, quantity,
 * price, fees, FX, and notes. The current quote is preserved unless a mark
 * price is explicitly provided.
 */
export function updateOperation(
  source: CarteraDocument,
  lotId: string,
  input: OperationInput,
  options: OperationOptions = {},
): OperationResult {
  const lot = requireLot(source, lotId);
  const lots = source.lots.filter((item) => item.id !== lot.id);
  const remaining = removeOrphanPositions(source.positions, lots);
  const figures = lotFigures(requirePosition(source, lot), lot);
  const replaced = { ...figures, wroteRate: hasManualRate(source.fxRates, figures) };
  const sameInstrument =
    input.instrument.kind === 'existing' && input.instrument.id === replaced.instrumentId;
  const keepRates = keepsRates(source, replaced, input);
  const result = buildOperation(
    {
      ...source,
      lots,
      // The lot's own position stays where it is, in case the edit keeps it.
      positions: source.positions.filter(
        (position) => position.id === lot.positionId || remaining.includes(position),
      ),
      cashUsd:
        lot.cashDeltaUsd === undefined
          ? source.cashUsd
          : reverseCashDelta(source.cashUsd, lot.cashDeltaUsd).toFixed(),
      // The edited operation brings its own price for the same instrument.
      prices: pricesWithoutLot(source, replaced, sameInstrument ? [] : lots),
      fxRates: keepRates ? source.fxRates : fxRatesWithoutLot(source, replaced, lots, input),
    },
    input,
    {
      ...options,
      // `source.snapshots` is untouched here, so the recorded prices survive
      // and the rebuild happens once, with the final lots.
      rebuildFrom: options.rebuildFrom ?? minDate(lot.date, input.date.trim()),
      replacedLot: replaced,
    },
    { original: source, lot, keepRates },
  );
  assertPayoutsCovered(source, result.document);

  return result;
}

/**
 * The edit form prefills the FX stored in the lot. Sending it back is not a new
 * platform rate, unless the trade moved and had written one, which moves along,
 * or it moved to a platform that has no rate to value it with.
 */
function keepsRates(source: CarteraDocument, replaced: LotFigures, input: OperationInput): boolean {
  const { fxRate } = replaced;
  const typed = parseDecimalInput(input.fxRate ?? '');
  if (fxRate === undefined || typed === null || !typed.equals(fxRate)) return false;

  const changesPlatform =
    input.platform.kind !== 'existing' || input.platform.id !== replaced.platformId;
  if (changesPlatform) {
    const covered = effectiveFxFor(
      source.fxRates,
      source.globalFx,
      maxDate(source.valuationAsOf, input.date.trim()),
      // A new platform has no id yet and can only rely on the global rate.
      input.platform.kind === 'existing' ? input.platform.id : '',
    );
    if (covered === null) return false;
  }

  const moved = changesPlatform || input.date.trim() !== replaced.date;
  return !(moved && wroteRate(source.fxRates, replaced));
}

/** True when the lot's platform has a typed rate on its day, whatever the value. */
function hasManualRate(rates: readonly FxRate[], lot: LotFigures): boolean {
  return rates.some(
    (rate) =>
      rate.platformId === lot.platformId && rate.date === lot.date && rate.source === 'manual',
  );
}

/** True when the lot's FX is stored as a rate of its platform and day. */
function wroteRate(rates: readonly FxRate[], lot: LotFigures): boolean {
  const { fxRate } = lot;
  return (
    fxRate !== undefined &&
    rates.some(
      (rate) =>
        rate.platformId === lot.platformId &&
        rate.date === lot.date &&
        rate.source === 'manual' &&
        new Decimal(rate.arsPerUsd).equals(fxRate),
    )
  );
}

const LOT_DECIMALS = ['quantity', 'price', 'fees', 'fxRate', 'cashDeltaUsd'] as const;

/** Keeps the stored spelling of every value the edit did not change. */
function keepWrittenFigures(previous: Lot, next: Lot): void {
  for (const key of LOT_DECIMALS) {
    const before = previous[key];
    const after = next[key];
    if (before !== undefined && after !== undefined && new Decimal(before).equals(after)) {
      next[key] = before;
    }
  }
  if (previous.notes !== undefined && previous.notes.trim() === (next.notes ?? '')) {
    next.notes = previous.notes;
  }
}

function sameFigures(previous: Lot, next: Lot): boolean {
  return (
    previous.positionId === next.positionId &&
    previous.side === next.side &&
    previous.date === next.date &&
    LOT_DECIMALS.every((key) => previous[key] === next[key])
  );
}

/** Deletes one lot, removes its empty position, and rebuilds snapshots. */
export function deleteOperation(
  source: CarteraDocument,
  lotId: string,
  options: OperationOptions = {},
): DeleteOperationResult {
  const lot = requireLot(source, lotId);
  const lots = source.lots.filter((item) => item.id !== lot.id);
  const positions = removeOrphanPositions(source.positions, lots);
  assertNoOversell(lots, positions);
  assertPayoutsCovered(source, { positions, lots });
  let cashUsd = source.cashUsd;
  if (lot.cashDeltaUsd !== undefined) {
    const balance = reverseCashDelta(cashUsd, lot.cashDeltaUsd);
    if (balance.lt(0)) throw new OperationInputError('cash', NEGATIVE_AFTER_DELETE);
    cashUsd = balance.toFixed();
  }
  const figures = lotFigures(requirePosition(source, lot), lot);
  const replaced = { ...figures, wroteRate: hasManualRate(source.fxRates, figures) };

  const prices = pricesWithoutLot(source, replaced, lots);
  const fxRates = fxRatesWithoutLot(source, replaced, lots);

  const now = options.now ?? new Date().toISOString();
  const document = validateCarteraDocument({
    ...source,
    updatedAt: now,
    cashUsd,
    lots,
    positions,
    fxRates,
    prices,
    snapshots: rebuiltSnapshots(
      { ...source, cashUsd, positions, lots, prices, fxRates },
      lot.date,
      replaced,
    ),
  });

  return {
    document,
    lot,
    positionRemoved: positions.length !== source.positions.length,
  };
}

function requirePosition(source: CarteraDocument, lot: Lot): Position {
  const position = source.positions.find((item) => item.id === lot.positionId);
  if (position === undefined) {
    throw new Error(`Invariant violated: unknown position "${lot.positionId}".`);
  }
  return position;
}

function lotFigures(position: Position, lot: Lot): LotFigures {
  return {
    instrumentId: position.instrumentId,
    platformId: position.platformId,
    date: lot.date,
    price: lot.price,
    ...(lot.fxRate === undefined ? {} : { fxRate: lot.fxRate }),
  };
}

/**
 * Current quotes without the one a replaced trade left behind (same date and
 * price, manual). The latest remaining trade of the instrument takes its place.
 */
function pricesWithoutLot(
  source: CarteraDocument,
  replaced: LotFigures,
  remainingLots: readonly Lot[],
): PriceQuote[] {
  const isFromLot = (quote: PriceQuote): boolean =>
    quote.instrumentId === replaced.instrumentId &&
    quote.source === 'manual' &&
    quote.date === replaced.date &&
    new Decimal(quote.price).equals(replaced.price);
  const positionIds = new Set(
    source.positions
      .filter((position) => position.instrumentId === replaced.instrumentId)
      .map((position) => position.id),
  );
  const latest = remainingLots
    .filter((lot) => positionIds.has(lot.positionId))
    .reduce<Lot | undefined>(
      (best, lot) => (best === undefined || lot.date >= best.date ? lot : best),
      undefined,
    );

  return source.prices.flatMap((quote) => {
    if (!isFromLot(quote)) return [quote];
    return latest === undefined ? [] : [{ ...quote, date: latest.date, price: latest.price }];
  });
}

/**
 * Platform rates without the one a replaced trade left behind. It stays while
 * another trade uses it, or when nothing would take its place for the pesos
 * still held on the platform.
 */
function fxRatesWithoutLot(
  source: CarteraDocument,
  replaced: LotFigures,
  remainingLots: readonly Lot[],
  input?: OperationInput,
): FxRate[] {
  const { fxRate } = replaced;
  if (fxRate === undefined) return [...source.fxRates];

  const samePlatform =
    input?.platform.kind === 'existing' && input.platform.id === replaced.platformId;
  const instrumentId = input?.instrument.kind === 'existing' ? input.instrument.id : undefined;
  const currency =
    input?.instrument.kind === 'new'
      ? input.instrument.currency
      : source.instruments.find((item) => item.id === instrumentId)?.currency;
  const staysInPesos = samePlatform && currency === 'ARS';
  const bringsRate = staysInPesos && (input?.fxRate?.trim() ?? '') !== '';

  const positionIds = new Set(
    source.positions
      .filter((position) => position.platformId === replaced.platformId)
      .map((position) => position.id),
  );
  const pesoLots = remainingLots.filter(
    (lot) => lot.currency === 'ARS' && positionIds.has(lot.positionId),
  );
  const usedElsewhere = pesoLots.some(
    (lot) =>
      lot.date === replaced.date &&
      lot.fxRate !== undefined &&
      new Decimal(lot.fxRate).equals(fxRate),
  );
  const replaceable = bringsRate || (!staysInPesos && pesoLots.length === 0);
  if (usedElsewhere || !replaceable) return [...source.fxRates];

  return source.fxRates.filter(
    (rate) =>
      !(
        rate.platformId === replaced.platformId &&
        rate.date === replaced.date &&
        rate.source === 'manual' &&
        new Decimal(rate.arsPerUsd).equals(fxRate)
      ),
  );
}

/** Date of the first purchase of an instrument on a platform, or null. */
export function firstBuyDate(
  document: Pick<CarteraDocument, 'positions' | 'lots'>,
  instrumentId: string,
  platformId: string,
): string | null {
  const position = document.positions.find(
    (item) => item.instrumentId === instrumentId && item.platformId === platformId,
  );
  return document.lots.reduce<string | null>(
    (first, lot) =>
      lot.positionId === position?.id && lot.side === 'buy' && (first === null || lot.date < first)
        ? lot.date
        : first,
    null,
  );
}

/** Rejects a change that leaves a payout without the purchase it depends on. */
function assertPayoutsCovered(
  source: CarteraDocument,
  next: Pick<CarteraDocument, 'positions' | 'lots'>,
): void {
  for (const payout of source.payouts) {
    const first = firstBuyDate(next, payout.instrumentId, payout.platformId);
    if (first !== null && first <= payout.date) continue;

    const ticker = source.instruments.find((item) => item.id === payout.instrumentId)?.ticker;
    throw new OperationInputError(
      'lot',
      `Hay cobros de ${ticker ?? '?'} que dependen de esta operación. Eliminalos primero.`,
    );
  }
}

/** Why no rate applies to a peso amount on `date`. */
export function missingFxMessage(
  source: Pick<CarteraDocument, 'globalFx' | 'fxRates'>,
  platformId: string,
  date: string,
  subject = 'de la operación',
): string {
  const hasLaterFx =
    (source.globalFx !== null && source.globalFx.date > date) ||
    source.fxRates.some((rate) => rate.platformId === platformId && rate.date > date);
  return hasLaterFx
    ? `El FX disponible es posterior a la fecha ${subject}. Ingresá el FX de ese día o corregí la fecha.`
    : 'Ingresá el FX o configurá el ARS/USD global en Valuación.';
}

function notEnoughCash(available: string): string {
  // Rounded down so the message never overstates what is there. An edit can
  // leave the reversed balance below zero, which still means nothing available.
  const shown = Decimal.max(available, 0).toDecimalPlaces(2, Decimal.ROUND_DOWN);
  return `El efectivo disponible (USD ${cashFormat.format(Number(shown.toFixed(2)))}) no alcanza. Actualizalo o destildá la opción de efectivo.`;
}

/** Values the recorded snapshots again with the ledger in `document`. */
export function rebuiltSnapshots(
  document: CarteraDocument,
  fromDate: string,
  replacedLot?: ReplacedLot,
): Snapshot[] {
  return rebuildSnapshots({
    snapshots: document.snapshots,
    fromDate,
    positions: requirePositionInputs(document),
    current: { date: document.valuationAsOf, cashUsd: document.cashUsd },
    currentPrices: document.prices,
    followsGlobalFx: (platformId) =>
      effectiveFxFor(document.fxRates, document.globalFx, document.valuationAsOf, platformId)
        ?.source === 'global',
    fallbackFx: (date, platformId) =>
      effectiveFxFor(document.fxRates, document.globalFx, date, platformId)?.rate,
    ...(replacedLot === undefined ? {} : { replacedLot }),
  });
}

/** Serializable rows for the operations ledger, newest first. */
export function buildOperationLedger(document: CarteraDocument): OperationLedgerRow[] {
  const positions = new Map(document.positions.map((item) => [item.id, item] as const));
  const instruments = new Map(document.instruments.map((item) => [item.id, item] as const));
  const platforms = new Map(document.platforms.map((item) => [item.id, item] as const));

  return document.lots
    .map((lot, index) => ({ lot, index }))
    .filter(({ lot }) => {
      const position = positions.get(lot.positionId);
      return (
        position !== undefined &&
        instruments.has(position.instrumentId) &&
        platforms.has(position.platformId)
      );
    })
    .sort((a, b) => {
      if (a.lot.date !== b.lot.date) return a.lot.date < b.lot.date ? 1 : -1;
      return b.index - a.index;
    })
    .map(({ lot }) => {
      const position = positions.get(lot.positionId);
      const instrument = position === undefined ? undefined : instruments.get(position.instrumentId);
      const platform = position === undefined ? undefined : platforms.get(position.platformId);

      return {
        id: lot.id,
        date: lot.date,
        side: lot.side,
        ticker: instrument?.ticker ?? '?',
        name: instrument?.name ?? '',
        platform: platform?.name ?? '?',
        platformId: position?.platformId ?? '',
        instrumentId: position?.instrumentId ?? '',
        quantity: lot.quantity,
        price: lot.price,
        currency: lot.currency,
        fxRate: lot.fxRate ?? null,
        fees: lot.fees ?? null,
        notes: lot.notes ?? null,
      };
    });
}

/** Form values for editing one lot, or null when the lot no longer exists. */
export function buildOperationDraft(
  document: CarteraDocument,
  lotId: string,
): OperationDraft | null {
  const lot = document.lots.find((item) => item.id === lotId);
  if (lot === undefined) return null;
  const position = document.positions.find((item) => item.id === lot.positionId);
  if (position === undefined) return null;

  return {
    side: lot.side,
    platformId: position.platformId,
    instrumentId: position.instrumentId,
    date: lot.date,
    quantity: lot.quantity,
    price: lot.price,
    fees: lot.fees ?? null,
    fxRate: lot.fxRate ?? null,
    notes: lot.notes ?? null,
    movesCash: lot.cashDeltaUsd !== undefined,
    cashDeltaUsd: lot.cashDeltaUsd ?? null,
  };
}

function requireLot(source: CarteraDocument, lotId: string): Lot {
  const lot = source.lots.find((item) => item.id === lotId);
  if (lot === undefined) {
    throw new OperationInputError('lot', 'No se encontró la operación seleccionada.');
  }
  return lot;
}

function removeOrphanPositions(
  positions: readonly Position[],
  lots: readonly Lot[],
): Position[] {
  const used = new Set(lots.map((lot) => lot.positionId));
  return positions.filter((position) => used.has(position.id));
}

function minDate(left: string, right: string): string {
  return left < right ? left : right;
}

function resolvePlatform(
  selection: PlatformSelection,
  platforms: Platform[],
  usedIds: Set<string>,
): Platform {
  if (selection.kind === 'existing') {
    const found = platforms.find((platform) => platform.id === selection.id);
    if (found === undefined) {
      throw new OperationInputError('platform', 'No se encontró la plataforma seleccionada.');
    }
    return found;
  }

  const name = selection.name.trim();
  if (name === '') {
    throw new OperationInputError('platform', 'Ingresá un nombre de plataforma.');
  }

  const normalized = name.toLowerCase();
  if (platforms.some((platform) => platform.name.trim().toLowerCase() === normalized)) {
    throw new OperationInputError('platform', 'Ya existe una plataforma con ese nombre.');
  }

  const platform: Platform = { id: uniqueId('plat', slug(name), usedIds), name };
  platforms.push(platform);
  return platform;
}

function resolveInstrument(
  selection: InstrumentSelection,
  instruments: Instrument[],
  usedIds: Set<string>,
): Instrument {
  if (selection.kind === 'existing') {
    const found = instruments.find((instrument) => instrument.id === selection.id);
    if (found === undefined) {
      throw new OperationInputError('instrument', 'No se encontró el instrumento seleccionado.');
    }
    return found;
  }

  const fciFund = selection.fciFund?.trim();
  if (fciFund !== undefined) {
    if (fciFund === '') {
      throw new OperationInputError('instrument', 'Elegí un fondo de la lista.');
    }
    if (selection.type !== 'fci' || selection.quoteBasis !== 'per_cuotaparte') {
      throw new OperationInputError('instrument', 'Un fondo se valúa por cuotaparte.');
    }
  }

  const ticker = selection.ticker.trim();
  const name = selection.name.trim();
  if (ticker === '') {
    throw new OperationInputError('instrument', 'Ingresá el ticker.');
  }
  if (name === '') {
    throw new OperationInputError('instrument', 'Ingresá un nombre de instrumento.');
  }
  assertInstrumentType(selection.type);
  assertCurrency(selection.currency);
  assertQuoteBasis(selection.quoteBasis);

  const normalized = ticker.toLowerCase();
  if (instruments.some((instrument) => instrument.ticker.toLowerCase() === normalized)) {
    throw new OperationInputError('instrument', 'Ya existe un instrumento con ese ticker.');
  }

  const { unitKind, unitLabel } = deriveUnit(selection.type, selection.quoteBasis);
  const data912Panel = fciFund !== undefined ? undefined :
    selection.data912Panel ??
    data912PanelFor({
      type: selection.type,
      ...(selection.data912Panel === undefined ? {} : { data912Panel: selection.data912Panel }),
    }) ??
    undefined;
  const data912Ticker = selection.data912Ticker?.trim().toUpperCase();
  const instrument: Instrument = {
    id: uniqueId('inst', slug(ticker), usedIds),
    ticker,
    name,
    type: selection.type,
    currency: selection.currency,
    unitKind,
    unitLabel,
    quoteBasis: selection.quoteBasis,
    dataSource:
      fciFund !== undefined ? 'argentinadatos' : data912Panel === undefined ? 'manual' : 'data912',
    ...(fciFund === undefined ? {} : { fciFund }),
    ...(data912Panel === undefined ? {} : { data912Panel }),
    ...(data912Panel === undefined || data912Ticker === '' || data912Ticker === undefined
      ? {}
      : { data912Ticker }),
  };
  instruments.push(instrument);
  return instrument;
}

/** Unit metadata derived from the instrument type, with quote-basis fallback. */
export function deriveUnit(
  type: InstrumentType,
  quoteBasis: QuoteBasis,
): { unitKind: UnitKind; unitLabel: string } {
  switch (type) {
    case 'cedear':
      return { unitKind: 'unit', unitLabel: 'CEDEARs' };
    case 'stock_ar':
    case 'stock_us':
      return { unitKind: 'unit', unitLabel: 'acciones' };
    case 'etf':
    case 'cash':
      return { unitKind: 'unit', unitLabel: 'unidades' };
    case 'bond':
    case 'note':
      return { unitKind: 'vn', unitLabel: 'VN' };
    case 'fci':
      return { unitKind: 'cuotaparte', unitLabel: 'cuotapartes' };
    case 'other':
      return deriveUnitFromBasis(quoteBasis);
    default: {
      const unreachable: never = type;
      throw new OperationInputError(
        'instrument',
        `Tipo de instrumento no soportado: ${String(unreachable)}.`,
      );
    }
  }
}

function deriveUnitFromBasis(quoteBasis: QuoteBasis): {
  unitKind: UnitKind;
  unitLabel: string;
} {
  switch (quoteBasis) {
    case 'per_100_vn':
    case 'percent_of_par':
      return { unitKind: 'vn', unitLabel: 'VN' };
    case 'per_cuotaparte':
      return { unitKind: 'cuotaparte', unitLabel: 'cuotapartes' };
    case 'per_unit':
      return { unitKind: 'unit', unitLabel: 'unidades' };
    default: {
      const unreachable: never = quoteBasis;
      throw new OperationInputError(
        'instrument',
        `Base de cotización no soportada: ${String(unreachable)}.`,
      );
    }
  }
}

function assertInstrumentType(value: InstrumentType): void {
  if (!(INSTRUMENT_TYPES as readonly string[]).includes(value)) {
    throw new OperationInputError('instrument', 'Elegí un tipo de instrumento válido.');
  }
}

function assertCurrency(value: Currency): void {
  if (!(CURRENCIES as readonly string[]).includes(value)) {
    throw new OperationInputError('instrument', 'Elegí una moneda válida.');
  }
}

function assertQuoteBasis(value: QuoteBasis): void {
  if (!(QUOTE_BASES as readonly string[]).includes(value)) {
    throw new OperationInputError('instrument', 'Elegí una base de cotización válida.');
  }
}

function availableQuantity(
  lots: readonly Lot[],
  positionId: string,
  throughDate: string,
): Decimal {
  let total = new Decimal(0);

  for (const lot of lots) {
    if (lot.positionId !== positionId || lot.date > throughDate) {
      continue;
    }
    total =
      lot.side === 'buy'
        ? total.plus(lot.quantity)
        : total.minus(lot.quantity);
  }

  return total;
}

/** Rejects any chronological oversell, including oversells created by edits. */
function assertNoOversell(lots: readonly Lot[], positions: readonly Position[]): void {
  if (oversold(lots, positions)) {
    throw new OperationInputError(
      'quantity',
      'La operación deja una venta sin tenencia suficiente.',
    );
  }
}

/** True when some sale, in date and entry order, exceeds what was held. */
function oversold(lots: readonly Lot[], positions: readonly Position[]): boolean {
  for (const position of positions) {
    const positionLots = lots
      .filter((lot) => lot.positionId === position.id)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let available = new Decimal(0);

    for (const lot of positionLots) {
      available =
        lot.side === 'buy'
          ? available.plus(lot.quantity)
          : available.minus(lot.quantity);
      if (available.lt(0)) return true;
    }
  }
  return false;
}

function parsePositive(
  raw: string,
  field: OperationField,
  message: string,
): Decimal {
  const parsed = parseDecimalInput(raw);
  if (parsed === null || parsed.lte(0)) {
    throw new OperationInputError(field, message);
  }
  return parsed;
}

function parseFees(raw: string | undefined): Decimal | null {
  const value = raw?.trim() ?? '';
  if (value === '') {
    return null;
  }

  const parsed = parseDecimalInput(value);
  if (parsed === null) {
    throw new OperationInputError('fees', 'Las comisiones deben ser un número válido.');
  }
  if (parsed.lt(0)) {
    throw new OperationInputError('fees', 'Las comisiones no pueden ser negativas.');
  }
  return parsed;
}

function parseMarkPrice(raw: string | undefined, fallback: Decimal): Decimal {
  const value = raw?.trim() ?? '';
  if (value === '') {
    return fallback;
  }

  const parsed = parseDecimalInput(value);
  if (parsed === null || parsed.lte(0)) {
    throw new OperationInputError('markPrice', 'El precio de referencia debe ser mayor a cero.');
  }
  return parsed;
}

function parseFxRate(raw: string | undefined): Decimal | null {
  const value = raw?.trim() ?? '';
  if (value === '') {
    return null;
  }

  const parsed = parseDecimalInput(value);
  if (parsed === null || parsed.lte(0)) {
    throw new OperationInputError('fxRate', 'El FX debe ser mayor a cero.');
  }
  return parsed;
}

export function uniqueId(prefix: string, base: string, usedIds: Set<string>): string {
  const stem = `${prefix}-${base}`;
  let candidate = stem;
  let suffix = 2;

  while (usedIds.has(candidate)) {
    candidate = `${stem}-${suffix}`;
    suffix += 1;
  }

  usedIds.add(candidate);
  return candidate;
}

function slug(value: string): string {
  const normalized = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const cleaned = normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned === '' ? 'item' : cleaned;
}

function maxDate(...dates: string[]): string {
  return dates.reduce((latest, date) => (date > latest ? date : latest));
}

export function localToday(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}
