import { assertIsoDate, compareLotDates, filterLotsUpTo } from './dates';
import { D, isZero } from './decimal';
import { EngineError } from './errors';
import { computePortfolio, type PortfolioPositionResult } from './portfolio';
import { computePerformance, computeTWR, tradesFromPositions } from './twr';
import type {
  FxRate,
  Instrument,
  Lot,
  Payout,
  Platform,
  PriceQuote,
  Snapshot,
  SnapshotPosition,
} from './types';

export interface SnapshotPositionInput {
  instrument: Instrument;
  platform: Platform;
  lots: Lot[];
  payouts?: Payout[];
}

export interface SnapshotInput {
  /** Valuation date (ISO YYYY-MM-DD). */
  date: string;
  positions: SnapshotPositionInput[];
  prices: Map<string, PriceQuote>;
  fxByPlatform: Map<string, FxRate>;
  cashUsd: string;
  /** Snapshots already recorded before `date`. */
  previousSnapshots: Snapshot[];
}

/**
 * Builds one immutable valuation snapshot.
 *
 * Lots and payouts dated after `date` are filtered out instead of rejected: they belong to
 * later snapshots. Inputs are never mutated. The portfolio is valued through
 * `computePortfolio`, then TWR is chained over the previous snapshots plus the
 * new one.
 *
 * Each position records the price and FX sources used for it. A quote dated
 * before the snapshot date is flagged as stale; quotes dated on the snapshot
 * date are fresh. Closed or empty positions use no quote, so they carry no
 * stale flag or source.
 */
export function buildSnapshot(input: SnapshotInput): Snapshot {
  assertIsoDate(input.date, 'date');

  for (const previous of input.previousSnapshots) {
    assertIsoDate(previous.date, 'previousSnapshots.date');
    if (previous.date > input.date) {
      throw new EngineError(
        'INVALID_SNAPSHOT_ORDER',
        'previousSnapshots must not be dated after the new snapshot.',
        {
          field: 'previousSnapshots.date',
          value: previous.date,
          date: input.date,
        },
      );
    }
  }

  const snapshot = valueSnapshot(input);
  const { twr } = computeTWR(
    [...input.previousSnapshots, snapshot],
    tradesFromPositions(input.positions),
  );

  return { ...snapshot, twr };
}

/** Values the portfolio on one date. `twr` is left as a '0' placeholder. */
function valueSnapshot(
  input: Pick<SnapshotInput, 'date' | 'positions' | 'prices' | 'fxByPlatform' | 'cashUsd'>,
): Snapshot {
  const positions = input.positions.map((position) => positionUpTo(position, input.date));

  const portfolio = computePortfolio({
    positions,
    prices: input.prices,
    fxByPlatform: input.fxByPlatform,
    cashUsd: input.cashUsd,
    asOf: input.date,
  });

  const sources = new Map<string, SnapshotPositionInput>();
  for (const position of input.positions) {
    sources.set(positionKey(position.instrument.id, position.platform.id), position);
  }

  return {
    date: input.date,
    totalValueUsd: portfolio.totalValueUsd,
    totalCostUsd: portfolio.totalCostUsd,
    realizedPnlUsd: portfolio.realizedPnlUsd,
    unrealizedPnlUsd: portfolio.unrealizedPnlUsd,
    twr: '0',
    fxByPlatform: toFxRecord(input.fxByPlatform),
    positions: portfolio.positions.map((position) =>
      toSnapshotPosition(position, requireSource(sources, position), input),
    ),
  };
}

export interface RebuildSnapshotsInput {
  snapshots: readonly Snapshot[];
  /** Snapshots dated on or after this ISO date are valued again. */
  fromDate: string;
  /** The ledger after the change. */
  positions: readonly SnapshotPositionInput[];
  /** The current valuation date: its snapshot follows the cash balance. */
  current?: { date: string; cashUsd: string };
  /** Current quotes after the change. */
  currentPrices?: readonly PriceQuote[];
  /** Rate in force on a date after the change. */
  fallbackFx?: (date: string, platformId: string) => FxRate | undefined;
  /** True when the platform is valued today with the global rate. */
  followsGlobalFx?: (platformId: string) => boolean;
  /** The lot being edited or deleted: days valued with its figures are corrected. */
  replacedLot?: ReplacedLot;
}

export interface LotFigures {
  instrumentId: string;
  platformId: string;
  date: string;
  price: string;
  fxRate?: string;
}

export interface ReplacedLot extends LotFigures {
  /**
   * False when its platform had no manual rate on its day: the lot never stored
   * one. A different value there means another trade replaced the lot's.
   */
  wroteRate?: boolean;
  /** Present when editing: the figures that take over. */
  corrected?: LotFigures;
}

