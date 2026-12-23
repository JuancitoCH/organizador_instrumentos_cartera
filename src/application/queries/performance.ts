/**
 * Pure presentation model of the "Rendimiento" tab. Money stays in decimal.js;
 * the renderer turns finished ratios into coordinates.
 */

import Decimal from 'decimal.js';
import { daysBetween } from '../../domain/dates';
import { computeInstrumentGains, type PerformancePoint } from '../../domain/twr';
import type { InstrumentType } from '../../domain/types';
import type { Dashboard, DashboardPerformance } from './dashboard';

export type LedgerTab = 'holdings' | 'performance';
export type PerformanceRange = '1m' | '3m' | '1y' | 'all';

export const PERFORMANCE_RANGES: ReadonlyArray<{
  value: PerformanceRange;
  label: string;
  months: number | null;
}> = [
  { value: '1m', label: '1M', months: 1 },
  { value: '3m', label: '3M', months: 3 },
  { value: '1y', label: '1A', months: 12 },
  { value: 'all', label: 'Todo', months: null },
];

export const TYPE_LABELS: Record<InstrumentType, string> = {
  cedear: 'CEDEAR',
  stock_ar: 'Acción AR',
  stock_us: 'Acción US',
  bond: 'Bono',
  note: 'Nota',
  etf: 'ETF',
  fci: 'FCI',
  cash: 'Efectivo',
  other: 'Otro',
};

const GAIN_ROWS_PER_SIDE = 5;

export interface ChartPoint {
  date: string;
  valueUsd: Decimal;
  investedUsd: Decimal;
  /** Value minus invested capital. */
  resultUsd: Decimal;
  /** Gain since the previous snapshot, flows excluded. Null on the first one. */
  changeUsd: Decimal | null;
}

export interface LastChange {
  gainUsd: Decimal;
  returnPct: Decimal;
  since: string;
  /** True when the previous snapshot is exactly one day earlier. */
  daily: boolean;
}

export interface GainRow {
  instrumentId: string;
  ticker: string;
  name: string;
  gainUsd: Decimal;
  /** Bar length against the largest absolute gain shown, from 0 to 1. */
  barRatio: number;
}

export interface CompositionRow {
  label: string;
  valueUsd: Decimal;
  /** Percentage with one decimal; each group adds up to exactly 100. */
  pct: Decimal;
}

export interface PerformanceViewModel {
  /** False with fewer than two snapshots: there is nothing to compare. */
  hasHistory: boolean;
  /** Snapshots of the selected range, its starting point included. */
  points: ChartPoint[];
  periodReturnPct: Decimal | null;
  periodGainUsd: Decimal;
  lastChange: LastChange | null;
  gains: { rows: GainRow[]; omitted: number };
  results: {
    realizedUsd: Decimal;
    unrealizedUsd: Decimal;
    incomeUsd: Decimal;
    totalUsd: Decimal;
  };
  composition: {
    byType: CompositionRow[];
    byPlatform: CompositionRow[];
    byCurrency: CompositionRow[];
  };
}

/** Calendar month subtraction: 31 March minus one month is the end of February. */
export function subtractMonths(iso: string, months: number): string {
  const [year = 0, month = 1, day = 1] = iso.split('-').map(Number);
  const index = year * 12 + (month - 1) - months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = index - targetYear * 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();

  return [
    String(targetYear).padStart(4, '0'),
    String(targetMonth + 1).padStart(2, '0'),
    String(Math.min(day, lastDay)).padStart(2, '0'),
  ].join('-');
}

export function buildPerformanceView(
  dashboard: Dashboard,
  range: PerformanceRange,
): PerformanceViewModel {
  const performance = dashboard.performance;
  const model: PerformanceViewModel = {
    hasHistory: false,
    points: [],
    periodReturnPct: null,
    periodGainUsd: new Decimal(0),
    lastChange: null,
    gains: { rows: [], omitted: 0 },
    results: {
      realizedUsd: dashboard.realizedPnlUsd,
      unrealizedUsd: dashboard.unrealizedPnlUsd,
      incomeUsd: dashboard.incomeUsd,
      totalUsd: dashboard.totalPnlUsd,
    },
    composition: buildComposition(dashboard),
  };

  if (performance === null || performance.points.length < 2) return model;

  const all = performance.points;
  const startIndex = rangeStartIndex(all, range);
  const start = all[startIndex] as PerformancePoint;
  const end = all[all.length - 1] as PerformancePoint;
  const previous = all[all.length - 2] as PerformancePoint;
  const startGrowth = new Decimal(start.cumulative).plus(1);

  model.hasHistory = true;
  model.points = all.slice(startIndex).map((point, offset) => {
    const valueUsd = new Decimal(point.valueUsd);
    const investedUsd = new Decimal(point.costUsd);
    return {
      date: point.date,
      valueUsd,
      investedUsd,
      resultUsd: valueUsd.minus(investedUsd),
      changeUsd: startIndex + offset === 0 ? null : new Decimal(point.periodGainUsd),
    };
  });
  model.periodReturnPct = startGrowth.isZero()
    ? null
    : new Decimal(end.cumulative).plus(1).dividedBy(startGrowth).minus(1).times(100);
  model.periodGainUsd = all
    .slice(startIndex + 1)
    .reduce((sum, point) => sum.plus(point.periodGainUsd), new Decimal(0));
  model.lastChange = {
    gainUsd: new Decimal(end.periodGainUsd),
    returnPct: new Decimal(end.periodReturnPct),
    since: previous.date,
    daily: daysBetween(previous.date, end.date).eq(1),
  };
  model.gains = buildGains(performance, startIndex);
  return model;
}

