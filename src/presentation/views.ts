import type Decimal from 'decimal.js';
import type { InstrumentType, QuoteBasis } from '../domain/types';
import type { CompositionGroup, CreateField, ProtectField, Theme, UiState } from './state';
import {
  HOLDINGS_SORT_KEYS,
  sortHoldings,
  type HoldingsSort,
  type HoldingsSortKey,
} from '../application/queries/holdings-sort';
import type { Dashboard, DashboardHolding } from '../application/queries/dashboard';
import { DEMO_AS_OF, demoDashboard, demoInstrumentOptions } from './demo';
import type { Data912CatalogEntry } from '../infrastructure/market/data912';
import {
  directorySize,
  DIRECTORY_KIND_LABELS,
  SETTLEMENT_LABELS,
  type DirectoryEntry,
} from '../application/instruments/directory';
import type {
  OperationCatalog,
  OperationDraft,
  OperationLedgerRow,
} from '../application/use-cases/operations';
import type { ValuationDraft } from '../application/use-cases/valuation';
import {
  formatArs,
  formatDate,
  formatDateTime,
  formatDays,
  formatNativePrice,
  toneClass,
  todayIso,
  formatPrice,
  formatUnitPrice,
  formatPercent,
  formatQuantity,
  formatSignedPercent,
  formatSignedUsd,
  formatUsd,
  toInputNumber,
} from './format';
import { icons } from './icons';
import { defaultMovesCash } from '../application/use-cases/cash';
import { cashHintText, fxHintText } from './payout-form';
import { renderPayoutDrawer, renderPayoutsSection } from './payout-view';
import {
  buildComposition,
  buildPerformanceView,
  TYPE_LABELS,
  type LedgerTab,
} from '../application/queries/performance';
import { renderPerformancePanel } from './performance-view';

const THEME_LABELS: Record<Theme, string> = {
  light: 'claro',
  dark: 'oscuro',
  system: 'sistema',
};

const SEGMENT_COLORS = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => `--series-${index}`);

const QUOTE_BASIS_LABELS: Record<QuoteBasis, string> = {
  per_unit: 'Por unidad',
  per_100_vn: 'Por 100 VN',
  percent_of_par: '% del valor nominal',
  per_cuotaparte: 'Por cuotaparte',
};

/** Short "what does one price mean" label shown next to the price field. */
export const PRICE_UNIT_LABELS: Record<QuoteBasis, string> = {
  per_unit: 'por unidad',
  per_100_vn: 'cada 100 VN',
  percent_of_par: '% del nominal',
  per_cuotaparte: 'por cuotaparte',
};

const INSTRUMENT_TYPE_OPTIONS = Object.entries(TYPE_LABELS) as Array<
  [InstrumentType, string]
>;
const QUOTE_BASIS_OPTIONS = Object.entries(QUOTE_BASIS_LABELS) as Array<
  [QuoteBasis, string]
>;
export const CATALOG_PANEL_LABELS: Record<Data912CatalogEntry['panel'], string> = {
  arg_stocks: 'Acciones AR',
  arg_cedears: 'CEDEARs',
  arg_bonds: 'Bonos',
  arg_notes: 'Letras',
  arg_corp: 'Obligaciones',
  arg_options: 'Opciones',
  usa_adrs: 'ADRs',
  usa_stocks: 'Acciones US',
};

export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character,
  );
}

export function themeIcon(theme: Theme): string {
  if (theme === 'light') return icons.sun;
  if (theme === 'dark') return icons.moon;
  return icons.monitor;
}

function stampDot(): string {
  return '<span class="stamp-dot" aria-hidden="true"></span>';
}

function renderFileStamp(state: UiState): string {
  if (state.view === 'real' && state.selectedFileName) {
    const name = escapeHtml(state.selectedFileName);
    return `<span class="stamp stamp--accent" title="Archivo abierto: ${name}">${stampDot()}Abierto: <span class="stamp-file">${name}</span></span>`;
  }

  if (state.selectedFileName) {
    const name = escapeHtml(state.selectedFileName);
    return `<span class="stamp stamp--accent" title="Archivo seleccionado: ${name}">${stampDot()}Seleccionado: <span class="stamp-file">${name}</span></span>`;
  }

  if (state.view === 'demo') {
    return `<span class="stamp stamp--accent">${stampDot()}Demo</span>`;
  }

  return `<span class="stamp stamp--warning">${stampDot()}Sin archivo</span>`;
}

export function renderMasthead(state: UiState, today: string): string {
  const themeLabel = THEME_LABELS[state.theme];
  const disabled = state.busy ? ' disabled' : '';
  const dirty = state.view === 'real' && state.dashboard?.dirty === true;
  // Only an open portfolio can be saved, and only a ledger takes operations.
  const saveButton =
    state.view === 'real'
      ? `<button type="button" class="btn ${dirty ? 'btn--unsaved' : 'btn--quiet'}" data-action="save-file" title="${
          dirty ? 'Hay cambios sin guardar (Ctrl+S)' : 'Sin cambios pendientes'
        }"${disabled}>${dirty ? stampDot() : ''}Guardar${
          dirty ? '<span class="sr-only"> (hay cambios sin guardar)</span>' : ''
        }</button>`
      : '';
  const operationButton =
    state.view === 'empty'
      ? ''
      : `<button type="button" class="btn btn--primary" data-action="open-operation" data-tour="new-operation"${disabled}>${icons.plus}<span>Nueva operación</span></button>`;

  return `<header class="masthead">
    <div class="brand">
      <span class="brand-mark">${icons.brand}</span>
      <div class="brand-text">
        <h1 class="brand-name">Cartera</h1>
        <p class="brand-sub">Libro de tenencias</p>
      </div>
    </div>
    <div class="masthead-meta">
      ${renderFileStamp(state)}
      <span class="today" aria-label="Fecha de hoy">${formatDate(today)}</span>
      <input class="sr-only" type="file" accept=".cartera,application/json" data-file-input aria-label="Abrir archivo de cartera" tabindex="-1"${disabled} />
      <div class="masthead-actions">
        <span class="action-group" data-tour="file">
          <button type="button" class="btn btn--quiet" data-action="open-file"${disabled}>Abrir</button>
          ${saveButton}
        </span>
        ${operationButton}
        <span class="action-group" data-tour="preferences">
          <button type="button" class="icon-btn" data-action="cycle-theme" data-theme-toggle aria-label="Cambiar tema. Actual: ${themeLabel}" title="Tema: ${themeLabel}">${themeIcon(state.theme)}</button>
          <button type="button" class="icon-btn" data-action="open-settings" aria-label="Ajustes" title="Ajustes"${disabled}>${icons.settings}</button>
        </span>
        <button type="button" class="icon-btn" data-action="start-tour" data-tour="help" aria-label="Ayuda: ver la guía" title="Ayuda"${disabled}>${icons.help}</button>
      </div>
    </div>
  </header>`;
}

function metric(
  label: string,
  value: string,
  extraClass = '',
  valueClass = '',
  sub = '',
): string {
  return `<div class="metric ${extraClass}"><p class="metric-label">${label}</p><p class="metric-value ${valueClass}">${value}</p>${
    sub ? `<p class="metric-sub">${sub}</p>` : ''
  }</div>`;
}

/** The same total in pesos, at the portfolio's own global rate. */
function pesosText(dashboard: Dashboard): string {
  const fx = dashboard.referenceFx;
  if (fx === null || dashboard.totalValueUsd.isZero()) return '';
  const source = { mep: 'dólar MEP', ccl: 'dólar CCL' }[fx.source as 'mep' | 'ccl'] ?? 'dólar';
  return `≈ ${formatArs(dashboard.totalValueUsd.times(fx.arsPerUsd).toDecimalPlaces(0))} · ${source} ${formatArs(
    fx.arsPerUsd,
  )} del ${formatDate(fx.date)}`;
}

/** Relates the result to the cost; sales and payouts have no open cost to compare with. */
function resultText(dashboard: Dashboard): string {
  if (!dashboard.totalPnlUsd.equals(dashboard.unrealizedPnlUsd)) {
    return `sin vender: ${formatSignedUsd(dashboard.unrealizedPnlUsd)}`;
  }
  if (!dashboard.totalCostUsd.gt(0)) return '';
  return `${formatSignedPercent(
    dashboard.unrealizedPnlUsd.div(dashboard.totalCostUsd).times(100),
  )} sobre el costo`;
}

function renderSummary(state: UiState): string {
  const dashboard = state.dashboard;
  const unavailable =
    dashboard === null || dashboard.incomplete.length > 0 || dashboard.error !== null;

  if (unavailable || dashboard === null) {
    return `<div class="summary" role="group" aria-label="Resumen de cartera" data-tour="valuation">
      ${metric('Valor de cartera', '—', 'metric--hero')}
      ${metric('Costo', '—')}
      ${metric('Resultado', '—')}
      ${metric('Efectivo', '—')}
      ${metric('Rendimiento', '—')}
    </div>`;
  }

  const since = dashboard.performance?.points[0]?.date;

  return `<div class="summary" role="group" aria-label="Resumen de cartera" data-tour="valuation">
    ${metric('Valor de cartera', formatUsd(dashboard.totalValueUsd), 'metric--hero', '', pesosText(dashboard))}
    ${metric('Costo', formatUsd(dashboard.totalCostUsd))}
    ${metric(
      'Resultado',
      formatSignedUsd(dashboard.totalPnlUsd),
      '',
      toneClass(dashboard.totalPnlUsd),
      resultText(dashboard),
    )}
    ${metric('Efectivo', formatUsd(dashboard.cashUsd))}
    ${
      dashboard.twrPct === null
        ? metric('Rendimiento', '—')
        : metric(
            'Rendimiento',
            formatSignedPercent(dashboard.twrPct),
            '',
            toneClass(dashboard.twrPct),
            since === undefined ? '' : `desde ${formatDate(since)}`,
          )
    }
  </div>`;
}

const SORT_LABELS: Record<HoldingsSortKey, string> = {
  instrument: 'Instrumento',
  value: 'Valor',
  weight: 'Peso',
  result: 'Resultado',
  days: 'Días',
};