/**
 * Recomputes snapshots after a lot is added, edited, or deleted.
 *
 * Snapshot dates never disappear. A rebuilt snapshot keeps what was recorded
 * that day (cash, prices, FX rates, sources, and stale flags) and applies the
 * new lots and payouts to it. Only the `current` date takes the cash balance. An instrument with no recorded price is valued at its latest
 * lot price on or before that date, flagged stale. The TWR of every snapshot is
 * then chained again in a single pass. Inputs are not mutated.
 */
export function rebuildSnapshots(input: RebuildSnapshotsInput): Snapshot[] {
  assertIsoDate(input.fromDate, 'fromDate');

  const rebuilt = input.snapshots.map((snapshot) =>
    snapshot.date < input.fromDate ? snapshot : revalue(snapshot, input),
  );
  const points = computePerformance(rebuilt, tradesFromPositions(input.positions));
  const twrByDate = new Map(points.map((point) => [point.date, point.cumulative] as const));

  return rebuilt.map((snapshot) => ({ ...snapshot, twr: twrByDate.get(snapshot.date) ?? '0' }));
}

function revalue(recorded: Snapshot, input: RebuildSnapshotsInput): Snapshot {
  const { date } = recorded;
  // A position with no lot yet did not exist on that day.
  const positions = input.positions
    .map((position) => positionUpTo(position, date))
    .filter((position) => position.lots.length > 0);

  let recordedValueUsd = D('0');
  for (const position of recorded.positions) {
    recordedValueUsd = recordedValueUsd.plus(D(position.valueUsd));
  }
  // Rounding drops the residue left by 28-digit sums; a real negative balance
  // still fails in computePortfolio.
  const cash = D(recorded.totalValueUsd).minus(recordedValueUsd).toDecimalPlaces(10);

  const fxByPlatform = rebuildFx(recorded, positions, input);
  const snapshot = valueSnapshot({
    date,
    positions,
    prices: rebuildPrices(recorded, positions, input),
    fxByPlatform,
    cashUsd:
      input.current?.date === date ? input.current.cashUsd : cash.isZero() ? '0' : cash.toFixed(),
  });

  const recordedFx = { ...recorded.fxByPlatform };
  const { replacedLot } = input;
  if (
    replacedLot !== undefined &&
    fxCameFrom(recorded, replacedLot, input.fallbackFx?.(date, replacedLot.platformId))
  ) {
    // Kept only if a position still uses it (rebuildFx returned it).
    delete recordedFx[replacedLot.platformId];
  }
  return { ...snapshot, fxByPlatform: { ...recordedFx, ...snapshot.fxByPlatform } };
}

/** The position as it stood on `date`. */
function positionUpTo(position: SnapshotPositionInput, date: string) {
  return {
    ...position,
    lots: filterLotsUpTo(position.lots, date),
    payouts: filterLotsUpTo(position.payouts ?? [], date),
  };
}

/** True when an edit gives the same platform another rate or rate date. */
function changesFx({ corrected, ...lot }: ReplacedLot): boolean {
  return (
    corrected?.fxRate !== undefined &&
    lot.fxRate !== undefined &&
    corrected.platformId === lot.platformId &&
    (corrected.date !== lot.date || !D(corrected.fxRate).equals(D(lot.fxRate)))
  );
}

/**
 * True when the platform rate of that day is the one typed in the lot. A rate
 * still in force after the change belongs to something else, or did not change.
 * The lot's rate is dated at the trade, so it reads stale on later days: a
 * fresh one on a later day is that day's own (a global rate, say).
 */
function fxCameFrom(
  recorded: Snapshot,
  lot: ReplacedLot,
  inForce: FxRate | undefined,
): boolean {
  const rate = recorded.fxByPlatform[lot.platformId];
  const used = recorded.positions.find(
    (entry) => entry.platformId === lot.platformId && entry.fxSource !== undefined,
  );

  return (
    lot.wroteRate !== false &&
    (used?.fxStale === undefined || used.fxStale === recorded.date > lot.date) &&
    lot.fxRate !== undefined &&
    rate !== undefined &&
    lot.date <= recorded.date &&
    (used?.fxSource ?? 'manual') === 'manual' &&
    D(rate).equals(D(lot.fxRate)) &&
    (inForce === undefined || !D(inForce.arsPerUsd).equals(D(rate)))
  );
}

