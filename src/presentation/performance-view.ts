/**
 * HTML and SVG renderers of the "Rendimiento" tab.
 *
 * The plot is an SVG stretched to its box (`preserveAspectRatio="none"`) with
 * non-scaling strokes; every text and dot is HTML positioned by percentage, so
 * nothing is distorted or shrunk on narrow screens.
 */

import Decimal from 'decimal.js';
import {
  formatAmount,
  formatCompactAmount,
  formatQuantity,
  formatDate,
  formatPercent,
  formatSignedPercent,
  formatSignedUsd,
  formatUsd,
  toneClass,
} from './format';
import {
  PERFORMANCE_RANGES,
  type ChartPoint,
  type CompositionRow,
  type PerformanceRange,
  type PerformanceViewModel,
} from '../application/queries/performance';
import { escapeHtml } from './views';

export interface PerformancePanelOptions {
  range: PerformanceRange;
  /** Today's ISO date, to tell whether the last point is current. */
  today: string;
  /** Show the refresh action (real sessions only). */
  canRefresh: boolean;
  refreshing: boolean;
}

export interface ChartSample {
  /** Position from the left edge of the plot, 0 to 1. */
  x: number;
  /** Position of the value from the top edge of the plot, 0 to 1. */
  valueY: number;
  investedY: number;
  date: string;
  value: string;
  invested: string;
  result: string;
  change: string;
}

export interface ChartGeometry {
  samples: ChartSample[];
  ticks: Array<{ y: number; label: string }>;
}

/** 3 to 5 round ticks around the data, without forcing the axis to zero. */
function niceScale(min: Decimal, max: Decimal): { low: Decimal; high: Decimal; ticks: Decimal[] } {
  let span = max.minus(min);
  if (span.isZero()) span = Decimal.max(max.abs().times('0.1'), 1);
  const pad = span.times('0.08');
  let bottom = min.minus(pad);
  if (min.gte(0) && bottom.lt(0)) bottom = new Decimal(0);
  const top = max.plus(pad);

  const rough = top.minus(bottom).dividedBy(3);
  const magnitude = new Decimal(10).pow(rough.e);
  const factor = ['1', '2', '2.5', '5'].find((item) => magnitude.times(item).gte(rough)) ?? '10';
  const step = magnitude.times(factor);
  const low = bottom.dividedBy(step).floor().times(step);
  const high = top.dividedBy(step).ceil().times(step);

  const ticks: Decimal[] = [];
  for (let tick = low; tick.lte(high); tick = tick.plus(step)) ticks.push(tick);
  return { low, high, ticks };
}

/** Short labels when every tick fits one exactly; full numbers otherwise. */
export function axisLabels(ticks: readonly Decimal[]): string[] {
  const exact = ticks.every((tick) => {
    const divisor = tick.abs().gte(1_000_000) ? 1_000_000 : tick.abs().gte(1_000) ? 1_000 : 1;
    return tick.dividedBy(divisor).decimalPlaces() <= 2;
  });
  return ticks.map((tick) => (exact ? formatCompactAmount(tick) : formatQuantity(tick)));
}

function dayNumber(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
}

export function buildChartGeometry(points: readonly ChartPoint[]): ChartGeometry {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) return { samples: [], ticks: [] };

  let min = first.valueUsd;
  let max = first.valueUsd;
  for (const point of points) {
    for (const amount of [point.valueUsd, point.investedUsd]) {
      if (amount.lt(min)) min = amount;
      if (amount.gt(max)) max = amount;
    }
  }
  const scale = niceScale(min, max);
  const height = scale.high.minus(scale.low);
  const yOf = (amount: Decimal): number => scale.high.minus(amount).dividedBy(height).toNumber();
  const startDay = dayNumber(first.date);
  const days = dayNumber(last.date) - startDay || 1;
  const labels = axisLabels(scale.ticks);

  return {
    ticks: scale.ticks.map((tick, index) => ({ y: yOf(tick), label: labels[index] ?? '' })),
    samples: points.map((point) => ({
      x: (dayNumber(point.date) - startDay) / days,
      valueY: yOf(point.valueUsd),
      investedY: yOf(point.investedUsd),
      date: formatDate(point.date),
      value: formatUsd(point.valueUsd),
      invested: formatUsd(point.investedUsd),
      result: formatSignedUsd(point.resultUsd),
      change: point.changeUsd === null ? '—' : formatSignedUsd(point.changeUsd),
    })),
  };
}

