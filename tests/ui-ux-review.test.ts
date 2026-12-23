// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyOperation, type OperationInput } from '../src/application/use-cases/operations';
import { applyValuation } from '../src/application/use-cases/valuation';
import {
  createEmptyCartera,
  serializePlainCartera,
  type CarteraDocument,
} from '../src/infrastructure/persistence/cartera-file';
import { mountApp, type AppHandle } from '../src/presentation/app';

const TODAY = '2027-01-09';
const at = (today: string) => ({ today, now: `${today}T12:00:00.000Z` });
const OP = '#real-operation-form';

let root: HTMLElement;
let handle: AppHandle | null = null;
let confirm: ReturnType<typeof vi.fn<(message?: string) => boolean>>;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app') as HTMLElement;
  window.localStorage.clear();
  confirm = vi.fn<(message?: string) => boolean>(() => false);
  window.confirm = confirm;
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  handle = mountApp(root, { today: TODAY });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

type Row = { ticker: string; platform?: string; quantity?: string; price?: string; currency?: 'ARS' | 'USD' };

function portfolio(rows: Row[], cashUsd = '0'): CarteraDocument {
  let source = applyValuation(
    createEmptyCartera('2027-01-02T12:00:00.000Z'),
    { date: '2027-01-05', prices: {}, fxRates: {}, globalFx: '1500', cashUsd },
    at('2027-01-05'),
  ).document;
  for (const { ticker, platform: name = 'IOL', quantity = '10', price = '3000', currency = 'ARS' } of rows) {
    const platform = source.platforms.find((item) => item.name === name);
    const instrument = source.instruments.find((item) => item.ticker === ticker);
    const input: OperationInput = {
      kind: 'buy',
      platform: platform ? { kind: 'existing', id: platform.id } : { kind: 'new', name },
      instrument: instrument
        ? { kind: 'existing', id: instrument.id }
        : { kind: 'new', ticker, name: ticker, type: 'cedear', currency, quoteBasis: 'per_unit' },
      date: '2027-01-05',
      quantity,
      price,
      ...(currency === 'ARS' ? { fx: '1500' } : {}),
      movesCash: false,
    };
    source = applyOperation(source, input, at('2027-01-05')).document;
  }
  return source;
}