function rebuildPrices(
  recorded: Snapshot,
  positions: readonly SnapshotPositionInput[],
  {
    snapshots,
    currentPrices = [],
    replacedLot,
  }: Pick<RebuildSnapshotsInput, 'snapshots' | 'currentPrices' | 'replacedLot'>,
): Map<string, PriceQuote> {
  const prices = new Map<string, PriceQuote>();
  const byInstrument = new Map<string, { instrument: Instrument; lots: Lot[] }>();
  for (const { instrument, lots } of positions) {
    const entry = byInstrument.get(instrument.id);
    if (entry === undefined) byInstrument.set(instrument.id, { instrument, lots: [...lots] });
    else entry.lots.push(...lots);
  }

  for (const { instrument, lots } of byInstrument.values()) {
    // Closed positions store '0', which is not a price.
    const known = recorded.positions.find(
      (entry) => entry.instrumentId === instrument.id && !isZero(entry.quantity),
    );

    // A manual price equal to the replaced trade came from that trade. A trade
    // values its own day as fresh and later days as stale.
    // One still in force after the change belongs to something else.
    const cameFromReplacedLot =
      known !== undefined &&
      replacedLot?.instrumentId === instrument.id &&
      replacedLot.date <= recorded.date &&
      (known.priceStale === true || replacedLot.date === recorded.date) &&
      !pricedAfter(snapshots, replacedLot, recorded.date) &&
      (known.priceSource ?? 'manual') === 'manual' &&
      D(known.priceNative).equals(D(replacedLot.price)) &&
      !currentPrices.some(
        (quote) =>
          quote.instrumentId === instrument.id &&
          quote.date <= recorded.date &&
          D(quote.price).equals(D(known.priceNative)),
      );
    const corrected =
      replacedLot?.corrected?.instrumentId === instrument.id &&
      replacedLot.corrected.date <= recorded.date
        ? replacedLot.corrected.price
        : undefined;

    if (known !== undefined && (!cameFromReplacedLot || corrected !== undefined)) {
      prices.set(
        instrument.id,
        quoteFor(
          instrument,
          known.priceStale === true ? previousDay(recorded.date) : recorded.date,
          cameFromReplacedLot && corrected !== undefined ? corrected : known.priceNative,
          known.priceSource ?? 'manual',
        ),
      );
      continue;
    }

    // The latest lot of the instrument, on any platform.
    const latest = lots.sort(compareLotDates).at(-1);
    if (latest !== undefined) {
      const staleDate = previousDay(recorded.date);
      prices.set(instrument.id, quoteFor(instrument, staleDate, latest.price, 'manual'));
    }
  }

  return prices;
}

/** True when a fresh price recorded after the lot replaced it by `date`. */
function pricedAfter(snapshots: readonly Snapshot[], lot: ReplacedLot, date: string): boolean {
  return snapshots.some(
    (snapshot) =>
      snapshot.date > lot.date &&
      snapshot.date <= date &&
      snapshot.positions.some(
        (entry) =>
          entry.instrumentId === lot.instrumentId &&
          !isZero(entry.quantity) &&
          entry.priceStale !== true,
      ),
  );
}

function quoteFor(
  instrument: Instrument,
  date: string,
  price: string,
  source: PriceQuote['source'],
): PriceQuote {
  return {
    instrumentId: instrument.id,
    date,
    price,
    currency: instrument.currency,
    source,
    timestamp: `${date}T00:00:00.000Z`,
  };
}

function rebuildFx(
  recorded: Snapshot,
  positions: readonly SnapshotPositionInput[],
  {
    fallbackFx,
    followsGlobalFx,
    replacedLot,
  }: Pick<RebuildSnapshotsInput, 'fallbackFx' | 'followsGlobalFx' | 'replacedLot'>,
): Map<string, FxRate> {
  const result = new Map<string, FxRate>();

  for (const { instrument, platform } of positions) {
    if (instrument.currency !== 'ARS' || result.has(platform.id)) continue;

    const platformId = platform.id;
    const fallback = fallbackFx?.(recorded.date, platformId);
    // The rate in force after the change is also what the next refresh uses.
    const correctedFx =
      replacedLot?.platformId === platformId &&
      changesFx(replacedLot) &&
      fxCameFrom(recorded, replacedLot, fallback)
        ? fallback?.arsPerUsd
        : undefined;
    const rate = correctedFx ?? recorded.fxByPlatform[platformId];

    if (rate === undefined) {
      // A platform on the global rate borrows the rate recorded that day. One
      // with its own rate keeps it: today's value uses that rate too.
      const staleDate = previousDay(recorded.date);
      const fx =
        (fallback?.date === recorded.date ? fallback : undefined) ??
        (followsGlobalFx?.(platformId) === true
          ? otherPlatformFx(recorded, platformId, staleDate)
          : undefined) ??
        fallback ??
        lotFx(positions, platformId, staleDate);
      if (fx !== undefined) result.set(platformId, { ...fx, platformId });
      continue;
    }

    const known = recorded.positions.find(
      (entry) => entry.platformId === platformId && entry.fxSource !== undefined,
    );
    const same = fallback !== undefined && D(fallback.arsPerUsd).equals(D(rate));
    let fxDate = same ? fallback.date : recorded.date;
    // A lot that moved to another day took its rate along, so how old that rate
    // reads follows its new date. A later FX correction relies on it.
    const movedAlong =
      same &&
      replacedLot?.platformId === platformId &&
      replacedLot.corrected?.platformId === platformId &&
      replacedLot.corrected.date !== replacedLot.date &&
      fxCameFrom(recorded, replacedLot, undefined);
    if (known !== undefined && !movedAlong) {
      fxDate = known.fxStale === true ? previousDay(recorded.date) : recorded.date;
    }

    result.set(platformId, {
      date: fxDate,
      platformId,
      arsPerUsd: rate,
      source: known?.fxSource ?? (same ? fallback.source : 'manual'),
    });
  }

  return result;
}