/** Text on narrow screens (headers are visually hidden there), a button elsewhere. */
function sortableHead(key: HoldingsSortKey, sort: HoldingsSort | null, className = ''): string {
  const dir = sort?.key === key ? sort.dir : null;
  const label = SORT_LABELS[key];
  return `<th role="columnheader" scope="col"${className} aria-sort="${
    dir === null ? 'none' : dir === 'asc' ? 'ascending' : 'descending'
  }"><span class="sort-text">${label}</span><button type="button" class="sort-btn" data-action="sort-holdings" data-sort="${key}">${label}<span class="sort-mark" aria-hidden="true">${
    dir === null ? '↕' : dir === 'asc' ? '↑' : '↓'
  }</span></button></th>`;
}

function renderTableHead(sort: HoldingsSort | null): string {
  // Explicit roles keep table semantics when CSS turns rows into cards on narrow screens.
  return `<thead role="rowgroup"><tr role="row">
    ${sortableHead('instrument', sort)}
    <th role="columnheader" scope="col">Plataforma</th>
    <th role="columnheader" scope="col">Tenencia</th>
    <th role="columnheader" scope="col" class="num">Precio</th>
    <th role="columnheader" scope="col" class="num">CPP</th>
    ${sortableHead('value', sort, ' class="num"')}
    ${sortableHead('weight', sort, ' class="num"')}
    ${sortableHead('result', sort, ' class="num"')}
    ${sortableHead('days', sort, ' class="num"')}
  </tr></thead>`;
}

const SORT_OPTION_LABELS: Record<HoldingsSortKey, { asc: string; desc: string }> = {
  instrument: { asc: 'Instrumento (A–Z)', desc: 'Instrumento (Z–A)' },
  value: { asc: 'Valor (menor primero)', desc: 'Valor (mayor primero)' },
  weight: { asc: 'Peso (menor primero)', desc: 'Peso (mayor primero)' },
  result: { asc: 'Resultado (peor primero)', desc: 'Resultado (mejor primero)' },
  days: { asc: 'Días (menos primero)', desc: 'Días (más primero)' },
};

/** The narrow-screen counterpart of the column headers. */
function renderSortSelect(sort: HoldingsSort | null): string {
  const current = sort === null ? '' : `${sort.key}:${sort.dir}`;
  const option = (value: string, label: string): string =>
    `<option value="${value}"${value === current ? ' selected' : ''}>${label}</option>`;
  const options = HOLDINGS_SORT_KEYS.flatMap((key) =>
    (key === 'instrument' ? (['asc', 'desc'] as const) : (['desc', 'asc'] as const)).map((dir) =>
      option(`${key}:${dir}`, SORT_OPTION_LABELS[key][dir]),
    ),
  );
  return `<div class="sort-mobile"><label for="holdings-sort">Ordenar por</label><select class="input" id="holdings-sort" data-holdings-sort>${option(
    '',
    'Orden original',
  )}${options.join('')}</select></div>`;
}

function stack(main: string, ...subs: string[]): string {
  return `<span class="cell-stack"><span class="cell-main">${main}</span>${subs
    .filter((sub) => sub !== '')
    .map((sub) => `<span class="cell-sub">${sub}</span>`)
    .join('')}</span>`;
}

function weightBar(weight: Decimal): string {
  return `<span class="weight"><span class="weight-track" aria-hidden="true"><span class="weight-fill" style="width:${weight.toFixed(
    2,
  )}%"></span></span><span class="weight-text">${formatPercent(weight, 1)}</span></span>`;
}

function holdingRow(holding: DashboardHolding): string {
  const platformClass =
    holding.platform.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'other';
  const priceSub = `${escapeHtml(holding.priceUnitLabel)}${
    holding.priceStale
      ? ` <span class="cell-flag">· precio del ${formatDate(holding.priceDate)}</span>`
      : ''
  }${
    holding.priceSource === 'data912'
      ? `<span class="cell-sub">Data912 · ${escapeHtml(
          formatDateTime(holding.priceTimestamp),
        )}</span>`
      : holding.priceSource === 'argentinadatos'
        ? `<span class="cell-sub">Publicado ${escapeHtml(formatDate(holding.priceDate))}</span>`
        : ''
  }`;
  const fxStaleLabel =
    holding.fxStale && holding.fxDate !== null
      ? `FX del ${formatDate(holding.fxDate)}`
      : null;

  return `<tr role="row">
    <td role="cell" data-label="Instrumento"><span class="ticker">${escapeHtml(holding.ticker)}</span><span class="cell-sub">${escapeHtml(holding.name)}</span><span class="type-chip">${TYPE_LABELS[holding.type]}</span></td>
    <td role="cell" data-label="Plataforma"><span class="platform platform--${platformClass}"${
      fxStaleLabel === null ? '' : ` title="${escapeHtml(fxStaleLabel)}"`
    }><span class="platform-dot" aria-hidden="true"></span>${escapeHtml(holding.platform)}</span>${
      fxStaleLabel === null
        ? ''
        : `<span class="cell-sub cell-flag">${escapeHtml(fxStaleLabel)}</span>`
    }</td>
    <td role="cell" class="num" data-label="Tenencia">${stack(
      formatQuantity(holding.quantityDecimal),
      escapeHtml(holding.unitLabel),
    )}</td>
    <td role="cell" class="num" data-label="Precio">${stack(
      holding.quoteBasis === 'per_cuotaparte'
        ? formatUnitPrice(holding.currency, holding.priceDecimal)
        : formatNativePrice(holding.currency, holding.priceDecimal),
      priceSub,
    )}</td>
    <td role="cell" class="num" data-label="CPP">${formatUsd(holding.cppUsd)}</td>
    <td role="cell" class="num" data-label="Valor">${formatUsd(holding.valueUsd)}</td>
    <td role="cell" class="num" data-label="Peso">${weightBar(holding.weightPct)}</td>
    <td role="cell" class="num ${toneClass(holding.pnlUsd)}" data-label="Resultado">${stack(
      formatSignedUsd(holding.pnlUsd),
      formatSignedPercent(holding.pnlPct),
      holding.incomeUsd.isZero() ? '' : `Cobros ${formatSignedUsd(holding.incomeUsd)}`,
    )}</td>
    <td role="cell" class="num" data-label="Días">${formatDays(holding.daysHeld)}</td>
  </tr>`;
}

function holdingsTable(
  dashboard: Dashboard,
  caption: string,
  sort: HoldingsSort | null,
  emptyMessage: string | null = null,
): string {
  const rows = sortHoldings(dashboard.holdings, sort).map(holdingRow).join('');
  const emptyRow =
    emptyMessage === null
      ? ''
      : `<tr role="row" class="empty-row"><td role="cell" colspan="9">
          <div class="state-panel state-panel--empty">
            <h3>${escapeHtml(emptyMessage)}</h3>
            <p>El efectivo sigue formando parte de la valuación.</p>
          </div>
        </td></tr>`;

  return `<div class="table-wrap" data-tour="holdings">
    ${dashboard.holdings.length > 1 ? renderSortSelect(sort) : ''}
    <table class="holdings holdings--positions" role="table">
      <caption class="sr-only">${escapeHtml(caption)}</caption>
      ${renderTableHead(sort)}
      <tbody role="rowgroup">${rows}${emptyRow}</tbody>
      <tfoot role="rowgroup"><tr role="row">
        <th role="rowheader" scope="row" colspan="5" class="total-label">Total posiciones</th>
        <td role="cell" class="num" data-label="Valor">${formatUsd(dashboard.investedValueUsd)}</td>
        <td role="cell" class="num" data-label="Peso">${weightBar(dashboard.weightsSumPct)}</td>
        <td role="cell" class="num ${toneClass(dashboard.unrealizedPnlUsd)}" data-label="Resultado">${stack(formatSignedUsd(dashboard.unrealizedPnlUsd))}</td>
        <td role="cell" class="num" data-label="Días"><span class="muted">—</span></td>
      </tr></tfoot>
    </table>
  </div>`;
}

function renderWarningPanel(dashboard: Dashboard, busy: boolean): string {
  const disabled = busy ? ' disabled' : '';

  return `<div class="state-panel state-panel--warning" role="status">
    <h3>Valuación incompleta</h3>
    <p>Faltan precios o tipos de cambio. No se muestran totales parciales.</p>
    <ul class="issue-list">
      ${dashboard.incomplete.map((issue) => `<li>${escapeHtml(issue.label)}</li>`).join('')}
    </ul>
    <button type="button" class="btn btn--secondary" data-action="open-valuation"${disabled}>Cargar valuación</button>
  </div>`;
}

function renderErrorPanel(dashboard: Dashboard, busy: boolean): string {
  const error = dashboard.error;
  if (error === null) return '';
  const disabled = busy ? ' disabled' : '';

  return `<div class="state-panel state-panel--error" role="alert">
    <h3>No se pudo valuar la cartera</h3>
    <p>${escapeHtml(error.message)}</p>
    <p class="error-code">Código: <code>${escapeHtml(error.code)}</code></p>
    <button type="button" class="btn btn--secondary" data-action="open-file"${disabled}>Abrir otro archivo</button>
  </div>`;
}

function renderRealTable(dashboard: Dashboard, busy: boolean, sort: HoldingsSort | null): string {
  if (dashboard.error !== null) return renderErrorPanel(dashboard, busy);
  if (dashboard.incomplete.length > 0) return renderWarningPanel(dashboard, busy);

  return holdingsTable(
    dashboard,
    'Tenencias de la cartera',
    sort,
    dashboard.holdings.length === 0 ? 'No hay tenencias abiertas.' : null,
  );
}

/** Below this many rows the whole list fits at a glance. */
const OPERATIONS_FILTER_MIN = 6;

