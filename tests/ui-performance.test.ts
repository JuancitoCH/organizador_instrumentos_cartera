import { axisLabels } from '../src/presentation/performance-view';
import { formatCompactAmount } from '../src/presentation/format';
import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { computePerformance, type Trade } from '../src/domain/twr';
import type { Snapshot } from '../src/domain/types';
import type { Dashboard, DashboardHolding } from '../src/application/queries/dashboard';
import { demoDashboard, demoPortfolio } from '../src/presentation/demo';
import { formatSignedPercent, formatSignedUsd, toneClass } from '../src/presentation/format';
import { buildPerformanceView, subtractMonths } from '../src/application/queries/performance';

function snapshot(date: string, values: Record<string, string>): Snapshot {
  return {
    date,
    totalValueUsd: '0',
    totalCostUsd: '100',
    realizedPnlUsd: '0',
    unrealizedPnlUsd: '0',
    twr: '0',
    fxByPlatform: {},
    positions: Object.entries(values).map(([instrumentId, valueUsd]) => ({
      instrumentId,
      platformId: 'p',
      quantity: '1',
      priceNative: valueUsd,
      currency: 'USD' as const,
      valueUsd,
      costUsd: '0',
      weightPct: '0',
      unrealizedPnlUsd: '0',
      daysHeld: '0',
    })),
  };
}

function performanceFixture(snapshots: Snapshot[], trades: Trade[] = []): Dashboard {
  const ids = new Set(snapshots.flatMap((item) => item.positions.map((p) => p.instrumentId)));
  return {
    ...demoDashboard,
    performance: {
      points: computePerformance(snapshots, trades),
      snapshots,
      trades,
      instrumentNames: Object.fromEntries(
        [...ids].map((id) => [id, { ticker: id.toUpperCase(), name: `Instrumento ${id}` }]),
      ),
    },
  };
}

function dates(view: ReturnType<typeof buildPerformanceView>): string[] {
  return view.points.map((point) => point.date);
}

describe('performance ranges', () => {
  const dashboard = performanceFixture([
    snapshot('2025-01-10', { a: '100' }),
    snapshot('2025-12-01', { a: '110' }),
    snapshot('2026-02-28', { a: '120' }),
    snapshot('2026-03-15', { a: '130' }),
    snapshot('2026-03-31', { a: '143' }),
  ]);

  it('subtracts calendar months clamping to the end of the month', () => {
    expect(subtractMonths('2026-03-31', 1)).toBe('2026-02-28');
    expect(subtractMonths('2024-03-31', 1)).toBe('2024-02-29');
    expect(subtractMonths('2026-01-15', 3)).toBe('2025-10-15');
    expect(subtractMonths('2026-05-31', 12)).toBe('2025-05-31');
  });

  it('starts at the latest snapshot on or before the cutoff, else the first', () => {
    expect(dates(buildPerformanceView(dashboard, '1m'))).toEqual(['2026-02-28', '2026-03-15', '2026-03-31']);
    expect(dates(buildPerformanceView(dashboard, '3m'))).toEqual(['2025-12-01', '2026-02-28', '2026-03-15', '2026-03-31']);
    expect(dates(buildPerformanceView(dashboard, '1y'))).toHaveLength(5);
    expect(dates(buildPerformanceView(dashboard, 'all'))).toHaveLength(5);
  });

  it('chains the period return and adds the period gains', () => {
    const view = buildPerformanceView(dashboard, '1m');

    expect(view.periodReturnPct?.toFixed(4)).toBe(new Decimal(143).div(120).minus(1).times(100).toFixed(4));
    expect(view.periodGainUsd.toFixed(2)).toBe('23.00');
  });

  it('labels the last change as daily only when the previous point is one day earlier', () => {
    expect(buildPerformanceView(dashboard, 'all').lastChange).toMatchObject({ since: '2026-03-15', daily: false });
    const daily = performanceFixture([snapshot('2026-03-30', { a: '100' }), snapshot('2026-03-31', { a: '90' })]);
    const change = buildPerformanceView(daily, 'all').lastChange;
    expect(change).toMatchObject({ since: '2026-03-30', daily: true });
    expect(change?.gainUsd.toFixed(2)).toBe('-10.00');
    expect(change?.returnPct.toFixed(2)).toBe('-10.00');
  });

  it('has no period return when the start already lost everything', () => {
    const lost = performanceFixture([
      snapshot('2026-01-01', { a: '100' }),
      snapshot('2026-01-02', { a: '0' }),
      snapshot('2026-03-02', { a: '0' }),
    ]);

    expect(buildPerformanceView(lost, '1m').periodReturnPct).toBeNull();
  });

  it('reports no history with zero or one snapshot', () => {
    const none = buildPerformanceView({ ...demoDashboard, performance: null }, 'all');
    const one = buildPerformanceView(performanceFixture([snapshot('2026-03-31', { a: '1' })]), 'all');

    for (const view of [none, one]) {
      expect(view.hasHistory).toBe(false);
      expect(view.points).toEqual([]);
      expect(view.lastChange).toBeNull();
      expect(view.gains.rows).toEqual([]);
    }
  });
});

