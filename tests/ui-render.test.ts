// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountApp, renderApp, type AppHandle } from '../src/presentation/app';
import { createState } from '../src/presentation/state';

let root: HTMLElement;
let handle: AppHandle | null = null;

function clickAction(action: string): void {
  const element = root.querySelector<HTMLElement>(`[data-action="${action}"]`);
  expect(element).not.toBeNull();
  element?.click();
}

function pressEscape(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app') as HTMLElement;
  window.localStorage.clear();
  handle = mountApp(root, { today: '2026-10-28' });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  window.localStorage.clear();
});

describe('ui shell mount', () => {
  it('renders the empty state with a create CTA and file actions', () => {
    expect(root.textContent).toContain('Tu cartera, clara y en tu equipo');
    expect(root.textContent).toContain('Creá una cartera nueva');
    expect(root.textContent).not.toContain('cargá una operación');
    expect(root.textContent).toContain('Sin archivo');
    expect(root.textContent).toContain('Rendimiento');

    const create = root.querySelector<HTMLButtonElement>('[data-action="create-file"]');
    expect(create?.textContent).toBe('Crear cartera');
    expect(create?.className).toContain('btn--primary');
    expect(
      root.querySelector<HTMLButtonElement>('.empty-actions [data-action="open-file"]')
        ?.textContent,
    ).toBe('Abrir cartera');
    expect(
      root.querySelector<HTMLButtonElement>('.empty-actions [data-action="show-demo"]')
        ?.textContent,
    ).toBe('Ver demo');
    expect(root.querySelector<HTMLInputElement>('[data-file-input]')?.accept).toContain(
      '.cartera',
    );
    expect(root.querySelector('[data-action="save-file"]')).toBeNull();
    expect(root.querySelector('[data-action="open-operation"]')).toBeNull();
  });

  it('switches to the demo ledger and back to the empty state', () => {
    clickAction('show-demo');

    expect(root.textContent).toContain('Demo');
    expect(root.textContent).toContain('AAPL');
    expect(root.textContent).toContain('AL30');
    expect(root.textContent).toContain('91,9 %');
    expect(root.textContent).toContain('USD 15.350,53');
    expect(root.querySelectorAll('.type-chip')).toHaveLength(5);
    expect(root.querySelector('.type-chip')?.textContent).toBe('CEDEAR');

    clickAction('show-empty');
    expect(root.textContent).toContain('Tu cartera, clara y en tu equipo');
  });

  it('opens the create drawer, focuses the file name, and closes with Escape', () => {
    clickAction('create-file');

    const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Crear cartera');
    const fileName = root.querySelector<HTMLInputElement>('[name="fileName"]');
    expect(fileName?.value).toBe('mi-cartera');
    expect(document.activeElement).toBe(fileName);

    pressEscape();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(
      root.querySelector('[data-action="create-file"]'),
    );
  });

  it('prevents an implicit create submit from reloading or creating a session', () => {
    clickAction('create-file');
    const form = root.querySelector<HTMLFormElement>('#create-form');
    expect(form).not.toBeNull();

    const event = new Event('submit', { bubbles: true, cancelable: true });
    form?.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(root.querySelector('#create-passphrase-error')?.textContent).toBe(
      'La passphrase debe tener al menos 8 caracteres.',
    );
    expect(handle?.getState().view).toBe('empty');
    expect(handle?.getState().drawer).toBe('create');
  });

  it('opens the demo operation drawer and closes it with Escape', () => {
    clickAction('show-demo');
    clickAction('open-operation');

    const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.textContent).toContain('Nueva operación');
    expect(dialog?.textContent).toContain('La demo no guarda operaciones.');
    const create = dialog?.querySelector<HTMLButtonElement>('.drawer-foot button');
    expect(create?.dataset.action).toBe('create-file');
    expect(create?.getAttribute('aria-describedby')).toBe('op-save-note');

    pressEscape();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('guards the operation action in the empty state', () => {
    // The button is not offered there; the handler still has to hold.
    const stray = document.createElement('button');
    stray.dataset.action = 'open-operation';
    root.append(stray);
    stray.click();

    expect(root.querySelector('#operation-form')).toBeNull();
    expect(root.querySelector('#real-operation-form')).toBeNull();
    expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
      'Primero creá o abrí una cartera.',
    );
  });

  it('opens settings, persists the theme and closes with Escape', () => {
    clickAction('open-settings');
    expect(root.querySelector('[role="dialog"]')?.textContent).toContain('Ajustes');

    root.querySelector<HTMLElement>('[data-theme-option="dark"]')?.click();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem('cartera.theme')).toBe('dark');
    expect(root.querySelector('[role="dialog"]')).not.toBeNull();

    pressEscape();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps input focus while updating the operation preview', () => {
    clickAction('show-demo');
    clickAction('open-operation');

    const quantity = root.querySelector<HTMLInputElement>('#op-quantity');
    const price = root.querySelector<HTMLInputElement>('#op-price');
    expect(quantity).not.toBeNull();
    expect(price).not.toBeNull();

    quantity?.focus();
    if (quantity) {
      quantity.value = '120';
      quantity.dispatchEvent(new Event('input', { bubbles: true }));
    }

    expect(document.activeElement).toBe(quantity);

    if (price) {
      price.focus();
      price.value = '28560';
      price.dispatchEvent(new Event('input', { bubbles: true }));
    }

    expect(document.activeElement).toBe(price);
    expect(root.querySelector('[data-operation-preview]')?.textContent).toContain('USD 2.182,93');
    expect(root.querySelector('[data-price-hint]')?.textContent).toBe('por CEDEAR');
  });

  it('escapes a selected file name instead of injecting markup', () => {
    const state = {
      ...createState('light'),
      selectedFileName: '<img src=x onerror=alert(1)>.cartera',
    };
    const html = renderApp(state, '2026-10-28');

    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x');
    expect(html).toContain('&gt;.cartera');
  });

  it('prevents an implicit form submit from reloading the shell', () => {
    clickAction('show-demo');
    clickAction('open-operation');
    const form = root.querySelector<HTMLFormElement>('#operation-form');
    expect(form).not.toBeNull();

    const event = new Event('submit', { bubbles: true, cancelable: true });
    form?.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    const toast = root.querySelector<HTMLElement>('[data-toast]');
    expect(toast?.textContent).toContain(
      'La demo no guarda operaciones.',
    );
    expect(toast?.classList.contains('is-visible')).toBe(true);
  });

  it('validates fees without replacing the operation form', () => {
    clickAction('show-demo');
    clickAction('open-operation');
    const form = root.querySelector<HTMLFormElement>('#operation-form');
    const quantity = root.querySelector<HTMLInputElement>('#op-quantity');
    const price = root.querySelector<HTMLInputElement>('#op-price');
    const fees = root.querySelector<HTMLInputElement>('#op-fees');
    const preview = root.querySelector<HTMLElement>('[data-operation-preview]');

    expect(form).not.toBeNull();
    expect(quantity).not.toBeNull();
    expect(price).not.toBeNull();
    expect(fees).not.toBeNull();
    expect(preview).not.toBeNull();

    if (quantity) {
      quantity.value = '120';
      quantity.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (price) {
      price.value = '28560';
      price.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (fees) {
      fees.value = 'abc';
      fees.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(preview?.textContent).toContain('Las comisiones deben ser un número válido.');

    if (fees) {
      fees.value = '-1';
      fees.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(preview?.textContent).toContain('Las comisiones no pueden ser negativas.');

    if (fees) {
      fees.value = '10';
      fees.dispatchEvent(new Event('input', { bubbles: true }));
    }
    expect(preview?.textContent).toContain('USD');
    expect(root.querySelector<HTMLFormElement>('#operation-form')).toBe(form);
  });

  it('does not use the network', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    clickAction('show-demo');
    clickAction('refresh-market');
    clickAction('open-settings');
    pressEscape();

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
