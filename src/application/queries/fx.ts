/**
 * ARS/USD resolution shared by the dashboard, valuation, and operations.
 *
 * A platform rate and the global rate are both candidates. Among the latest
 * platform override on or before the target date and the global rate on or
 * before the target date, the later date wins. A tie keeps the platform
 * override because it is explicit user intent.
 */

import type { FxRate } from '../../domain/types';
import type { GlobalFxRate } from '../../domain/document/types';

/** Where the effective rate came from. */
export type EffectiveFxSource = 'platform' | 'global';

export interface EffectiveFx {
  rate: FxRate;
  source: EffectiveFxSource;
}

/** Latest platform rate per platform, ignoring rates after `asOf`. */
export function latestPlatformFx(
  rates: readonly FxRate[],
  asOf: string,
): Map<string, FxRate> {
  const result = new Map<string, FxRate>();

  for (const rate of rates) {
    if (rate.date > asOf) {
      continue;
    }

    const current = result.get(rate.platformId);
    // `>=` keeps the later array entry when two rates share a date.
    if (current === undefined || rate.date >= current.date) {
      result.set(rate.platformId, rate);
    }
  }

  return result;
}

/** The global rate when it is dated on or before `asOf`. */
export function globalFxOn(globalFx: GlobalFxRate | null, asOf: string): FxRate | null {
  if (globalFx === null || globalFx.date > asOf) {
    return null;
  }

  return {
    date: globalFx.date,
    platformId: '',
    arsPerUsd: globalFx.arsPerUsd,
    source: globalFx.source,
  };
}

/** Date-aware winner between one platform override and the global fallback. */
function chooseFx(
  override: FxRate | undefined,
  fallback: FxRate | null,
  platformId: string,
): EffectiveFx | null {
  if (override !== undefined && fallback !== null) {
    return override.date >= fallback.date
      ? { rate: override, source: 'platform' }
      : { rate: { ...fallback, platformId }, source: 'global' };
  }

  if (override !== undefined) {
    return { rate: override, source: 'platform' };
  }

  if (fallback !== null) {
    return { rate: { ...fallback, platformId }, source: 'global' };
  }

  return null;
}

/** Effective rate for one platform at `asOf`, including its source. */
export function effectiveFxFor(
  rates: readonly FxRate[],
  globalFx: GlobalFxRate | null,
  asOf: string,
  platformId: string,
): EffectiveFx | null {
  return chooseFx(
    latestPlatformFx(rates, asOf).get(platformId),
    globalFxOn(globalFx, asOf),
    platformId,
  );
}

/**
 * Effective FX map passed to the engine and snapshots.
 *
 * `platformIds` limits the result to platforms that actually need a rate.
 * The later of the platform override and the global rate wins; a tie keeps the
 * platform override.
 */
export function effectiveFxByPlatform(
  rates: readonly FxRate[],
  globalFx: GlobalFxRate | null,
  asOf: string,
  platformIds: Iterable<string>,
): Map<string, FxRate> {
  const byPlatform = latestPlatformFx(rates, asOf);
  const fallback = globalFxOn(globalFx, asOf);
  const result = new Map<string, FxRate>();

  for (const platformId of platformIds) {
    const winner = chooseFx(byPlatform.get(platformId), fallback, platformId);
    if (winner !== null) {
      result.set(platformId, winner.rate);
    }
  }

  return result;
}