/** Screen reader text of one chart point. */
export function chartValueText(sample: ChartSample): string {
  return `${sample.date}: valor ${sample.value}, capital invertido ${sample.invested}, ganancia sin vender ${sample.result}, cambio ${sample.change}`;
}

function percent(ratio: number): string {
  return `${(ratio * 100).toFixed(3)}%`;
}

function coordinate(ratio: number): string {
  return (ratio * 1000).toFixed(2);
}

/** Up to three date labels: first, middle and last, anchored so none clips. */
function dateLabels(points: readonly ChartPoint[]): string {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) return '';

  const sameYear = first.date.slice(0, 4) === last.date.slice(0, 4);
  const label = (iso: string): string => {
    const [day = '', month = '', year = ''] = formatDate(iso).split(' ');
    return sameYear ? `${day} ${month}` : `${month} ${year}`;
  };
  const startDay = dayNumber(first.date);
  const days = dayNumber(last.date) - startDay;
  const middle = new Date((startDay + Math.floor(days / 2)) * 86_400_000).toISOString().slice(0, 10);
  const middleSpan =
    days < 4
      ? ''
      : `<span class="perf-date perf-date--middle" style="left:${percent(Math.floor(days / 2) / days)}">${label(middle)}</span>`;

  return `<span class="perf-date perf-date--first">${label(first.date)}</span>${middleSpan}<span class="perf-date perf-date--last">${label(last.date)}</span>`;
}

function renderChart(points: readonly ChartPoint[]): string {
  const { samples, ticks } = buildChartGeometry(points);
  const end = samples[samples.length - 1];
  const start = samples[0];
  if (start === undefined || end === undefined) return '';

  const line = samples
    .map((s, index) => `${index === 0 ? 'M' : 'L'}${coordinate(s.x)} ${coordinate(s.valueY)}`)
    .join('');
  const invested = samples
    .map((s, index) =>
      index === 0
        ? `M${coordinate(s.x)} ${coordinate(s.investedY)}`
        : `H${coordinate(s.x)}V${coordinate(s.investedY)}`,
    )
    .join('');
  const grid = ticks
    .map((tick) => `<line class="perf-grid" x1="0" x2="1000" y1="${coordinate(tick.y)}" y2="${coordinate(tick.y)}"/>`)
    .join('');
  const tickLabels = ticks
    .map((tick) => `<span class="perf-tick" style="top:${percent(tick.y)}">${tick.label}</span>`)
    .join('');
  const tipRow = (label: string, key: string): string =>
    `<span class="perf-tip-row"><span>${label}</span> <span data-tip="${key}"></span></span>`;

  return `<figure class="perf-figure">
    <ul class="perf-legend">
      <li><span class="perf-key perf-key--value" aria-hidden="true"></span>Valor</li>
      <li><span class="perf-key perf-key--invested" aria-hidden="true"></span>Capital invertido</li>
    </ul>
    <div class="perf-chart">
      <div class="perf-axis" aria-hidden="true"><span class="perf-unit">USD</span>${tickLabels}</div>
      <div class="perf-plot" data-perf-chart role="slider" tabindex="0" aria-label="Valor y capital invertido por fecha. Usá las flechas para recorrer los datos." aria-valuemin="0" aria-valuemax="${samples.length - 1}" aria-valuenow="${samples.length - 1}" aria-valuetext="${chartValueText(end)}">
        <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          ${grid}
          <path class="perf-area" d="${line}L${coordinate(end.x)} 1000L${coordinate(start.x)} 1000Z"/>
          <path class="perf-line perf-line--invested" d="${invested}"/>
          <path class="perf-line perf-line--value" d="${line}"/>
        </svg>
        <span class="perf-dot" style="left:${percent(end.x)};top:${percent(end.valueY)}" aria-hidden="true"></span>
        <span class="perf-crosshair" data-perf-crosshair hidden aria-hidden="true"></span>
        <span class="perf-dot" data-perf-marker hidden aria-hidden="true"></span>
        <div class="perf-tooltip" data-perf-tooltip hidden aria-hidden="true">
          <span class="perf-tip-date" data-tip="date"></span>
          ${tipRow('Valor', 'value')}
          ${tipRow('Capital invertido', 'invested')}
          ${tipRow('Ganancia sin vender', 'result')}
          ${tipRow('Cambio', 'change')}
        </div>
      </div>
      <div class="perf-dates" aria-hidden="true">${dateLabels(points)}</div>
    </div>
  </figure>`;
}