async function open(source: CarteraDocument): Promise<void> {
  const text = serializePlainCartera(source);
  const input = root.querySelector<HTMLInputElement>('[data-file-input]')!;
  Object.defineProperty(input, 'files', {
    value: [{ name: 'a.cartera', size: text.length, text: async () => text }],
    configurable: true,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(handle?.getState().view).toBe('real'));
}

function $<T extends HTMLElement = HTMLInputElement>(selector: string): T {
  const element = root.querySelector<T>(selector);
  expect(element, selector).not.toBeNull();
  return element as T;
}
const click = (selector: string): void => $<HTMLElement>(selector).click();
const has = (selector: string): boolean => root.querySelector(selector) !== null;
const value = (name: string, form = OP): string => $(`${form} [name="${name}"]`).value;
function type(name: string, text: string, form = OP): void {
  const field = $(`${form} [name="${name}"]`);
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
function choose(name: string, label: string): void {
  const select = $<HTMLSelectElement>(`${OP} [name="${name}"]`);
  const option = [...select.options].find((item) => item.textContent!.includes(label));
  expect(option, label).toBeDefined();
  select.value = option!.value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}
function submit(form: string): void {
  $<HTMLFormElement>(form).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}
const escape = (): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
};

/** Data912 answers released by the test, so it can act while they are in flight. */
function market(prices: Record<string, string>, mep = '1600'): { release: () => void } {
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      await gate;
      const body = url.endsWith('/live/mep')
        ? [{ ticker: 'AL30', close: mep }]
        : url.endsWith('/live/ccl')
          ? [{ ticker_usa: 'AAPL', ticker_ar: 'AAPL', CCL_close: '1650' }]
          : Object.entries(prices).map(([symbol, c]) => ({ symbol, c }));
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return { release: () => release() };
}
const settled = (): Promise<void> =>
  vi.waitFor(() => expect(handle?.getState().market.status).toBe('success'));

describe('typed numbers', () => {
  it('reads dots as thousands and keeps three decimals through an edit', async () => {
    await open(portfolio([{ ticker: 'AAPL', quantity: '26,804', price: '1234,567' }]));
    click('[data-action="edit-operation"]');
    expect(value('quantity')).toBe('26,804');
    expect(value('price')).toBe('1234,567');
    submit(OP);
    await vi.waitFor(() => expect(handle?.getState().drawer).toBeNull());
    const holding = handle!.getState().dashboard!.holdings[0]!;
    expect(holding.quantity.toString()).toBe('26.804');

    click('[data-action="edit-operation"]');
    type('price', '28.560');
    submit(OP);
    await vi.waitFor(() => expect(handle?.getState().drawer).toBeNull());
    expect(handle!.getState().operationLedger![0]!.price.toString()).toBe('28560');
  });
});

describe('refreshing with a form open', () => {
  it('keeps what was typed in the operation form', async () => {
    await open(portfolio([{ ticker: 'AAPL' }]));
    const { release } = market({ AAPL: '4000' });
    click('[data-action="refresh-market"]');
    click('[data-action="open-operation"]');
    type('quantity', '7');
    const form = $(OP);
    release();
    await settled();
    expect($(OP)).toBe(form);
    expect(value('quantity')).toBe('7');
    expect($<HTMLElement>('.holdings--positions').textContent).toContain('4.000');
  });

  it('updates only the valuation fields nobody edited', async () => {
    await open(portfolio([{ ticker: 'AAPL' }, { ticker: 'KO' }]));
    const { release } = market({ AAPL: '4000', KO: '5000' });
    click('[data-action="refresh-market"]');
    click('[data-action="open-valuation"]');
    const prices = [...root.querySelectorAll<HTMLInputElement>('#valuation-form input[name]')].filter(
      (input) => input.value === '3000',
    );
    expect(prices).toHaveLength(2);
    prices[0]!.value = '3333';
    prices[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    release();
    await settled();
    expect(prices[0]!.value).toBe('3333');
    expect(['4000', '5000']).toContain(prices[1]!.value);
    expect(value('globalFx', '#valuation-form')).toBe('1600');
  });
});

describe('switching instrument', () => {
  it('inherits neither the mark nor the dollar of the previous one', async () => {
    await open(portfolio([{ ticker: 'AAPL' }, { ticker: 'KO', platform: 'Balanz' }]));
    click('[data-action="open-operation"]');
    choose('instrument', 'AAPL');
    choose('platform', 'IOL');
    choose('instrument', 'KO');
    choose('platform', 'Balanz');
    expect(value('markPrice')).toBe('');
    expect(value('fx')).toBe('');
  });

  it('drops a fetched price, also when it arrives late', async () => {
    await open(portfolio([{ ticker: 'AAPL' }, { ticker: 'KO' }]));
    click('[data-action="open-operation"]');
    choose('instrument', 'AAPL');
    market({ AAPL: '4000', KO: '5000' }).release();
    click('[data-action="fetch-operation-price"]');
    await vi.waitFor(() => expect(value('price')).toBe('4000'));
    choose('instrument', 'KO');
    expect(value('price')).toBe('');

    const { release } = market({ AAPL: '4000', KO: '5000' });
    click('[data-action="fetch-operation-price"]');
    choose('instrument', 'AAPL');
    release();
    await vi.waitFor(() =>
      expect($<HTMLButtonElement>('[data-action="fetch-operation-price"]').disabled).toBe(false),
    );
    expect(value('price')).toBe('');
  });
});

describe('answers that arrive late', () => {
  it('never uses the MEP of today as the dollar of another day', async () => {
    await open(portfolio([{ ticker: 'AAPL' }]));
    click('[data-action="open-operation"]');
    choose('instrument', 'AAPL');
    market({ AAPL: '4000' }).release();
    click('[data-action="fetch-operation-price"]');
    await vi.waitFor(() => expect(value('fx')).toBe('1600'));
    type('date', '2027-01-06');
    expect(value('fx')).toBe('');

    type('price', '');
    click('[data-action="fetch-operation-price"]');
    await vi.waitFor(() => expect(value('price')).toBe('4000'));
    expect(value('fx')).toBe('');
    type('fx', '1580');
    type('date', '2027-01-07');
    expect(value('fx')).toBe('1580');
  });

  it('keeps a price typed while the quote was loading', async () => {
    await open(portfolio([{ ticker: 'AAPL' }]));
    click('[data-action="open-operation"]');
    choose('instrument', 'AAPL');
    const { release } = market({ AAPL: '4000' });
    const button = $<HTMLButtonElement>('[data-action="fetch-operation-price"]');
    button.click();
    type('price', '3.500');
    release();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(value('price')).toBe('3.500');
  });

  it('leaves the caret in the operations filter', async () => {
    await open(portfolio(['AAPL', 'KO', 'MSFT', 'AMZN', 'TSLA', 'MELI'].map((ticker) => ({ ticker }))));
    const { release } = market({ AAPL: '4000' });
    click('[data-action="refresh-market"]');
    const filter = $('[data-operations-filter]');
    filter.focus();
    filter.value = 'ko';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    const row = $('[data-operations-body] [data-action="edit-operation"]');
    filter.dispatchEvent(new Event('change', { bubbles: true }));
    expect(row.isConnected).toBe(true);
    release();
    await settled();
    expect(document.activeElement).toBe($('[data-operations-filter]'));
    expect($('[data-operations-filter]').value).toBe('ko');
  });

  it('does not claim a loaded price when the lookup failed', async () => {
    await open(portfolio([{ ticker: 'KO' }]));
    click('[data-action="open-operation"]');
    choose('instrument', 'KO');
    $(`${OP} [name="price"]`).dataset.autoTicker = 'KO';
    type('date', '2027-01-06');
    expect($<HTMLElement>('[data-price-status]').textContent).not.toContain('Precio de mercado cargado');
  });
});

describe('closing a form', () => {
  it('asks before dropping typed data, and not otherwise', async () => {
    await open(portfolio([{ ticker: 'AAPL' }]));
    for (const opener of ['open-operation', 'edit-operation', 'open-payout', 'open-valuation']) {
      click(`[data-action="${opener}"]`);
      escape();
      expect(handle?.getState().drawer, opener).toBeNull();
    }
    expect(confirm).not.toHaveBeenCalled();

    click('[data-action="open-operation"]');
    type('quantity', '7');
    escape();
    click('[data-action="close-drawer"]');
    click('[data-drawer-backdrop]');
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(value('quantity')).toBe('7');

    confirm.mockReturnValue(true);
    escape();
    expect(handle?.getState().drawer).toBeNull();
  });

  it('names the operation it is about to delete', async () => {
    await open(portfolio([{ ticker: 'AAPL' }]));
    click('[data-action="delete-operation"]');
    expect(confirm).toHaveBeenCalledWith('¿Eliminar la compra de 10 AAPL del 05 ENE 2027?');
    expect(handle?.getState().operationLedger).toHaveLength(1);
  });
});

describe('dates', () => {
  it('offers the online dollar only for an operation of today', async () => {
    await open(portfolio([{ ticker: 'AAPL' }]));
    click('[data-action="open-operation"]');
    const button = $<HTMLElement>('[data-action="fetch-operation-fx"]');
    expect(button.hidden).toBe(false);
    type('date', '2027-01-06');
    expect(button.hidden).toBe(true);
    type('date', TODAY);
    expect(button.hidden).toBe(false);
  });

  it('moves to the next day in a tab left open overnight', async () => {
    handle?.destroy();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2027, 0, 9, 23, 0) });
    handle = mountApp(root);
    await open(portfolio([{ ticker: 'AAPL' }]));
    vi.setSystemTime(new Date(2027, 0, 10, 8, 0));
    click('[data-action="open-operation"]');
    expect(value('date')).toBe('2027-01-10');
  });
});