/** The latest snapshot dated on or before the cutoff, else the first one. */
function rangeStartIndex(points: readonly PerformancePoint[], range: PerformanceRange): number {
  const months = PERFORMANCE_RANGES.find((item) => item.value === range)?.months ?? null;
  const last = points[points.length - 1];
  if (months === null || last === undefined) return 0;

  const cutoff = subtractMonths(last.date, months);
  // Points are ordered by date.
  return Math.max(points.filter((point) => point.date <= cutoff).length - 1, 0);
}

function buildGains(
  performance: DashboardPerformance,
  startIndex: number,
): PerformanceViewModel['gains'] {
  const start = performance.snapshots[startIndex];
  const end = performance.snapshots[performance.snapshots.length - 1];
  if (start === undefined || end === undefined) return { rows: [], omitted: 0 };

  const sorted = computeInstrumentGains(start, end, performance.trades)
    .map((item) => {
      const names = performance.instrumentNames[item.instrumentId];
      return {
        instrumentId: item.instrumentId,
        ticker: names?.ticker ?? item.instrumentId,
        name: names?.name ?? '',
        gainUsd: new Decimal(item.gainUsd),
        barRatio: 0,
      };
    })
    .sort((a, b) => b.gainUsd.cmp(a.gainUsd) || a.ticker.localeCompare(b.ticker));

  const rows =
    sorted.length <= GAIN_ROWS_PER_SIDE * 2
      ? sorted
      : [...sorted.slice(0, GAIN_ROWS_PER_SIDE), ...sorted.slice(-GAIN_ROWS_PER_SIDE)];
  const largest = rows.reduce(
    (max, row) => Decimal.max(max, row.gainUsd.abs()),
    new Decimal(0),
  );
  if (!largest.isZero()) {
    for (const row of rows) row.barRatio = row.gainUsd.abs().dividedBy(largest).toNumber();
  }

  return { rows, omitted: sorted.length - rows.length };
}

/** Holdings and cash grouped three ways. Cash has no platform and counts as dollars. */
export function buildComposition(dashboard: Dashboard): PerformanceViewModel['composition'] {
  const cash = dashboard.cashUsd;
  const group = (
    label: (holding: Dashboard['holdings'][number]) => string,
    cashLabel: string,
  ): CompositionRow[] => {
    const totals = new Map<string, Decimal>();
    const add = (key: string, amount: Decimal): void => {
      totals.set(key, (totals.get(key) ?? new Decimal(0)).plus(amount));
    };
    for (const holding of dashboard.holdings) add(label(holding), holding.valueUsd);
    if (cash.gt(0)) add(cashLabel, cash);
    return toRows(totals);
  };

  return {
    byType: group((holding) => TYPE_LABELS[holding.type], TYPE_LABELS.cash),
    byPlatform: group((holding) => holding.platform, 'Efectivo (sin plataforma)'),
    byCurrency: group(
      (holding) => (holding.currency === 'ARS' ? 'Pesos' : 'Dólares'),
      'Dólares',
    ),
  };
}

/** Largest-remainder rounding, so the displayed percentages add up to 100. */
function toRows(totals: Map<string, Decimal>): CompositionRow[] {
  const entries = [...totals].sort(
    (a, b) => b[1].cmp(a[1]) || a[0].localeCompare(b[0]),
  );
  const total = entries.reduce((sum, [, value]) => sum.plus(value), new Decimal(0));
  if (!total.gt(0)) return [];

  const shares = entries.map(([label, valueUsd]) => {
    const exact = valueUsd.dividedBy(total).times(1000);
    return { label, valueUsd, tenths: exact.floor(), rest: exact.minus(exact.floor()) };
  });
  let missing = new Decimal(1000).minus(
    shares.reduce((sum, share) => sum.plus(share.tenths), new Decimal(0)),
  );
  for (const share of [...shares].sort((a, b) => b.rest.cmp(a.rest))) {
    if (!missing.gt(0)) break;
    share.tenths = share.tenths.plus(1);
    missing = missing.minus(1);
  }

  return shares.map(({ label, valueUsd, tenths }) => ({
    label,
    valueUsd,
    pct: tenths.dividedBy(10),
  }));
}
