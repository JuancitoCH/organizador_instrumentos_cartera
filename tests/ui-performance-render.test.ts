// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computePerformance } from '../src/domain/twr';
import type { Snapshot } from '../src/domain/types';
import { mountApp, type AppHandle } from '../src/presentation/app';
import { createState } from '../src/presentation/state';
import type { Dashboard } from '../src/application/queries/dashboard';
import { demoDashboard } from '../src/presentation/demo';
import { renderLedger } from '../src/presentation/views';

let root: HTMLElement;
let handle: AppHandle | null = null;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app') as HTMLElement;
  window.localStorage.clear();
  handle = mountApp(root, { today: '2026-10-28' });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  document.body.innerHTML = '';
  window.localStorage.clear();
});

function $<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = root.querySelector<T>(selector);
  if (element === null) throw new Error(`missing ${selector}`);
  return element;
}

function press(element: Element, key: string): void {
  element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

function openDemoPerformance(): void {
  $('[data-action="show-demo"]').click();
  $('#ledger-tab-performance').click();
}

describe('ledger tabs', () => {
  it('has no tabs in the empty view', () => {
    expect(root.querySelector('[role="tablist"]')).toBeNull();
  });

  it('switches panels keeping focus on the activated tab', () => {
    $('[data-action="show-demo"]').click();
    const holdingsTab = $('#ledger-tab-holdings');
    expect(holdingsTab.getAttribute('aria-selected')).toBe('true');
    expect($('#ledger-panel-performance').hidden).toBe(true);

    $('#ledger-tab-performance').focus();
    $('#ledger-tab-performance').click();

    expect(document.activeElement?.id).toBe('ledger-tab-performance');
    expect($('#ledger-tab-performance').getAttribute('aria-selected')).toBe('true');
    expect($('#ledger-tab-performance').tabIndex).toBe(0);
    expect($('#ledger-tab-holdings').tabIndex).toBe(-1);
    expect($('#ledger-panel-performance').hidden).toBe(false);
    expect($('#ledger-panel-holdings').hidden).toBe(true);
    expect(root.querySelector('table.holdings')).toBeNull();
    expect(root.querySelector('#ledger-title')).not.toBeNull();
    expect(root.querySelector('[data-tour="valuation"]')).not.toBeNull();
  });

  it('moves between tabs with arrows, Home and End', () => {
    $('[data-action="show-demo"]').click();
    for (const [key, expected] of [
      ['ArrowRight', 'performance'],
      ['ArrowRight', 'holdings'],
      ['ArrowLeft', 'performance'],
      ['Home', 'holdings'],
      ['End', 'performance'],
    ] as const) {
      press($('[role="tab"][aria-selected="true"]'), key);
      expect(document.activeElement?.id).toBe(`ledger-tab-${expected}`);
      expect(handle?.getState().ledgerTab).toBe(expected);
    }
  });

  it('goes back to Tenencias when the view changes', () => {
    openDemoPerformance();
    $('[data-action="show-empty"]').click();
    $('[data-action="show-demo"]').click();

    expect(handle?.getState().ledgerTab).toBe('holdings');
    expect(handle?.getState().performanceRange).toBe('all');
  });
});

describe('performance panel', () => {
  it('renders every block for the demo', () => {
    openDemoPerformance();
    const panel = $('#ledger-panel-performance');

    for (const text of [
      'Rendimiento del período',
      'Ganancia del período',
      'Cambio del día',
      'Valor y capital invertido',
      'Ver datos',
      'Qué sumó y qué restó',
      'Resultado acumulado',
      'Ganado o perdido en ventas',
      'Sin vender, al último precio cargado',
      'Composición',
      'Efectivo (sin plataforma)',
      'moneda en que cotiza',
    ]) {
      expect(panel.textContent).toContain(text);
    }
    expect(panel.querySelector('svg')).not.toBeNull();
    expect(panel.querySelectorAll('[data-perf-table] tbody tr').length).toBeGreaterThanOrEqual(90);
    expect(root.textContent).not.toContain('TWR');
    expect(root.textContent).toContain('desde');
  });

  it('changes the range keeping focus on the chosen radio', () => {
    openDemoPerformance();
    const rows = () => root.querySelectorAll('[data-perf-table] tbody tr').length;
    const all = rows();
    const radio = $<HTMLInputElement>('input[name="performance-range"][value="1m"]');
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));

    expect(handle?.getState().performanceRange).toBe('1m');
    expect(rows()).toBeLessThan(all);
    expect((document.activeElement as HTMLInputElement).value).toBe('1m');
  });

  it('walks the chart with the keyboard', () => {
    openDemoPerformance();
    const chart = $('[data-perf-chart]');
    const tooltip = $('[data-perf-tooltip]');
    const last = Number(chart.getAttribute('aria-valuemax'));
    expect(tooltip.hidden).toBe(true);

    press(chart, 'Home');
    expect(tooltip.hidden).toBe(false);
    expect(chart.getAttribute('aria-valuenow')).toBe('0');
    expect(tooltip.textContent).toContain('Capital invertido');

    press(chart, 'ArrowRight');
    expect(chart.getAttribute('aria-valuenow')).toBe('1');
    press(chart, 'ArrowLeft');
    press(chart, 'ArrowLeft');
    expect(chart.getAttribute('aria-valuenow')).toBe('0');
    press(chart, 'End');
    expect(chart.getAttribute('aria-valuenow')).toBe(String(last));
    expect(chart.getAttribute('aria-valuetext')).toContain('28 OCT 2026');
    expect($('[data-tip="date"]').textContent).toBe('28 OCT 2026');

    press(chart, 'Escape');
    expect(tooltip.hidden).toBe(true);
  });

  it('explains the empty state in a session without history', () => {
    $('[data-action="create-file"]').click();
    const protect = $<HTMLInputElement>('[name="protect"]');
    protect.checked = false;
    protect.dispatchEvent(new Event('change', { bubbles: true }));
    $<HTMLFormElement>('#create-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    $('#ledger-tab-performance').click();

    const panel = $('#ledger-panel-performance');
    expect(panel.textContent).toContain('segundo día');
    expect(panel.querySelector('svg')).toBeNull();
    expect(panel.querySelector('input[name="performance-range"]')).toBeNull();
    expect(panel.querySelector('[data-action="refresh-market"]')).not.toBeNull();
    expect(panel.textContent).toContain('Resultado acumulado');
  });

  it('escapes a malicious ticker and name', () => {
    const attack = '<img src=x onerror="alert(1)">';
    const snapshots = ['2026-10-27', '2026-10-28'].map((date): Snapshot => ({
      date,
      totalValueUsd: '1',
      totalCostUsd: '1',
      realizedPnlUsd: '0',
      unrealizedPnlUsd: '0',
      twr: '0',
      fxByPlatform: {},
      positions: [
        {
          instrumentId: 'evil',
          platformId: 'p',
          quantity: '1',
          priceNative: '1',
          currency: 'USD',
          valueUsd: '1',
          costUsd: '1',
          weightPct: '100',
          unrealizedPnlUsd: '0',
          daysHeld: '0',
        },
      ],
    }));
    const dashboard: Dashboard = {
      ...demoDashboard,
      source: 'real',
      holdings: demoDashboard.holdings.map((holding) => ({ ...holding, platform: attack })),
      performance: {
        points: computePerformance(snapshots, []),
        snapshots,
        trades: [],
        instrumentNames: { evil: { ticker: attack, name: attack } },
      },
    };
    const state = { ...createState(), view: 'real' as const, dashboard, ledgerTab: 'performance' as const };
    const host = document.createElement('div');
    host.innerHTML = renderLedger(state);

    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain(attack);
  });
});
