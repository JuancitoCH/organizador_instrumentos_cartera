// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { renderApp } from '../src/presentation/app';
import { demoDashboard } from '../src/presentation/demo';
import { createState } from '../src/presentation/state';

const TODAY = '2026-12-23';

function render(view: 'empty' | 'demo'): HTMLElement {
  const state = createState('light');
  state.view = view;
  state.dashboard = view === 'demo' ? demoDashboard : null;
  const host = document.createElement('div');
  host.innerHTML = renderApp(state, TODAY);
  return host;
}

describe('start screen', () => {
  it('is a welcome with the three entry actions and no ghost table or rail', () => {
    const host = render('empty');

    expect(host.querySelector('.welcome-title')?.textContent).not.toBe('');
    expect(host.querySelector('table')).toBeNull();
    expect(host.querySelector('.summary')).toBeNull();
    expect(host.querySelector('.rail')).toBeNull();

    const actions = [...host.querySelectorAll('[data-tour="start"] button')];
    expect(actions.map((button) => button.getAttribute('data-action'))).toEqual([
      'create-file',
      'open-file',
      'show-demo',
    ]);
    expect(actions[0]?.className).toContain('btn--primary');
  });
});

describe('holdings table', () => {
  it('keeps explicit table roles and labels for the card layout', () => {
    const table = render('demo').querySelector('table.holdings--positions')!;

    expect(table.getAttribute('role')).toBe('table');
    expect(table.querySelectorAll('[role="columnheader"]')).toHaveLength(9);
    for (const row of table.querySelectorAll('tbody tr')) {
      expect(row.getAttribute('role')).toBe('row');
      const cells = [...row.children];
      expect(cells).toHaveLength(9);
      for (const cell of cells) {
        expect(cell.getAttribute('role')).toBe('cell');
        expect(cell.getAttribute('data-label')).not.toBeNull();
      }
    }
  });
});