const searchable = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Every typed word must appear in the row, in any order. */
function filteredOperations(state: UiState): OperationLedgerRow[] {
  const rows = state.operationLedger ?? [];
  const words = searchable(state.operationsFilter).split(/\s+/).filter(Boolean);
  if (words.length === 0 || rows.length < OPERATIONS_FILTER_MIN) return rows;
  return rows.filter((row) => {
    const text = searchable(
      [
        row.ticker,
        row.name,
        row.platform,
        row.side === 'buy' ? 'compra' : 'venta',
        formatDate(row.date),
        row.notes ?? '',
      ].join(' '),
    );
    return words.every((word) => text.includes(word));
  });
}

export function operationsCountText(state: UiState): string {
  const total = state.operationLedger?.length ?? 0;
  const shown = filteredOperations(state).length;
  return shown === total ? String(total) : `${shown} de ${total}`;
}

export function renderOperationRows(state: UiState): string {
  const disabled = state.busy ? ' disabled' : '';
  const rows = filteredOperations(state);
  return rows.length === 0
    ? '<tr role="row" class="empty-row"><td role="cell" colspan="6"><p class="muted">Ninguna operación coincide con el filtro.</p></td></tr>'
    : rows.map((row) => renderOperationRow(row, disabled)).join('');
}

function renderOperationsSection(state: UiState): string {
  const rows = state.operationLedger ?? [];
  const disabled = state.busy ? ' disabled' : '';
  const filter =
    rows.length < OPERATIONS_FILTER_MIN
      ? '<span class="rail-muted sheet-note">Más recientes primero</span>'
      : `<input class="input sheet-filter" type="search" data-operations-filter aria-label="Filtrar operaciones por instrumento, plataforma, tipo o fecha" placeholder="Filtrar: AAPL, venta, IOL…" autocomplete="off" spellcheck="false" value="${escapeHtml(
          state.operationsFilter,
        )}" />`;
  const body =
    rows.length === 0
      ? '<p class="state-panel state-panel--muted">Todavía no hay operaciones registradas.</p>'
      : `<div class="table-wrap">
    <table class="holdings holdings--operations" role="table">
      <caption class="sr-only">Operaciones de la cartera</caption>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">Instrumento</th>
          <th role="columnheader" scope="col">Plataforma</th>
          <th role="columnheader" scope="col">Fecha</th>
          <th role="columnheader" scope="col" class="num">Cantidad</th>
          <th role="columnheader" scope="col" class="num">Precio</th>
          <th role="columnheader" scope="col" class="num">Acciones</th>
        </tr>
      </thead>
      <tbody role="rowgroup" data-operations-body>
        ${renderOperationRows(state)}
      </tbody>
    </table>
  </div>`;

  return `<div class="ledger-sub" aria-labelledby="operations-title">
    <header class="sheet-head sheet-head--sub">
      <div class="sheet-head-left">
        <h3 id="operations-title" class="sheet-title sheet-title--sub">Operaciones</h3>
        <span class="chip" data-operations-count aria-live="polite">${operationsCountText(state)}</span>
      </div>
      <div class="sheet-head-right">
        ${filter}
        <button type="button" class="btn btn--secondary" data-action="open-payout"${
          state.busy || (state.payoutCatalog ?? []).length === 0 ? ' disabled' : ''
        }>Registrar cobro</button>
      </div>
    </header>
    ${body}
  </div>${renderPayoutsSection(state.payoutLedger ?? [], disabled)}`;
}

/** A new portfolio has nothing to list: show the way in instead of empty tables. */
function renderFirstSteps(busy: boolean): string {
  const disabled = busy ? ' disabled' : '';
  return `<div class="first-steps" data-tour="holdings">
    <h3>Cargá tu primera operación</h3>
    <p>Escribila como la dirías, por ejemplo «compré 10 Apple a 28.560 en Balanz», o completá el formulario. El precio y el dólar de hoy se buscan solos.</p>
    <div class="empty-actions">
      <button type="button" class="btn btn--primary" data-action="open-operation"${disabled}>${icons.plus}<span>Cargar operación</span></button>
      <button type="button" class="btn btn--secondary" data-action="open-valuation"${disabled}>Cargar efectivo</button>
    </div>
  </div>`;
}

function isBlank(state: UiState, dashboard: Dashboard): boolean {
  return (
    dashboard.error === null &&
    dashboard.cashUsd.isZero() &&
    dashboard.holdings.length === 0 &&
    dashboard.incomplete.length === 0 &&
    (state.operationLedger ?? []).length === 0 &&
    (state.payoutLedger ?? []).length === 0
  );
}

function renderWelcome(busy: boolean): string {
  const disabled = busy ? ' disabled' : '';

  return `<section class="welcome" aria-labelledby="ledger-title">
    <span class="welcome-mark">${icons.brand}</span>
    <h2 id="ledger-title" class="welcome-title">Tu cartera, clara y en tu equipo</h2>
    <p class="welcome-lede">Registrá CEDEARs, acciones, bonos y fondos, y mirá cuánto rinden en dólares. Nada se sube a internet.</p>
    <div class="empty-actions" data-tour="start">
      <button type="button" class="btn btn--primary" data-action="create-file"${disabled}>Crear cartera</button>
      <button type="button" class="btn btn--secondary" data-action="open-file"${disabled}>Abrir cartera</button>
      <button type="button" class="btn btn--secondary" data-action="show-demo"${disabled}>Ver demo</button>
    </div>
    <ol class="steps welcome-steps">
      <li><span class="step-num" aria-hidden="true">1</span><span>Creá una cartera nueva o abrí tu archivo <code>.cartera</code>.</span></li>
      <li><span class="step-num" aria-hidden="true">2</span><span>Cargá tus compras y ventas y actualizá los precios cuando quieras.</span></li>
      <li><span class="step-num" aria-hidden="true">3</span><span>Seguí la evolución en la pestaña Rendimiento.</span></li>
    </ol>
    <p class="rail-warning">${icons.alert}<span>Recomendamos proteger el archivo con passphrase. No se guarda y, si la perdés, no hay recuperación.</span></p>
  </section>`;
}

const LEDGER_TABS: ReadonlyArray<{ value: LedgerTab; label: string }> = [
  { value: 'holdings', label: 'Tenencias' },
  { value: 'performance', label: 'Rendimiento' },
];

function renderLedgerTabs(active: LedgerTab): string {
  return `<div class="tabs" role="tablist" aria-label="Vistas de la cartera">${LEDGER_TABS.map(
    ({ value, label }) =>
      `<button type="button" class="tab" role="tab" id="ledger-tab-${value}" data-ledger-tab="${value}" aria-controls="ledger-panel-${value}" aria-selected="${value === active}" tabindex="${value === active ? 0 : -1}">${label}</button>`,
  ).join('')}</div>`;
}

/** Content of one tabpanel. The inactive panel stays empty. */
export function renderLedgerPanel(state: UiState, tab: LedgerTab, today: string): string {
  const dashboard = state.dashboard ?? demoDashboard;
  const isReal = state.view === 'real';

  if (tab === 'holdings') {
    if (isReal && isBlank(state, dashboard)) return renderFirstSteps(state.busy);
    return isReal
      ? `${renderRealTable(dashboard, state.busy, state.holdingsSort)}${renderOperationsSection(state)}`
      : holdingsTable(dashboard, 'Tenencias de la cartera de demostración', state.holdingsSort);
  }

  if (dashboard.error !== null) return renderErrorPanel(dashboard, state.busy);
  if (dashboard.incomplete.length > 0) return renderWarningPanel(dashboard, state.busy);

  return renderPerformancePanel(buildPerformanceView(dashboard, state.performanceRange), {
    range: state.performanceRange,
    today,
    canRefresh: isReal,
    refreshing: state.market.status === 'loading',
  });
}

function renderLedgerPanels(state: UiState, today: string): string {
  return LEDGER_TABS.map(({ value }) => {
    const active = value === state.ledgerTab;
    return `<div class="ledger-panel" id="ledger-panel-${value}" role="tabpanel" aria-labelledby="ledger-tab-${value}"${
      active ? '' : ' hidden'
    }>${active ? renderLedgerPanel(state, value, today) : ''}</div>`;
  }).join('');
}

/** The rail sits below the fold on phones, so refreshing is also at the top. */
function renderRefreshButton(state: UiState): string {
  const loading = state.market.status === 'loading';
  return `<button type="button" class="btn btn--secondary${loading ? ' is-loading' : ''}" data-action="refresh-market"${
    loading || state.busy ? ' disabled' : ''
  }>${icons.refresh}<span>${loading ? 'Consultando…' : 'Actualizar precios'}</span></button>`;
}

export function renderLedger(state: UiState, today = todayIso()): string {
  const isDemo = state.view === 'demo';
  const isReal = state.view === 'real';
  const dashboard = state.dashboard ?? (isDemo ? demoDashboard : null);
  const valuationChip =
    isReal && dashboard !== null
      ? `<span class="chip chip--valuation">Valuación ${formatDate(dashboard.asOf)}</span>`
      : '';
  const hasTabs = isDemo || (isReal && dashboard !== null);
  if (!hasTabs) return renderWelcome(state.busy);

  return `<section class="ledger" aria-labelledby="ledger-title">
    <header class="sheet-head">
      <div class="sheet-head-left">
        <h2 id="ledger-title" class="sr-only">${state.ledgerTab === 'holdings' ? 'Tenencias' : 'Rendimiento'}</h2>${renderLedgerTabs(state.ledgerTab)}
        ${isDemo ? '<span class="chip chip--accent">Demo</span>' : valuationChip}
      </div>
      <div class="sheet-head-right">
        ${
          isDemo
            ? `<button type="button" class="btn btn--quiet" data-action="show-empty"${state.busy ? ' disabled' : ''}>Salir de la demo</button>
        <button type="button" class="btn btn--secondary" data-action="create-file"${state.busy ? ' disabled' : ''}>Crear mi cartera</button>`
            : ''
        }${
          isReal && (state.operationLedger ?? []).length > 0 ? renderRefreshButton(state) : ''
        }
      </div>
    </header>
    ${renderSummary(state)}
    ${renderLedgerPanels(state, today)}
  </section>`;
}

const COMPOSITION_GROUPS: ReadonlyArray<{ value: CompositionGroup; label: string }> = [
  { value: 'instrument', label: 'Instrumento' },
  { value: 'type', label: 'Tipo' },
  { value: 'platform', label: 'Plataforma' },
  { value: 'currency', label: 'Moneda' },
];

