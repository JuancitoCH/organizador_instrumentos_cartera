/**
 * The one place that joins a document into the engine's position inputs, so no
 * calculation path can forget the payouts.
 */

import type { SnapshotPositionInput } from '../../domain/snapshot';
import type { CarteraDocument } from '../../domain/document/types';
import type { Lot, Payout } from '../../domain/types';

type PositionSource = Pick<
  CarteraDocument,
  'instruments' | 'platforms' | 'positions' | 'lots' | 'payouts'
>;

/** One input per position, or null when the document has a broken reference. */
export function buildPositionInputs(document: PositionSource): SnapshotPositionInput[] | null {
  const instruments = new Map(document.instruments.map((item) => [item.id, item] as const));
  const platforms = new Map(document.platforms.map((item) => [item.id, item] as const));
  const positionIds = new Set(document.positions.map((item) => item.id));

  const lotsByPosition = new Map<string, Lot[]>();
  for (const lot of document.lots) {
    if (!positionIds.has(lot.positionId)) return null;
    group(lotsByPosition, lot.positionId, lot);
  }

  const payoutsByPair = new Map<string, Payout[]>();
  for (const payout of document.payouts) {
    if (!instruments.has(payout.instrumentId) || !platforms.has(payout.platformId)) return null;
    group(payoutsByPair, pairKey(payout), payout);
  }

  const inputs: SnapshotPositionInput[] = [];
  for (const position of document.positions) {
    const instrument = instruments.get(position.instrumentId);
    const platform = platforms.get(position.platformId);
    if (instrument === undefined || platform === undefined) return null;

    inputs.push({
      instrument,
      platform,
      lots: lotsByPosition.get(position.id) ?? [],
      payouts: payoutsByPair.get(pairKey(position)) ?? [],
    });
  }

  return inputs;
}

/** `buildPositionInputs` for documents already known to be valid. */
export function requirePositionInputs(document: PositionSource): SnapshotPositionInput[] {
  const inputs = buildPositionInputs(document);
  if (inputs === null) {
    throw new Error('Invariant violated: the document has an unknown reference.');
  }
  return inputs;
}

function pairKey(item: { instrumentId: string; platformId: string }): string {
  return `${item.instrumentId}\u0000${item.platformId}`;
}

function group<T>(groups: Map<string, T[]>, key: string, item: T): void {
  const items = groups.get(key);
  if (items === undefined) groups.set(key, [item]);
  else items.push(item);
}