function renderDataTable(points: readonly ChartPoint[]): string {
  const rows = [...points]
    .reverse()
    .map(
      (point) =>
        `<tr><th scope="row">${formatDate(point.date)}</th><td>${formatAmount(point.valueUsd)}</td><td>${formatAmount(point.investedUsd)}</td><td class="${point.changeUsd === null ? '' : toneClass(point.changeUsd)}">${
          point.changeUsd === null ? '—' : formatAmount(point.changeUsd, true)
        }</td></tr>`,
    )
    .join('');

  return `<details class="perf-data">
    <summary>Ver datos</summary>
    <div class="perf-table-wrap">
      <table class="perf-table" data-perf-table>
        <caption class="sr-only">Valor y capital invertido por fecha, en USD</caption>
        <thead><tr><th scope="col">Fecha</th><th scope="col">Valor</th><th scope="col">Invertido</th><th scope="col">Cambio</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </details>`;
}

function stat(label: string, value: string, tone: string, sub = ''): string {
  return `<div class="perf-stat"><p class="metric-label">${label}</p><p class="perf-stat-value ${tone}">${value}</p>${
    sub ? `<p class="metric-sub">${sub}</p>` : ''
  }</div>`;
}

function renderRangeControl(range: PerformanceRange): string {
  return `<fieldset class="perf-range">
    <legend class="sr-only">Período</legend>
    <div class="segmented">${PERFORMANCE_RANGES.map(
      (item) =>
        `<label class="seg-option"><input type="radio" name="performance-range" value="${item.value}"${
          item.value === range ? ' checked' : ''
        }><span>${item.label}</span></label>`,
    ).join('')}</div>
  </fieldset>`;
}

function renderHistory(
  model: PerformanceViewModel,
  { range, today }: PerformancePanelOptions,
): string {
  const change = model.lastChange;
  const period = model.periodReturnPct;

  return `${renderRangeControl(range)}
  <div class="perf-stats">
    ${stat(
      'Rendimiento del período',
      period === null ? '—' : formatSignedPercent(period),
      period === null ? '' : toneClass(period),
    )}
    ${stat('Ganancia del período', formatSignedUsd(model.periodGainUsd), toneClass(model.periodGainUsd))}
    ${
      change === null
        ? ''
        : stat(
            change.daily && model.points.at(-1)?.date === today ? 'Cambio del día' : 'Último cambio',
            `${formatSignedUsd(change.gainUsd)} <span class="perf-stat-pct">${formatSignedPercent(change.returnPct)}</span>`,
            toneClass(change.gainUsd),
            `desde ${formatDate(change.since)}`,
          )
    }
  </div>
  <section class="perf-block">
    <h3 class="perf-title">Valor y capital invertido</h3>
    ${renderChart(model.points)}
    ${renderDataTable(model.points)}
  </section>
  ${renderGains(model)}`;
}

