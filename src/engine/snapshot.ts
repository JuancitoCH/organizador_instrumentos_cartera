import { assertIsoDate, filterLotsUpTo } from './dates';
import { isZero } from './decimal';
import { EngineError } from './errors';
import { computePortfolio, type PortfolioPositionResult } from './portfolio';
import { computeTWR } from './twr';
import type {
  ExternalFlow,
  FxRate,
  Instrument,
  Lot,
  Platform,
  PriceQuote,
  Snapshot,
  SnapshotPosition,
} from './types';

export interface SnapshotPositionInput {
  instrument: Instrument;
  platform: Platform;
  lots: Lot[];
}

export interface SnapshotInput {
  /** Valuation date (ISO YYYY-MM-DD). */
  date: string;
  positions: SnapshotPositionInput[];
  prices: Map<string, PriceQuote>;
  fxByPlatform: Map<string, FxRate>;
  cashUsd: string;
  /** External flows, needed to chain TWR. */
  flows: ExternalFlow[];
  /** Snapshots already recorded before `date`. */
  previousSnapshots: Snapshot[];
}

/**
 * Builds one immutable valuation snapshot.
 *
 * Lots dated after `date` are filtered out instead of rejected: they belong to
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

  const positions = input.positions.map(({ instrument, platform, lots }) => ({
    instrument,
    platform,
    lots: filterLotsUpTo(lots, input.date),
  }));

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

  const snapshot: Snapshot = {
    date: input.date,
    totalValueUsd: portfolio.totalValueUsd,
    totalCostUsd: portfolio.totalCostUsd,
    realizedPnlUsd: portfolio.realizedPnlUsd,
    unrealizedPnlUsd: portfolio.unrealizedPnlUsd,
    // TWR needs the full chain including this snapshot; computeTWR below
    // replaces this placeholder.
    twr: '0',
    fxByPlatform: toFxRecord(input.fxByPlatform),
    positions: portfolio.positions.map((position) =>
      toSnapshotPosition(position, requireSource(sources, position), input),
    ),
  };

  const { twr } = computeTWR([...input.previousSnapshots, snapshot], input.flows);

  return { ...snapshot, twr };
}

/**
 * Drops snapshots dated on or after `fromDate`.
 *
 * Used after a lot dated `D` is added, edited, or deleted: every snapshot with
 * `date >= D` must be recomputed. The input array is not mutated.
 */
export function invalidateSnapshots(snapshots: Snapshot[], fromDate: string): Snapshot[] {
  assertIsoDate(fromDate, 'fromDate');

  return snapshots.filter((snapshot) => snapshot.date < fromDate);
}

function toSnapshotPosition(
  position: PortfolioPositionResult,
  source: SnapshotPositionInput,
  input: SnapshotInput,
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