function compositionRows(
  dashboard: Dashboard,
  group: CompositionGroup,
): { name: string; weightPct: Decimal; cash: boolean }[] {
  if (group === 'instrument') {
    return dashboard.composition.map((entry) => ({ ...entry, cash: entry.name === 'Efectivo' }));
  }
  const grouped = buildComposition(dashboard);
  const rows =
    group === 'type' ? grouped.byType : group === 'platform' ? grouped.byPlatform : grouped.byCurrency;
  return rows.map((row) => ({
    name: row.label,
    weightPct: row.pct,
    cash: row.label.startsWith(TYPE_LABELS.cash),
  }));
}

export function renderComposition(dashboard: Dashboard | null, group: CompositionGroup): string {
  if (dashboard === null || dashboard.incomplete.length > 0 || dashboard.error !== null) {
    return `<section class="rail-section" data-composition>
      <h2>Composición</h2>
      <p class="rail-note">Sin valuación.</p>
    </section>`;
  }

  if (dashboard.composition.length === 0) {
    return `<section class="rail-section" data-composition>
      <h2>Composición</h2>
      <p class="rail-note">Sin posiciones.</p>
    </section>`;
  }

  let series = 0;
  const entries = compositionRows(dashboard, group).map((entry) => ({
    name: entry.name,
    weightPct: entry.weightPct,
    color: entry.cash
      ? '--series-cash'
      : (SEGMENT_COLORS[series++ % SEGMENT_COLORS.length] ?? '--ink-faint'),
  }));
  const label = entries
    .map((entry) => `${escapeHtml(entry.name)} ${formatPercent(entry.weightPct, 1)}`)
    .join(', ');

  return `<section class="rail-section" data-composition>
    <h2>Composición</h2>
    <fieldset class="comp-group">
      <legend class="sr-only">Agrupar la composición por</legend>
      <div class="segmented">${COMPOSITION_GROUPS.map(
        ({ value, label }) =>
          `<label class="seg-option"><input type="radio" name="composition-group" value="${value}"${
            value === group ? ' checked' : ''
          }><span>${label}</span></label>`,
      ).join('')}</div>
    </fieldset>
    <div class="comp-bar" role="img" aria-label="Composición de la cartera: ${label}">
      ${entries
        .map(
          (entry) =>
            `<span class="comp-seg" style="--w:${entry.weightPct.toFixed(2)}%;--c:var(${entry.color})" title="${escapeHtml(entry.name)} ${formatPercent(entry.weightPct, 1)}"></span>`,
        )
        .join('')}
    </div>
    <ul class="legend">
      ${entries
        .map(
          (entry) =>
            `<li><span class="legend-dot" style="--c:var(${entry.color})"></span><span class="legend-name">${escapeHtml(entry.name)}</span><span class="legend-pct">${formatPercent(entry.weightPct, 1)}</span></li>`,
        )
        .join('')}
    </ul>
  </section>`;
}