function renderEmptyHistory(options: PerformancePanelOptions): string {
  return `<div class="state-panel state-panel--muted">
    <h3>Todavía no hay historial para graficar</h3>
    <p>Cada vez que tocás «Actualizar» se registra un punto por día. El gráfico empieza desde el segundo día.</p>
    ${
      options.canRefresh
        ? `<button type="button" class="btn btn--secondary" data-action="refresh-market"${
            options.refreshing ? ' disabled' : ''
          }>${options.refreshing ? 'Consultando...' : 'Actualizar'}</button>`
        : ''
    }
  </div>`;
}

function renderGains(model: PerformanceViewModel): string {
  const { rows, omitted } = model.gains;
  const items = rows
    .map((row) => {
      const tone = toneClass(row.gainUsd);
      return `<li class="gain-row">
        <span class="gain-name"><span class="ticker">${escapeHtml(row.ticker)}</span><span class="cell-sub">${escapeHtml(row.name)}</span></span>
        <span class="gain-track" aria-hidden="true">${
          tone === ''
            ? ''
            : `<span class="gain-bar gain-bar--${tone}" style="width:${percent(row.barRatio / 2)}"></span>`
        }</span>
        <span class="gain-value ${tone}">${formatSignedUsd(row.gainUsd)}</span>
      </li>`;
    })
    .join('');

  return `<section class="perf-block">
    <h3 class="perf-title">Qué sumó y qué restó</h3>
    ${rows.length === 0 ? '<p class="perf-note">Sin instrumentos en el período.</p>' : `<ul class="gain-list">${items}</ul>`}
    ${omitted > 0 ? `<p class="perf-note">y ${omitted} más</p>` : ''}
  </section>`;
}

function renderResults(model: PerformanceViewModel): string {
  const { realizedUsd, unrealizedUsd, incomeUsd, totalUsd } = model.results;
  const row = (label: string, amount: Decimal, extra = ''): string =>
    `<div class="perf-result ${extra}"><dt>${label}</dt><dd class="${toneClass(amount)}">${formatSignedUsd(amount)}</dd></div>`;

  return `<section class="perf-block">
    <h3 class="perf-title">Resultado acumulado <span class="perf-hint">desde el inicio</span></h3>
    <dl class="perf-results">
      ${row('Ganado o perdido en ventas', realizedUsd)}
      ${incomeUsd.isZero() ? '' : row('Dividendos y renta cobrados', incomeUsd)}
      ${row('Sin vender, al último precio cargado', unrealizedUsd)}
      ${row('Total', totalUsd, 'perf-result--total')}
    </dl>
  </section>`;
}

function renderGroup(title: string, rows: readonly CompositionRow[], hint = ''): string {
  return `<div class="comp-group">
    <h4 class="comp-title">${title}${hint ? ` <span class="perf-hint">${hint}</span>` : ''}</h4>
    <ul>${rows
      .map(
        (row) => `<li>
        <span class="comp-label">${escapeHtml(row.label)}</span>
        <span class="comp-figures"><span>${formatPercent(row.pct, 1)}</span><span class="perf-hint">${formatUsd(row.valueUsd)}</span></span>
        <span class="comp-track" aria-hidden="true"><span class="comp-fill" style="width:${row.pct.toFixed(1)}%"></span></span>
      </li>`,
      )
      .join('')}</ul>
  </div>`;
}

function renderCompositionBlock(model: PerformanceViewModel): string {
  const { byType, byPlatform, byCurrency } = model.composition;

  return `<section class="perf-block">
    <h3 class="perf-title">Composición</h3>
    ${
      byType.length === 0
        ? '<p class="perf-note">Sin posiciones.</p>'
        : `<div class="comp-groups">
      ${renderGroup('Por tipo', byType)}
      ${renderGroup('Por plataforma', byPlatform)}
      ${renderGroup('Por moneda', byCurrency, 'moneda en que cotiza')}
    </div>`
    }
  </section>`;
}

export function renderPerformancePanel(
  model: PerformanceViewModel,
  options: PerformancePanelOptions,
): string {
  return `<div class="perf">
    ${model.hasHistory ? renderHistory(model, options) : renderEmptyHistory(options)}
    ${renderResults(model)}
    ${renderCompositionBlock(model)}
  </div>`;
}