describe('gains by instrument', () => {
  const ids = Array.from({ length: 13 }, (_, index) => `i${index}`);
  const start = Object.fromEntries(ids.map((id) => [id, '100']));
  const end = Object.fromEntries(ids.map((id, index) => [id, String(100 + (index - 6) * 10)]));

  it('sorts by gain and keeps the 5 best and 5 worst', () => {
    const view = buildPerformanceView(
      performanceFixture([snapshot('2026-01-01', start), snapshot('2026-01-02', end)]),
      'all',
    );

    expect(view.gains.rows.map((row) => row.instrumentId)).toEqual(
      ['i12', 'i11', 'i10', 'i9', 'i8', 'i4', 'i3', 'i2', 'i1', 'i0'],
    );
    expect(view.gains.omitted).toBe(3);
    expect(view.gains.rows[0]?.barRatio).toBe(1);
  });

  it('includes instruments sold within the range with their ticker', () => {
    const trades: Trade[] = [{ date: '2026-01-02', instrumentId: 'gone', side: 'sell', amountUsd: '130' }];
    const view = buildPerformanceView(
      performanceFixture(
        [snapshot('2026-01-01', { a: '50', gone: '100' }), snapshot('2026-01-02', { a: '50' })],
        trades,
      ),
      'all',
    );

    expect(view.gains.rows.map((row) => [row.ticker, row.gainUsd.toFixed(2)])).toEqual([
      ['GONE', '30.00'],
      ['A', '0.00'],
    ]);
    expect(view.gains.omitted).toBe(0);
  });
});

describe('composition', () => {
  const base = demoDashboard.holdings[0] as DashboardHolding;
  const holding = (type: DashboardHolding['type'], platform: string, currency: 'ARS' | 'USD'): DashboardHolding => ({
    ...base,
    type,
    platform,
    currency,
    valueUsd: new Decimal(1),
  });
  const dashboard: Dashboard = {
    ...demoDashboard,
    cashUsd: new Decimal(0),
    holdings: [holding('cedear', 'IOL', 'ARS'), holding('bond', 'Bull', 'ARS'), holding('note', 'Bull', 'USD')],
  };

  it('sums every group to exactly 100 and sorts by value', () => {
    for (const source of [demoDashboard, dashboard]) {
      const { composition } = buildPerformanceView(source, 'all');
      for (const group of [composition.byType, composition.byPlatform, composition.byCurrency]) {
        const sum = group.reduce((total, row) => total.plus(row.pct), new Decimal(0));
        expect(sum.toString()).toBe('100');
        const values = group.map((row) => row.valueUsd.toNumber());
        expect(values).toEqual([...values].sort((a, b) => b - a));
      }
    }
  });

  it('lists cash as its own entry', () => {
    const { composition } = buildPerformanceView(demoDashboard, 'all');

    expect(composition.byType.map((row) => row.label)).toContain('Efectivo');
    expect(composition.byPlatform.map((row) => row.label)).toContain('Efectivo (sin plataforma)');
    expect(composition.byCurrency.map((row) => row.label).sort()).toEqual(['Dólares', 'Pesos']);
  });
});

describe('demo performance', () => {
  it('matches the demo positions and derives its return from the engine', () => {
    const performance = demoDashboard.performance;
    if (performance === null) throw new Error('demo has no performance');
    const { points, snapshots, trades } = performance;
    const last = points.at(-1);

    expect(points).toEqual(computePerformance(snapshots, trades));
    expect(points.length).toBeGreaterThanOrEqual(90);
    expect(new Decimal(last!.valueUsd).toFixed(8)).toBe(demoPortfolio.positionsValueUsd.toFixed(8));
    expect(new Decimal(last!.costUsd).toFixed(2)).toBe(demoPortfolio.totalCostUsd.toFixed(2));
    expect(demoDashboard.twrPct?.toFixed(2)).toBe('7.42');
    expect(new Set(points.map((point) => point.costUsd)).size).toBeGreaterThan(1);
    expect(points.some((point) => new Decimal(point.periodGainUsd).lt(0))).toBe(true);
    expect(snapshots.every((item: Snapshot) => item.positions.every((p) => new Decimal(p.valueUsd).gt(0)))).toBe(true);
  });
});

describe('neutral zero', () => {
  it('gives no tone or plus sign to amounts that round to zero', () => {
    expect([toneClass('0'), toneClass('0.001'), toneClass('-0.001'), toneClass('0.01'), toneClass('-2')]).toEqual(
      ['', '', '', 'pos', 'neg'],
    );
    expect(formatSignedUsd('-0.001')).toBe('USD 0,00');
    expect(formatSignedUsd('0.001')).toBe('USD 0,00');
    expect(formatSignedPercent('0.001')).toBe('0,00 %');
  });
});

describe('formatCompactAmount', () => {
  it('uses one consistent unit per magnitude', () => {
    expect(
      ['0', '950', '4000', '14500', '-15000', '2500000'].map((value) => formatCompactAmount(value)),
    ).toEqual(['0', '950', '4 mil', '14,5 mil', '-15 mil', '2,5 M']);
  });
});

describe('axisLabels', () => {
  const labels = (...ticks: string[]) => axisLabels(ticks.map((tick) => new Decimal(tick)));

  it('never repeats a label on a narrow range', () => {
    expect(labels('14500', '14502', '14504')).toEqual(['14.500', '14.502', '14.504']);
    expect(labels('2500000', '2504000')).toEqual(['2.500.000', '2.504.000']);
  });

  it('stays short when the ticks allow it', () => {
    expect(labels('12000', '14500')).toEqual(['12 mil', '14,5 mil']);
  });
});