describe('finding and reading data', () => {
  it('filters operations from six on, keeping the focus', async () => {
    const tickers = ['AAPL', 'KO', 'MSFT', 'AMZN', 'TSLA', 'MELI'];
    await open(portfolio(tickers.slice(1).map((ticker) => ({ ticker }))));
    expect(has('[data-operations-filter]')).toBe(false);

    await open(portfolio(tickers.map((ticker) => ({ ticker }))));
    const filter = $('[data-operations-filter]');
    const rows = (): string => $<HTMLElement>('[data-operations-body]').textContent!;
    filter.focus();
    filter.value = 'ko compra';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(rows()).toContain('KO');
    expect(rows()).not.toContain('AAPL');
    expect($<HTMLElement>('[data-operations-count]').textContent).toBe('1 de 6');
    expect(document.activeElement).toBe(filter);
    filter.value = 'nada de nada';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(rows()).toContain('Ninguna operación coincide con el filtro.');
  });

  it('shows pesos next to the dollars and the result over the cost', async () => {
    await open(portfolio([{ ticker: 'AAPL', quantity: '10', price: '3000' }]));
    const summary = $<HTMLElement>('.summary').textContent!.replace(/\s/g, ' ');
    expect(summary).toContain('≈ ARS 30.000');
    expect(summary).toContain('sobre el costo');
  });

  it('adds up one instrument held in two platforms', async () => {
    await open(portfolio([{ ticker: 'AAPL' }, { ticker: 'AAPL', platform: 'Balanz' }]));
    const legend = [...root.querySelectorAll('[data-composition] .legend-name')];
    expect(legend.map((item) => item.textContent)).toEqual(['AAPL']);
  });

  it('guides a blank portfolio, but not one that holds cash', async () => {
    await open(portfolio([]));
    expect($<HTMLElement>('.first-steps').textContent).toContain('Cargá tu primera operación');
    click('.first-steps [data-action="open-operation"]');
    expect(handle?.getState().drawer).toBe('operation');
    escape();
    await open(portfolio([], '1000'));
    expect(has('.first-steps')).toBe(false);
  });
});