function renderMarketSection(state: UiState): string {
  const market = state.market;
  const canRefresh = state.view === 'real' && state.dashboard !== null;
  const loading = market.status === 'loading';
  const status =
    market.status === 'loading'
      ? 'Consultando...'
      : market.status === 'success'
        ? `${market.updatedCount} ${market.updatedCount === 1 ? 'precio' : 'precios'}`
        : market.status === 'error'
          ? 'Sin conexión'
          : 'Sin consultar';
  const note =
    market.status === 'success' && market.asOf !== null
      ? `${formatDate(market.asOf)}${
          market.missingCount > 0
            ? ` · ${market.missingCount} sin cotización`
            : ' · todo cotizado'
        }`
      : market.message;

  return `<section class="rail-section" data-tour="market">
    <h2>Mercado</h2>
    <dl class="rail-dl">
      <div><dt>Precios</dt><dd>${status}</dd></div>
      <div><dt>MEP</dt><dd>${market.mep === null ? '-' : formatArs(market.mep)}</dd></div>
      <div><dt>CCL</dt><dd>${market.ccl === null ? '-' : formatArs(market.ccl)}</dd></div>
      ${market.quotes
        .map(
          (quote) => `<div><dt>${escapeHtml(quote.ticker)}</dt><dd data-market-quote="${escapeHtml(
            quote.ticker,
          )}">${escapeHtml(formatPrice(quote.currency, quote.price))}</dd></div>`,
        )
        .join('')}
    </dl>
    ${note === null ? '' : `<p class="rail-note">${escapeHtml(note)}</p>`}
    <p class="rail-note">Acciones, CEDEARs y bonos: Data912 (feed cada 20 s). Fondos: ArgentinaDatos (valor diario).</p>
    <button type="button" class="btn btn--secondary btn--block" data-action="refresh-market"${
      !canRefresh || loading ? ' disabled' : ''
    }>${loading ? 'Consultando...' : 'Actualizar'}</button>
  </section>`;
}

function renderDemoRail(state: UiState): string {
  return `<section class="rail-section">
    <h2>Archivo</h2>
    <div class="rail-row">
      <span class="stamp stamp--accent">${stampDot()}Demo</span>
      <span class="rail-muted">No guardado</span>
    </div>
    <p class="rail-note">Datos de ejemplo. No se guardan.</p>
  </section>
  ${renderComposition(state.dashboard ?? demoDashboard, state.compositionGroup)}
  ${renderMarketSection(state)}`;
}

function renderUnprotectedNote(): string {
  return `<p class="rail-unprotected" data-unprotected-badge>${icons.alert}<span>Sin passphrase</span></p>`;
}

function renderProtectionRail(state: UiState): string {
  const badge = state.plainOnDisk ? renderUnprotectedNote() : '';
  const pending =
    state.protectionPending === 'protect'
      ? 'Se cifrará al guardar'
      : state.protectionPending === 'remove'
        ? 'Se quitará la passphrase al guardar'
        : '';
  return `${badge}${pending === '' ? '' : `<p class="rail-muted" data-protection-pending>${pending}</p>`}`;
}

function renderRealRail(state: UiState, dashboard: Dashboard): string {
  const fileName = state.selectedFileName ?? dashboard.fileName ?? 'Sin archivo';
  const saveState = dashboard.dirty ? 'Cambios sin guardar' : 'Guardado';

  return `<section class="rail-section">
    <h2>Archivo</h2>
    <div class="rail-row">
      <span class="stamp stamp--accent">${stampDot()}Abierto</span>
      <span class="rail-muted">${saveState}</span>
    </div>
    ${renderProtectionRail(state)}
    <dl class="rail-dl">
      <div><dt>Archivo</dt><dd class="rail-file" title="${escapeHtml(fileName)}">${escapeHtml(fileName)}</dd></div>
      <div><dt>Valuación</dt><dd>${formatDate(dashboard.asOf)}</dd></div>
    </dl>
    <button type="button" class="btn btn--secondary btn--block" data-action="open-valuation"${state.busy ? ' disabled' : ''}>Actualizar valuación</button>
    <button type="button" class="btn btn--secondary btn--block" data-action="open-file"${state.busy ? ' disabled' : ''}>Abrir otro archivo</button>
  </section>
  ${renderComposition(dashboard, state.compositionGroup)}
  ${renderMarketSection(state)}`;
}

export function renderRail(state: UiState): string {
  const dashboard = state.dashboard;
  const content =
    state.view === 'real' && dashboard !== null
      ? renderRealRail(state, dashboard)
      : state.view === 'demo'
        ? renderDemoRail(state)
        : '';

  // The start screen is a single welcome column, without a side panel.
  if (content === '') return '';

  return `<aside class="rail" aria-label="Panel de la cartera">
    ${content}
  </aside>`;
}

function segRadio(value: string, label: string, checked: boolean): string {
  return `<label class="seg-option"><input type="radio" name="side" value="${value}"${
    checked ? ' checked' : ''
  }><span>${label}</span></label>`;
}

function renderUnlockDrawer(state: UiState): string {
  const fileName = state.pendingFileName ?? 'Sin archivo';
  const error = state.unlockError;
  const disabled = state.busy ? ' disabled' : '';

  return `<header class="drawer-head">
    <div>
      <h2 id="drawer-title" class="drawer-title">Abrir cartera</h2>
      <p class="drawer-sub">Ingresá la passphrase para descifrar el archivo.</p>
    </div>
    <button type="button" class="icon-btn" data-action="close-drawer" aria-label="Cerrar"${disabled}>${icons.close}</button>
  </header>
  <form id="unlock-form" class="drawer-body" autocomplete="off" novalidate>
    <div class="field field--wide">
      <p class="field-label">Archivo</p>
      <p class="unlock-file" title="${escapeHtml(fileName)}">${escapeHtml(fileName)}</p>
    </div>
    <div class="field field--wide">
      <div class="label-row"><label for="unlock-passphrase">Passphrase</label><button type="button" class="link-btn" data-action="toggle-passphrase" aria-label="Mostrar la passphrase"${disabled}>Mostrar</button></div>
      <input class="input" id="unlock-passphrase" name="passphrase" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="unlock-error" aria-invalid="${error === null ? 'false' : 'true'}"${disabled} />
      <p class="field-error" id="unlock-error" role="alert">${error === null ? '' : escapeHtml(error)}</p>
    </div>
    <p class="drawer-note">La passphrase no se guarda y no se puede recuperar.</p>
  </form>
  <footer class="drawer-foot">
    <p class="drawer-note">El archivo se descifra en tu equipo.</p>
    <button type="submit" form="unlock-form" class="btn btn--primary"${disabled}>${
      state.busy ? 'Descifrando...' : 'Abrir cartera'
    }</button>
  </footer>`;
}

function renderCreateDrawer(state: UiState): string {
  const error = state.createError;
  const disabled = state.busy ? ' disabled' : '';
  const message = (field: CreateField): string =>
    error?.field === field ? escapeHtml(error.message) : '';
  const invalid = (field: CreateField): string =>
    error?.field === field ? 'true' : 'false';
  const protect = state.createProtect;
  const passDisabled = state.busy || !protect ? ' disabled' : '';

  return `<header class="drawer-head">
    <div>
      <h2 id="drawer-title" class="drawer-title">Crear cartera</h2>
      <p class="drawer-sub">Elegí un nombre. Te recomendamos proteger el archivo con una passphrase.</p>
    </div>
    <button type="button" class="icon-btn" data-action="close-drawer" aria-label="Cerrar"${disabled}>${icons.close}</button>
  </header>
  <form id="create-form" class="drawer-body" autocomplete="off" novalidate>
    <div class="field field--wide">
      <label for="create-file-name">Nombre del archivo</label>
      <input class="input" id="create-file-name" name="fileName" type="text" value="${escapeHtml(state.createFileName)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="create-file-name-error" aria-invalid="${invalid('fileName')}"${disabled} />
      <p class="field-error" id="create-file-name-error" role="alert">${message('fileName')}</p>
    </div>
    <div class="field field--wide">
      <label class="check-row" for="create-protect"><input type="checkbox" id="create-protect" name="protect"${protect ? ' checked' : ''}${disabled} aria-describedby="create-protect-hint" /><span>Proteger con passphrase (recomendado)</span></label>
      <p class="field-hint${protect ? '' : ' field-hint--warning'}" id="create-protect-hint">${
        protect ? CREATE_PROTECT_HINT : CREATE_PLAIN_HINT
      }</p>
    </div>
    <div class="field field--wide" data-protect-field${protect ? '' : ' hidden'}>
      <div class="label-row"><label for="create-passphrase">Passphrase</label><button type="button" class="link-btn" data-action="toggle-passphrase" aria-label="Mostrar la passphrase"${disabled}>Mostrar</button></div>
      <input class="input" id="create-passphrase" name="passphrase" type="password" maxlength="1024" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="create-passphrase-error" aria-invalid="${invalid('passphrase')}"${passDisabled} />
      <p class="field-error" id="create-passphrase-error" role="alert">${message('passphrase')}</p>
    </div>
    <div class="field field--wide" data-protect-field${protect ? '' : ' hidden'}>
      <label for="create-passphrase-confirm">Repetir passphrase</label>
      <input class="input" id="create-passphrase-confirm" name="passphraseConfirm" type="password" maxlength="1024" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="create-passphrase-confirm-error" aria-invalid="${invalid('passphraseConfirm')}"${passDisabled} />
      <p class="field-error" id="create-passphrase-confirm-error" role="alert">${message('passphraseConfirm')}</p>
    </div>
    <p class="drawer-note" data-protect-field${protect ? '' : ' hidden'}>La passphrase no se guarda y no se puede recuperar.</p>
  </form>
  <footer class="drawer-foot">
    <p class="drawer-note">El archivo se crea cuando lo guardás.</p>
    <button type="submit" form="create-form" class="btn btn--primary"${disabled}>Crear cartera</button>
  </footer>`;
}

/** One search result: ticker, name, and what kind/series it is. */
export function directoryKindLabel(entry: DirectoryEntry): string {
  const kind = DIRECTORY_KIND_LABELS[entry.panel] ?? CATALOG_PANEL_LABELS[entry.panel];
  return `${kind} · ${SETTLEMENT_LABELS[entry.settlement]}`;
}

export function renderComboOptions(entries: readonly DirectoryEntry[]): string {
  return entries
    .map(
      (entry, index) => `<li class="combo-option" role="option" id="real-op-ticker-option-${index}" aria-selected="false" data-symbol="${escapeHtml(entry.symbol)}" data-panel="${escapeHtml(entry.panel)}">
        <span class="combo-symbol">${escapeHtml(entry.symbol)}</span>
        <span class="combo-name">${escapeHtml(entry.name === '' ? 'Sin nombre en el directorio' : entry.name)}</span>
        <span class="combo-kind">${escapeHtml(directoryKindLabel(entry))}</span>
      </li>`,
    )
    .join('');
}

function renderOperationError(field: string): string {
  return `<p class="field-error" id="real-op-${field}-error" data-operation-error="${field}" role="alert"></p>`;
}

const ASSISTANT_DEFAULT_HINT =
  'Escribí o dictá la operación o el cobro; después revisá los datos antes de guardar.';

/** "Cargar con una frase": a separate form so Enter never submits the operation. */
function renderAssistantBox(): string {
  return `
  <form id="assistant-form" class="assistant" autocomplete="off" novalidate data-tour="assistant">
    <label class="assistant-label" for="assistant-phrase">Cargar con una frase</label>
    <div class="assistant-row">
      <input class="input" id="assistant-phrase" name="phrase" type="text" enterkeyhint="done" placeholder="Ej.: compré 10 Amazon MEP a 1,85 ayer en Balanz" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="assistant-status" />
      <button type="button" class="icon-btn assistant-mic" data-action="assistant-dictate" aria-label="Dictar la operación" aria-pressed="false" hidden>${icons.mic}</button>
      <button type="submit" class="btn btn--secondary">Completar</button>
    </div>
    <p class="field-hint" id="assistant-status" data-assistant-status aria-live="polite">${escapeHtml(ASSISTANT_DEFAULT_HINT)}</p>
    <div class="assistant-alternatives" data-assistant-alternatives hidden></div>
  </form>`;
}

function renderRealOperationDrawer(
  catalog: OperationCatalog,
  today: string,
  draft: OperationDraft | null,
): string {
  const hasPlatforms = catalog.platforms.length > 0;
  const hasInstruments = catalog.instruments.length > 0;
  const firstPlatform = catalog.platforms[0];
  const firstInstrument = catalog.instruments[0];
  const platformIsNew = !hasPlatforms;
  const instrumentIsNew = !hasInstruments;
  const isEdit = draft !== null;
  const selectedPlatform = isEdit
    ? catalog.platforms.find((item) => item.id === draft.platformId)
    : firstPlatform;
  const selectedInstrument = draft === null
    ? firstInstrument
    : catalog.instruments.find((item) => item.id === draft.instrumentId);
  const selectedCurrency = instrumentIsNew ? 'ARS' : (selectedInstrument?.currency ?? 'ARS');
  // New operations start with an empty mark: the trade price is the fallback.
  // Edits keep it empty too, so "blank" preserves the current quote.
  const markValue = '';
  // New operations start with an empty FX: blank resolves the effective rate.
  // Prefilling a losing platform override would shadow a newer global rate.
  const fxValue = isEdit ? toInputNumber(draft?.fxRate ?? '') : '';
  const fxRate = selectedPlatform?.latestFxRate ?? catalog.globalFxRate ?? '';
  const fxDate = selectedPlatform?.latestFxDate ?? catalog.globalFxDate ?? '';
  const fxPlaceholderValue = selectedCurrency === 'ARS' ? toInputNumber(fxRate) : '';
  const fxSource =
    selectedPlatform?.latestFxSource ?? (fxRate === '' ? null : 'global');
  const fxHint = fxHintText(
    fxSource ?? '',
    selectedPlatform?.name ?? 'la plataforma',
    fxRate,
    fxDate,
  );
  const date = draft?.date ?? today;
  const isSell = draft?.side === 'sell';
  const movesCash =
    draft?.movesCash ??
    defaultMovesCash({
      date,
      cashAsOf: catalog.cashAsOf,
      cashUsd: catalog.cashUsd,
      direction: 'out',
    });

  const platformOptions = catalog.platforms
    .map(
      (platform) =>
        `<option value="${escapeHtml(platform.id)}" data-latest-fx="${escapeHtml(
          platform.latestFxRate ?? '',
        )}" data-latest-fx-source="${escapeHtml(
          platform.latestFxSource ?? '',
        )}" data-latest-fx-date="${escapeHtml(platform.latestFxDate ?? '')}"${
          draft?.platformId === platform.id ||
          (draft === null && platform.id === firstPlatform?.id)
            ? ' selected'
            : ''
        }>${escapeHtml(platform.label)}</option>`,
    )
    .join('');
  const instrumentOptions = catalog.instruments
    .map(
      (instrument) =>
        `<option value="${escapeHtml(instrument.id)}" data-ticker="${escapeHtml(
          instrument.ticker,
        )}" data-currency="${instrument.currency}" data-quote-basis="${
          instrument.quoteBasis
        }"${
          draft?.instrumentId === instrument.id ||
          (draft === null && instrument.id === firstInstrument?.id)
            ? ' selected'
            : ''
        }>${escapeHtml(instrument.label)}</option>`,
    )
    .join('');
  const typeOptions = INSTRUMENT_TYPE_OPTIONS.map(
    ([value, label]) =>
      `<option value="${value}"${value === 'cedear' ? ' selected' : ''}>${escapeHtml(label)}</option>`,
  ).join('');
  const quoteOptions = QUOTE_BASIS_OPTIONS.map(
    ([value, label]) =>
      `<option value="${value}"${value === 'per_unit' ? ' selected' : ''}>${escapeHtml(label)}</option>`,
  ).join('');
  const catalogStatus = `Buscá por empresa o ticker entre ${directorySize().toLocaleString('es-AR')} instrumentos. Si no aparece, escribí el ticker igual.`;
  const selectedBasis = instrumentIsNew ? 'per_unit' : (selectedInstrument?.quoteBasis ?? 'per_unit');
  const priceUnit = PRICE_UNIT_LABELS[selectedBasis];

  return `<header class="drawer-head">
    <div>
      <h2 id="drawer-title" class="drawer-title">${isEdit ? 'Editar operación' : 'Nueva operación'}</h2>
      <p class="drawer-sub">${
        isEdit
          ? 'Corregí los datos de la operación y guardá los cambios.'
          : 'Registrá una compra o una venta.'
      }</p>
    </div>
    <button type="button" class="icon-btn" data-action="close-drawer" aria-label="Cerrar">${icons.close}</button>
  </header>${isEdit ? '' : renderAssistantBox()}
  <form id="real-operation-form" class="drawer-body" autocomplete="off" novalidate data-global-fx-rate="${escapeHtml(
    catalog.globalFxRate ?? '',
  )}" data-global-fx-date="${escapeHtml(catalog.globalFxDate ?? '')}" data-cash-usd="${escapeHtml(
    catalog.cashUsd,
  )}" data-cash-as-of="${escapeHtml(catalog.cashAsOf)}" data-old-delta="${escapeHtml(
    draft?.cashDeltaUsd ?? '',
  )}">
    <fieldset class="field field--wide">
      <legend class="field-label">Tipo</legend>
      <div class="segmented">
        ${segRadio('buy', 'Compra', draft?.side !== 'sell')}
        ${segRadio('sell', 'Venta', draft?.side === 'sell')}
      </div>
      <p class="field-hint">La venta no puede superar la tenencia disponible a esa fecha.</p>
    </fieldset>
    <h3 class="form-section-title field--wide">Dónde y qué</h3>
    <div class="field field--wide">
      <label for="real-op-platform">Plataforma</label>
      <select class="input" id="real-op-platform" name="platform" aria-describedby="real-op-platform-error" aria-invalid="false">
        ${platformOptions}
        <option value="__new__"${platformIsNew ? ' selected' : ''}>Nueva plataforma…</option>
      </select>
      <div class="nested-fields" data-new-platform${platformIsNew ? '' : ' hidden'}>
        <label for="real-op-platform-name">Nombre de la plataforma</label>
        <input class="input" id="real-op-platform-name" name="platformName" type="text" placeholder="Ej.: IOL, Bull Market, Balanz" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="real-op-platform-error" aria-invalid="false" />
      </div>
      ${renderOperationError('platform')}
    </div>
    <div class="field field--wide">
      <label for="real-op-instrument">Instrumento</label>
      <select class="input" id="real-op-instrument" name="instrument" aria-describedby="real-op-instrument-error" aria-invalid="false">
        ${instrumentOptions}
        <option value="__new__"${instrumentIsNew ? ' selected' : ''}>Nuevo instrumento…</option>
      </select>
      <div class="nested-fields" data-new-instrument${instrumentIsNew ? '' : ' hidden'}>
        <fieldset class="field">
          <legend class="field-label">Qué vas a cargar</legend>
          <div class="segmented">
            <label class="seg-option"><input type="radio" name="instrumentSource" value="market" checked><span>Acción, CEDEAR o bono</span></label>
            <label class="seg-option"><input type="radio" name="instrumentSource" value="fci"><span>Fondo común (FCI)</span></label>
          </div>
        </fieldset>
        <div class="field" data-fci-field hidden>
          <label for="real-op-fci-fund">Fondo</label>
          <input class="input" id="real-op-fci-fund" name="fciFund" type="text" list="real-op-fci-options" placeholder="Ej.: Mercado Fondo, Fima Premium" autocomplete="off" spellcheck="false" aria-describedby="real-op-fci-status real-op-instrument-error" aria-invalid="false" />
          <datalist id="real-op-fci-options"></datalist>
          <div class="field-inline">
            <span class="field-hint" id="real-op-fci-status" data-fci-status aria-live="polite">Escribí el nombre; la lista de ArgentinaDatos se carga sola.</span>
            <button type="button" class="link-btn" data-action="load-fci-catalog">Cargar lista</button>
          </div>
          <p class="detected" data-fci-detected hidden></p>
        </div>
        <div class="field" data-ticker-field>
          <label for="real-op-ticker">Buscar instrumento</label>
          <div class="combo" data-combo>
            <input class="input" id="real-op-ticker" name="ticker" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="real-op-ticker-results" placeholder="Ej.: Amazon, AAPL, Galicia, AL30" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="real-op-catalog-status real-op-instrument-error" aria-invalid="false" />
            <ul class="combo-list" id="real-op-ticker-results" role="listbox" aria-label="Instrumentos encontrados" data-combo-list hidden></ul>
          </div>
          <input type="hidden" name="data912Panel" data-data912-panel value="" />
          <p class="field-hint" id="real-op-catalog-status" data-catalog-status aria-live="polite">${escapeHtml(catalogStatus)}</p>
          <p class="detected" data-instrument-detected hidden></p>
        </div>
        <div class="field">
          <label for="real-op-instrument-name">Nombre <span class="label-optional">(opcional)</span></label>
          <input class="input" id="real-op-instrument-name" name="instrumentName" type="text" placeholder="Ej.: Apple CEDEAR" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="real-op-instrument-error" aria-invalid="false" />
        </div>
        <details class="form-details" data-instrument-meta open>
          <summary>Tipo, moneda y forma de cotizar</summary>
          <div class="form-details-grid">
            <div class="field">
              <label for="real-op-instrument-type">Tipo</label>
              <select class="input" id="real-op-instrument-type" name="instrumentType" aria-describedby="real-op-instrument-error" aria-invalid="false">${typeOptions}</select>
            </div>
            <div class="field">
              <label for="real-op-instrument-currency">Moneda</label>
              <select class="input" id="real-op-instrument-currency" name="instrumentCurrency" aria-describedby="real-op-instrument-error" aria-invalid="false">
                <option value="ARS" selected>ARS</option>
                <option value="USD">USD</option>
              </select>
            </div>
            <div class="field field--wide">
              <label for="real-op-quote-basis">El precio se expresa</label>
              <select class="input" id="real-op-quote-basis" name="quoteBasis" aria-describedby="real-op-instrument-error real-op-quote-basis-hint" aria-invalid="false">${quoteOptions}</select>
              <p class="field-hint" id="real-op-quote-basis-hint">Bonos: cada 100 VN. Letras/ON: a veces % del nominal. FCI: por cuotaparte.</p>
            </div>
          </div>
        </details>
      </div>
      ${renderOperationError('instrument')}
    </div>
    <h3 class="form-section-title field--wide">Operación</h3>
    <div class="field">
      <label for="real-op-date">Fecha</label>
      <input class="input" id="real-op-date" name="date" type="date" value="${escapeHtml(draft?.date ?? today)}" aria-describedby="real-op-date-error" aria-invalid="false" />
      ${renderOperationError('date')}
    </div>
    <div class="field">
      <label for="real-op-quantity">Cantidad</label>
      <input class="input" id="real-op-quantity" name="quantity" inputmode="decimal" value="${escapeHtml(toInputNumber(draft?.quantity ?? ''))}" placeholder="0" aria-describedby="real-op-quantity-error" aria-invalid="false" />
      ${renderOperationError('quantity')}
    </div>
    <div class="field">
      <label for="real-op-price">Precio <span class="label-optional" data-price-unit>${escapeHtml(priceUnit)}</span></label>
      <input class="input" id="real-op-price" name="price" inputmode="decimal" value="${escapeHtml(toInputNumber(draft?.price ?? ''))}" placeholder="0" aria-describedby="real-op-price-error real-op-price-status" aria-invalid="false" />
      <div class="field-stack">
        <button type="button" class="link-btn" data-action="fetch-operation-price">Traer precio de mercado</button>
        <span class="field-hint" id="real-op-price-status" data-price-status aria-live="polite">Cotización actual de Data912.</span>
      </div>
      ${renderOperationError('price')}
    </div>
    <div class="field">
      <label for="real-op-fees">Comisiones</label>
      <input class="input" id="real-op-fees" name="fees" inputmode="decimal" value="${escapeHtml(toInputNumber(draft?.fees ?? ''))}" placeholder="0,00" aria-describedby="real-op-fees-error" aria-invalid="false" />
      <p class="field-hint">En la moneda del instrumento. Opcional.</p>
      ${renderOperationError('fees')}
    </div>
    <div class="field field--wide" data-real-fx-field${selectedCurrency === 'ARS' ? '' : ' hidden'}>
      <label for="real-op-fx">Dólar de la operación (ARS por USD) <span class="label-optional">(opcional)</span></label>
      <input class="input" id="real-op-fx" name="fx" inputmode="decimal" value="${escapeHtml(
        fxValue,
      )}" placeholder="${escapeHtml(fxPlaceholderValue)}" aria-describedby="real-op-fx-hint real-op-fxRate-error" aria-invalid="false"${
        selectedCurrency === 'ARS' ? '' : ' disabled'
      } />
      <div class="field-inline">
        <p class="field-hint" id="real-op-fx-hint" data-operation-fx-hint aria-live="polite">${escapeHtml(fxHint)}</p>
        <button type="button" class="link-btn" data-action="fetch-operation-fx">Usar dólar MEP</button>
      </div>
      ${renderOperationError('fxRate')}
    </div>
    <div class="field--wide">
      <label class="check-row" for="real-op-movesCash"><input type="checkbox" id="real-op-movesCash" name="movesCash"${
        movesCash ? ' checked' : ''
      } aria-describedby="real-op-movesCash-hint real-op-cash-error" aria-invalid="false" /><span data-cash-label>${
        isSell ? 'Sumar al efectivo' : 'Descontar del efectivo'
      }</span></label>
      <p class="field-hint" id="real-op-movesCash-hint" data-cash-hint aria-live="polite">${escapeHtml(
        cashHintText(catalog.cashUsd, catalog.cashAsOf, date),
      )}</p>
      ${renderOperationError('cash')}
    </div>
    <div class="operation-preview field--wide" data-real-operation-preview aria-live="polite">
      <p class="preview-hint">Completá cantidad y precio para ver el total.</p>
    </div>
    <details class="form-details field--wide"${isEdit && (draft?.notes ?? '') !== '' ? ' open' : ''}>
      <summary>Más opciones</summary>
      <div class="form-details-grid">
        <div class="field field--wide">
          <label for="real-op-mark-price">Precio actual para valuar <span class="label-optional">(opcional)</span></label>
          <input class="input" id="real-op-mark-price" name="markPrice" inputmode="decimal" value="${escapeHtml(
            markValue,
          )}" placeholder="Igual al de la operación" aria-describedby="real-op-mark-price-hint real-op-mark-price-error" aria-invalid="false" />
          <p class="field-hint" id="real-op-mark-price-hint">${
            isEdit
              ? 'Si queda vacío se conserva el precio actual.'
              : 'Si ya hay un precio actual se conserva; si no, se usa el precio de la operación.'
          }</p>
          ${renderOperationError('markPrice')}
        </div>
        <div class="field field--wide">
          <label for="real-op-notes">Notas</label>
          <textarea class="input" id="real-op-notes" name="notes" rows="2" placeholder="Ej.: compra mensual, rescate parcial…" aria-describedby="real-op-notes-error" aria-invalid="false">${escapeHtml(draft?.notes ?? '')}</textarea>
          ${renderOperationError('notes')}
        </div>
      </div>
    </details>
  </form>
  <footer class="drawer-foot">
    <p class="drawer-note" id="real-op-save-note">La operación se guarda en el archivo al presionar Guardar.</p>
    <button type="submit" form="real-operation-form" class="btn btn--primary" aria-describedby="real-op-save-note">${
      isEdit ? 'Guardar cambios' : 'Guardar operación'
    }</button>
  </footer>`;
}

function renderValuationDrawer(draft: ValuationDraft, today: string): string {
  const valuationDate = today < draft.date ? draft.date : today;
  const hasInstruments = draft.instruments.length > 0;
  const platformLabel = (names: string[]): string =>
    names.length === 0 ? 'Sin plataforma' : names.join(' · ');

  const instrumentFields = draft.instruments
    .map(
      (instrument) => `<div class="field field--wide">
        <label for="valuation-price-${escapeHtml(instrument.id)}">${escapeHtml(
          `${instrument.ticker} · ${instrument.name}`,
        )}</label>
        <input class="input" id="valuation-price-${escapeHtml(
          instrument.id,
        )}" name="price-${escapeHtml(instrument.id)}" data-valuation-price="${escapeHtml(
          instrument.id,
        )}" inputmode="decimal" value="${escapeHtml(
          toInputNumber(instrument.currentPrice ?? ''),
        )}" placeholder="0" aria-describedby="valuation-price-error-${escapeHtml(
          instrument.id,
        )}" aria-invalid="false" />
        <p class="field-hint">${escapeHtml(
          `${instrument.unitLabel} · ${platformLabel(instrument.platformNames)}`,
        )}</p>
        <p class="field-error" id="valuation-price-error-${escapeHtml(
          instrument.id,
        )}" data-valuation-error="price:${escapeHtml(instrument.id)}" role="alert"></p>
      </div>`,
    )
    .join('');

  const globalFxHint =
    draft.globalFx === null
      ? 'Se usa en plataformas sin dólar propio.'
      : `Actual: ${formatArs(draft.globalFx.rate)} (${formatDate(draft.globalFx.date)}, ${
          draft.globalFx.source === 'manual' ? 'cargado a mano' : draft.globalFx.source.toUpperCase()
        }). Se usa en plataformas sin dólar propio.`;
  const globalFxField = `<div class="field field--wide">
    <label for="valuation-global-fx">Dólar global (ARS por USD)</label>
    <input class="input" id="valuation-global-fx" name="globalFx" inputmode="decimal" value="${escapeHtml(
      toInputNumber(draft.globalFx?.rate ?? ''),
    )}" placeholder="Opcional si cargás el dólar por plataforma" aria-describedby="valuation-global-fx-error" aria-invalid="false" />
    <p class="field-hint">${escapeHtml(globalFxHint)}</p>
    <div class="field-inline">
      <button type="button" class="link-btn" data-action="fetch-valuation-fx" data-fx-source="mep">Consultar MEP</button>
      <button type="button" class="link-btn" data-action="fetch-valuation-fx" data-fx-source="ccl">Consultar CCL</button>
    </div>
    <p class="field-hint" data-valuation-fx-status>La referencia online es de hoy; revisala antes de guardar.</p>
    <p class="field-error" id="valuation-global-fx-error" data-valuation-error="globalFx" role="alert"></p>
  </div>`;

  const cashField = `<div class="field field--wide">
    <label for="valuation-cash">Efectivo (USD)</label>
    <input class="input" id="valuation-cash" name="cashUsd" inputmode="decimal" value="${escapeHtml(
      toInputNumber(draft.cashUsd),
    )}" placeholder="0" aria-describedby="valuation-cash-error" aria-invalid="false" />
    <p class="field-hint">Si lo cambiás, ese saldo pasa a ser el punto de partida: corregir operaciones anteriores ya no lo mueve.</p>
    <p class="field-error" id="valuation-cash-error" data-valuation-error="cash" role="alert"></p>
  </div>`;
  const externalFlowField = `<div class="field field--wide">
    <label for="valuation-external-flow">Aportes o retiros externos (USD)</label>
    <input class="input" id="valuation-external-flow" name="externalFlowUsd" inputmode="decimal" placeholder="Vacío si no hubo movimientos" aria-describedby="valuation-external-flow-hint valuation-external-flow-error" aria-invalid="false" />
    <input class="input" id="valuation-external-flow-note" name="externalFlowNote" type="text" maxlength="160" placeholder="Nota opcional" aria-label="Nota del aporte o retiro" />
    <p class="field-hint" id="valuation-external-flow-hint">Queda solo como registro: el Rendimiento se calcula con tus compras y ventas. Aporte positivo, retiro negativo. Vacío conserva lo cargado en esta fecha, 0 lo quita y un importe lo reemplaza.</p>
    <p class="field-error" id="valuation-external-flow-error" data-valuation-error="externalFlow" role="alert"></p>
  </div>`;

  const fxFields = draft.platforms
    .filter((platform) => platform.requiresFx)
    .map(
      (platform) => `<div class="field">
        <label for="valuation-fx-${escapeHtml(platform.id)}">Dólar de ${escapeHtml(
          platform.name,
        )} <span class="label-optional">(opcional)</span></label>
        <input class="input" id="valuation-fx-${escapeHtml(
          platform.id,
        )}" name="fx-${escapeHtml(platform.id)}" data-valuation-fx="${escapeHtml(
          platform.id,
        )}" inputmode="decimal" value="${escapeHtml(
          toInputNumber(platform.currentFxRate ?? ''),
        )}" placeholder="${escapeHtml(toInputNumber(draft.globalFx?.rate ?? '0'))}" aria-describedby="valuation-fx-error-${escapeHtml(
          platform.id,
        )}" aria-invalid="false" />
        <p class="field-hint">Vacío usa el dólar global.</p>
        <p class="field-error" id="valuation-fx-error-${escapeHtml(
          platform.id,
        )}" data-valuation-error="fx:${escapeHtml(platform.id)}" role="alert"></p>
      </div>`,
    )
    .join('');

  return `<header class="drawer-head">
    <div>
      <h2 id="drawer-title" class="drawer-title">Actualizar valuación</h2>
      <p class="drawer-sub">Revisá los precios, el dólar y el efectivo.</p>
    </div>
    <button type="button" class="icon-btn" data-action="close-drawer" aria-label="Cerrar">${icons.close}</button>
  </header>
  <form id="valuation-form" class="drawer-body" autocomplete="off" novalidate data-global-fx-source="${escapeHtml(
    draft.globalFx?.source ?? 'manual',
  )}">
    <div class="field field--wide">
      <label for="valuation-date">Fecha de valuación</label>
      <input class="input" id="valuation-date" name="date" type="date" min="${escapeHtml(
        draft.date,
      )}" value="${escapeHtml(
        valuationDate,
      )}" aria-describedby="valuation-date-error" aria-invalid="false" />
      <p class="field-error" id="valuation-date-error" data-valuation-error="date" role="alert"></p>
    </div>
    ${cashField}
    ${externalFlowField}
    ${
      hasInstruments
        ? `${globalFxField}${instrumentFields}${fxFields}`
        : '<p class="state-panel state-panel--muted">No hay tenencias; podés guardar el efectivo.</p>'
    }
  </form>
  <footer class="drawer-foot">
    <p class="drawer-note">Se guarda una foto de la cartera con esa fecha.</p>
    <button type="submit" form="valuation-form" class="btn btn--primary">Guardar valuación</button>
  </footer>`;
}

function renderOperationDrawer(): string {
  const priceHint = escapeHtml(demoInstrumentOptions[0]?.priceUnitLabel ?? '');

  return `<header class="drawer-head">
    <div>
      <h2 id="drawer-title" class="drawer-title">Nueva operación</h2>
      <p class="drawer-sub">Vista previa de la operación.</p>
    </div>
    <button type="button" class="icon-btn" data-action="close-drawer" aria-label="Cerrar">${icons.close}</button>
  </header>
  <form id="operation-form" class="drawer-body" autocomplete="off" novalidate>
    <fieldset class="field field--wide">
      <legend class="field-label">Tipo</legend>
      <div class="segmented">${segRadio('buy', 'Compra', true)}${segRadio('sell', 'Venta', false)}</div>
    </fieldset>
    <div class="field field--wide">
      <label for="op-instrument">Instrumento</label>
      <select class="input" id="op-instrument" name="instrument">
        ${demoInstrumentOptions
          .map(
            (option) =>
              `<option value="${escapeHtml(option.id)}">${escapeHtml(option.label)}</option>`,
          )
          .join('')}
      </select>
    </div>
    <div class="field">
      <label for="op-platform">Plataforma</label>
      <select class="input" id="op-platform" name="platform">
        <option value="IOL">IOL</option>
        <option value="Bull">Bull</option>
        <option value="Balanz">Balanz</option>
      </select>
    </div>
    <div class="field">
      <label for="op-date">Fecha</label>
      <input class="input" id="op-date" name="date" type="date" value="${DEMO_AS_OF}" />
    </div>
    <div class="field">
      <label for="op-quantity">Cantidad</label>
      <input class="input" id="op-quantity" name="quantity" inputmode="decimal" placeholder="0" />
    </div>
    <div class="field">
      <label for="op-price">Precio</label>
      <input class="input" id="op-price" name="price" inputmode="decimal" placeholder="0" />
      <p class="field-hint" data-price-hint>${priceHint}</p>
    </div>
    <div class="field">
      <label for="op-currency">Moneda</label>
      <select class="input" id="op-currency" name="currency">
        <option value="ARS" selected>ARS</option>
        <option value="USD">USD</option>
      </select>
    </div>
    <div class="field" data-fx-field>
      <label for="op-fx">FX ARS/USD</label>
      <input class="input" id="op-fx" name="fx" inputmode="decimal" value="1570" />
      <p class="field-hint">ARS por 1 USD</p>
    </div>
    <div class="field">
      <label for="op-fees">Comisiones</label>
      <input class="input" id="op-fees" name="fees" inputmode="decimal" placeholder="0,00" />
      <p class="field-hint">El resumen muestra comisiones y total en USD.</p>
    </div>
    <div class="field field--wide">
      <label for="op-notes">Notas</label>
      <textarea class="input" id="op-notes" name="notes" rows="2" placeholder="Opcional"></textarea>
    </div>
    <div class="operation-preview" data-operation-preview>${renderPreviewHint()}</div>
  </form>
  <footer class="drawer-foot">
    <p class="drawer-note" id="op-save-note">La demo no guarda operaciones.</p>
    <button type="button" class="btn btn--primary" data-action="create-file" aria-describedby="op-save-note">Crear mi cartera</button>
  </footer>`;
}

function themeOption(theme: Theme, label: string, current: Theme): string {
  return `<button type="button" class="seg" role="radio" aria-checked="${theme === current}" data-action="set-theme" data-theme-option="${theme}">${label}</button>`;
}

export const CREATE_PROTECT_HINT = 'El archivo se cifra con AES-256-GCM.';
export const CREATE_PLAIN_HINT =
  'Sin passphrase, cualquiera que tenga el archivo puede leer tu cartera. Podés agregarla después en Ajustes.';

function renderProtectionSection(state: UiState): string {
  const disabled = state.busy ? ' disabled' : '';

  if (state.sessionProtected) {
    const armed = state.removePassphraseArmed;
    return `<section class="settings-section" data-protection="protected">
      <h3>Protección del archivo</h3>
      <p class="field-hint">El archivo se cifra con tu passphrase al guardar.</p>
      <button type="button" class="btn btn--danger btn--block" data-action="remove-passphrase"${disabled}>${
        armed ? 'Confirmar: quitar passphrase' : 'Quitar passphrase'
      }</button>
      ${
        armed
          ? '<p class="field-hint field-hint--warning" role="alert">Al guardar, el archivo quedará sin cifrar y cualquiera que lo tenga podrá leerlo. Tocá de nuevo para confirmar.</p>'
          : ''
      }
    </section>`;
  }

  const error = state.protectError;
  const message = (field: ProtectField): string =>
    error?.field === field ? escapeHtml(error.message) : '';
  const invalid = (field: ProtectField): string =>
    error?.field === field ? 'true' : 'false';

  return `<section class="settings-section" data-protection="plain">
    <h3>Protección del archivo</h3>
    <p class="field-hint field-hint--warning">Sin passphrase, cualquiera que tenga el archivo puede leer tu cartera.</p>
    <form id="protect-form" autocomplete="off" novalidate>
      <div class="field settings-field">
        <div class="label-row"><label for="protect-passphrase">Passphrase</label><button type="button" class="link-btn" data-action="toggle-passphrase" aria-label="Mostrar la passphrase"${disabled}>Mostrar</button></div>
        <input class="input" id="protect-passphrase" name="passphrase" type="password" maxlength="1024" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="protect-passphrase-error" aria-invalid="${invalid('passphrase')}"${disabled} />
        <p class="field-error" id="protect-passphrase-error" role="alert">${message('passphrase')}</p>
      </div>
      <div class="field settings-field">
        <label for="protect-passphrase-confirm">Repetir passphrase</label>
        <input class="input" id="protect-passphrase-confirm" name="passphraseConfirm" type="password" maxlength="1024" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="protect-passphrase-confirm-error" aria-invalid="${invalid('passphraseConfirm')}"${disabled} />
        <p class="field-error" id="protect-passphrase-confirm-error" role="alert">${message('passphraseConfirm')}</p>
      </div>
      <button type="submit" class="btn btn--secondary btn--block"${disabled}>Proteger con passphrase</button>
    </form>
  </section>`;
}

function renderSettingsDrawer(state: UiState): string {
  const disabled = state.busy ? ' disabled' : '';

  return `<header class="drawer-head">
    <div>
      <h2 id="drawer-title" class="drawer-title">Ajustes</h2>
      <p class="drawer-sub">Preferencias de la interfaz.</p>
    </div>
    <button type="button" class="icon-btn" data-action="close-drawer" aria-label="Cerrar"${disabled}>${icons.close}</button>
  </header>
  <div class="drawer-body">
    <section class="settings-section">
      <h3>Apariencia</h3>
      <div class="segmented" role="radiogroup" aria-label="Tema">
        ${themeOption('light', 'Claro', state.theme)}
        ${themeOption('dark', 'Oscuro', state.theme)}
        ${themeOption('system', 'Sistema', state.theme)}
      </div>
    </section>
    <section class="settings-section">
      <h3>Visualización</h3>
      <div class="field">
        <label for="setting-stale">Días para marcar un precio vencido</label>
        <input class="input" id="setting-stale" name="stalePriceDays" data-setting-stale type="number" min="1" max="365" value="${state.dashboard?.stalePriceDays ?? 7}"${state.view === 'real' ? '' : ' disabled'} />
        <p class="field-hint">Los precios más viejos se muestran con la fecha en la tabla.</p>
      </div>
    </section>
    <section class="settings-section">
      <h3>Archivo</h3>
      <div class="settings-row"><span>Nombre</span><strong>${escapeHtml(state.selectedFileName ?? 'Sin cartera')}</strong></div>
      <div class="settings-row"><span>Valuación</span><strong>${state.dashboard === null ? '—' : formatDate(state.dashboard.asOf)}</strong></div>
      <div class="settings-row"><span>Cifrado</span><strong data-encryption-status>${
        state.protectionPending === 'protect'
          ? 'Se cifrará al guardar'
          : state.protectionPending === 'remove'
            ? 'Quedará sin cifrar al guardar'
            : state.view === 'real' && !state.sessionProtected
              ? 'Sin cifrar'
              : 'AES-256-GCM'
      }</strong></div>
      <p class="field-hint">${
        state.view === 'real' && !state.sessionProtected
          ? 'Sin passphrase, cualquiera que tenga el archivo puede leer tu cartera.'
          : 'La passphrase no se guarda y no se puede recuperar.'
      }</p>
      <div data-export>
        <button type="button" class="btn btn--secondary btn--block" data-action="export-csv" aria-describedby="export-csv-hint"${
          state.view === 'real' && !state.busy ? '' : ' disabled'
        }>Exportar CSV</button>
        <p class="field-hint" id="export-csv-hint">${
          state.view === 'demo'
            ? 'No disponible en la demo.'
            : 'Operaciones y cobros para Excel. El CSV no está cifrado: cualquiera que lo tenga puede leerlo.'
        }</p>
      </div>
      <button type="button" class="btn btn--secondary btn--block" data-action="close-file"${disabled}>Cerrar cartera</button>
    </section>
    ${state.view === 'real' ? renderProtectionSection(state) : ''}
    <section class="settings-section">
      <h3>Acerca de</h3>
      <p class="about-line">Cartera 0.1.0</p>
      <p class="about-line">Motor local</p>
      <p class="about-line">Sin telemetría</p>
    </section>
  </div>
  <footer class="drawer-foot">
    <p class="drawer-note">El archivo se escribe solo cuando guardás.</p>
    <button type="button" class="btn btn--primary" data-action="close-drawer"${disabled}>Cerrar</button>
  </footer>`;
}

function renderOperationRow(row: OperationLedgerRow, disabled = ''): string {
  const sideLabel = row.side === 'buy' ? 'Compra' : 'Venta';
  const sign = row.side === 'buy' ? '+' : '−';

  return `<tr role="row">
    <td role="cell" data-label="Instrumento">
      <span class="ticker">${escapeHtml(row.ticker)}</span>
      <span class="cell-sub">${escapeHtml(row.name)}</span>
    </td>
    <td role="cell" data-label="Plataforma">${escapeHtml(row.platform)}</td>
    <td role="cell" data-label="Fecha">${formatDate(row.date)}</td>
    <td role="cell" class="num" data-label="Cantidad"><span class="cell-stack"><span class="cell-main">${sign}${formatQuantity(
      row.quantity,
    )}</span><span class="cell-sub">${sideLabel}</span></span></td>
    <td role="cell" class="num" data-label="Precio">${formatPrice(row.currency, row.price)}</td>
    <td role="cell" class="num" data-label="Acciones">
      <button type="button" class="btn btn--quiet" data-action="edit-operation" data-lot="${escapeHtml(
        row.id,
      )}"${disabled}>Editar</button>
      <button type="button" class="btn btn--quiet btn--danger" data-action="delete-operation" data-lot="${escapeHtml(
        row.id,
      )}"${disabled}>Eliminar</button>
    </td>
  </tr>`;
}

export function renderDrawer(state: UiState, today: string): string {
  if (!state.drawer) return '';

  return `<div class="drawer-backdrop" data-drawer-backdrop>
    <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" tabindex="-1">
      ${
        state.drawer === 'unlock'
          ? renderUnlockDrawer(state)
          : state.drawer === 'create'
            ? renderCreateDrawer(state)
            : state.drawer === 'operation'
              ? state.view === 'real'
                ? state.operationCatalog === null
                  ? ''
                  : renderRealOperationDrawer(
                      state.operationCatalog,
                      today,
                      state.operationDraft,
                    )
                : renderOperationDrawer()
              : state.drawer === 'payout'
                ? state.operationCatalog === null || state.payoutCatalog === null
                  ? ''
                  : renderPayoutDrawer(
                      state.payoutCatalog,
                      state.operationCatalog,
                      today,
                      state.payoutDraft,
                    )
              : state.drawer === 'valuation'
                ? state.valuationDraft === null
                  ? ''
                  : renderValuationDrawer(state.valuationDraft, today)
                : renderSettingsDrawer(state)
      }
    </aside>
  </div>`;
}

export function renderPreviewHint(): string {
  return '<p class="preview-hint">Completá cantidad y precio para ver el cálculo.</p>';
}
