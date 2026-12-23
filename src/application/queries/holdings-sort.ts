/** Order of the holdings table. UI state only: the document is never reordered. */

import Decimal from 'decimal.js';
import type { DashboardHolding } from './dashboard';

export type HoldingsSortKey = 'instrument' | 'value' | 'weight' | 'result' | 'days';
export type SortDirection = 'asc' | 'desc';

export interface HoldingsSort {
  key: HoldingsSortKey;
  dir: SortDirection;
}

export const HOLDINGS_SORT_KEYS: readonly HoldingsSortKey[] = [
  'instrument',
  'value',
  'weight',
  'result',
  'days',
];

const NUMERIC: Record<Exclude<HoldingsSortKey, 'instrument'>, (holding: DashboardHolding) => Decimal.Value> = {
  value: (holding) => holding.valueUsd,
  weight: (holding) => holding.weightPct,
  result: (holding) => holding.pnlUsd,
  days: (holding) => holding.daysHeld,
};

/** Null sort keeps the dashboard's order. Unknown numbers go last either way. */
export function sortHoldings(
  holdings: readonly DashboardHolding[],
  sort: HoldingsSort | null,
): DashboardHolding[] {
  const sorted = [...holdings];
  if (sort === null) return sorted;
  const sign = sort.dir === 'asc' ? 1 : -1;
  const { key } = sort;

  return sorted.sort((a, b) => {
    if (key === 'instrument') {
      return sign * (a.ticker.localeCompare(b.ticker, 'es-AR') || a.platform.localeCompare(b.platform, 'es-AR'));
    }
    const left = new Decimal(NUMERIC[key](a));
    const right = new Decimal(NUMERIC[key](b));
    if (!left.isFinite() || !right.isFinite()) {
      return Number(!left.isFinite()) - Number(!right.isFinite());
    }
    return sign * left.comparedTo(right);
  });
}