describe('repainting', () => {
  it('animates what appears, never a repaint of the same screen', async () => {
    await open(portfolio([{ ticker: 'AAPL' }]));
    expect(root.dataset.entering).toBe('view');
    click('[data-action="open-operation"]');
    expect(root.dataset.entering).toBe('drawer');
    escape();
    expect(root.dataset.entering).toBe('');
  });
});

describe('saving and passphrases', () => {
  it('highlights the save button only while there are changes', async () => {
    await open(portfolio([{ ticker: 'AAPL' }]));
    expect($<HTMLElement>('[data-action="save-file"]').className).not.toContain('btn--unsaved');
    confirm.mockReturnValue(true);
    click('[data-action="delete-operation"]');
    expect($<HTMLElement>('[data-action="save-file"]').className).toContain('btn--unsaved');
  });

  it('shows the passphrase on request and keeps it when the check fails', () => {
    click('[data-action="create-file"]');
    const form = '#create-form';
    type('passphrase', 'una frase larga', form);
    type('passphraseConfirm', 'otra frase', form);
    const toggle = $<HTMLElement>(`${form} [data-action="toggle-passphrase"]`);
    toggle.click();
    expect($(`${form} [name="passphrase"]`).type).toBe('text');
    expect(toggle.getAttribute('aria-label')).toBe('Ocultar la passphrase');
    toggle.click();
    expect($(`${form} [name="passphraseConfirm"]`).type).toBe('password');

    submit(form);
    const confirmField = $(`${form} [name="passphraseConfirm"]`);
    expect(value('passphrase', form)).toBe('una frase larga');
    expect(confirmField.getAttribute('aria-invalid')).toBe('true');
    expect($<HTMLElement>(`#${confirmField.id}-error`).textContent).not.toBe('');
    type('passphraseConfirm', 'una frase larga', form);
    expect($<HTMLElement>(`#${confirmField.id}-error`).textContent).toBe('');
  });
});