/** A rate another platform recorded that day, preferring one that was in use. */
function otherPlatformFx(
  recorded: Snapshot,
  platformId: string,
  staleDate: string,
): FxRate | undefined {
  const used = recorded.positions.find((entry) => entry.fxSource !== undefined);
  const other = used?.platformId ?? Object.keys(recorded.fxByPlatform).sort()[0];
  const rate = other === undefined ? undefined : recorded.fxByPlatform[other];

  return rate === undefined
    ? undefined
    : { date: staleDate, platformId, arsPerUsd: rate, source: used?.fxSource ?? 'manual' };
}

/** Rate of the latest ARS lot on a platform, dated `staleDate` so it reads stale. */
function lotFx(
  positions: readonly SnapshotPositionInput[],
  platformId: string,
  staleDate: string,
): FxRate | undefined {
  const latest = positions
    .filter((position) => position.platform.id === platformId)
    .flatMap((position) => position.lots)
    .filter((lot) => lot.currency === 'ARS' && lot.fxRate !== undefined)
    .sort(compareLotDates)
    .at(-1);

  return latest?.fxRate === undefined
    ? undefined
    : { date: staleDate, platformId, arsPerUsd: latest.fxRate, source: 'manual' };
}

function previousDay(date: string): string {
  const day = new Date(`${date}T00:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

function toSnapshotPosition(
  position: PortfolioPositionResult,
  source: SnapshotPositionInput,
  input: Pick<SnapshotInput, 'date' | 'prices' | 'fxByPlatform'>,
): SnapshotPosition {
  const open = !isZero(position.quantity);
  const price = open ? input.prices.get(position.instrumentId) : undefined;
  const fx =
    open && source.instrument.currency === 'ARS'
      ? input.fxByPlatform.get(source.platform.id)
      : undefined;

  const snapshotPosition: SnapshotPosition = {
    instrumentId: position.instrumentId,
    platformId: position.platformId,
    quantity: position.quantity,
    priceNative: price?.price ?? '0',
    currency: source.instrument.currency,
    valueUsd: position.marketValueUsd,
    costUsd: position.costUsd,
    weightPct: position.weightPct,
    unrealizedPnlUsd: position.unrealizedPnlUsd,
    daysHeld: position.daysHeld,
  };

  if (price !== undefined) {
    snapshotPosition.priceStale = price.date < input.date;
    snapshotPosition.priceSource = price.source;
  }

  if (fx !== undefined) {
    snapshotPosition.fxStale = fx.date < input.date;
    snapshotPosition.fxSource = fx.source;
  }

  return snapshotPosition;
}

function requireSource(
  sources: Map<string, SnapshotPositionInput>,
  position: PortfolioPositionResult,
): SnapshotPositionInput {
  const source = sources.get(positionKey(position.instrumentId, position.platformId));

  if (source === undefined) {
    // computePortfolio can only emit positions that were part of its input.
    throw new Error(
      `Invariant violated: no input position for ${position.instrumentId} on ${position.platformId}.`,
    );
  }

  return source;
}

function toFxRecord(fxByPlatform: Map<string, FxRate>): Record<string, string> {
  const record: Record<string, string> = {};

  for (const [platformId, fx] of fxByPlatform) {
    record[platformId] = fx.arsPerUsd;
  }

  return record;
}

function positionKey(instrumentId: string, platformId: string): string {
  return `${instrumentId}\u0000${platformId}`;
}
