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

let root: HTMLElement;
let handle: AppHandle | null = null;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app') as HTMLElement;
  window.localStorage.clear();
  handle = mountApp(root, { today: TODAY });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function portfolio(extra: Array<[string, string, string]> = []): CarteraDocument {
  let document = applyValuation(
    createEmptyCartera('2027-01-02T12:00:00.000Z'),
    { date: '2027-01-05', prices: {}, fxRates: {}, globalFx: '1500', cashUsd: '1000' },
    at('2027-01-05'),
  ).document;
  const rows: Array<[string, string, string, 'bond' | 'stock_us']> = [
    ['MSFT', 'IOL', '10', 'stock_us'],
    ['AL30', 'IOL', '100', 'bond'],
    ...extra.map(([ticker, platform, quantity]) => [ticker, platform, quantity, 'stock_us'] as [string, string, string, 'stock_us']),
  ];
  for (const [ticker, platformName, quantity, type] of rows) {
    const platform = document.platforms.find((item) => item.name === platformName);
    const instrument = document.instruments.find((item) => item.ticker === ticker);
    const input: OperationInput = {
      kind: 'buy',
      platform: platform ? { kind: 'existing', id: platform.id } : { kind: 'new', name: platformName },
      instrument: instrument
        ? { kind: 'existing', id: instrument.id }
        : { kind: 'new', ticker, name: ticker, type, currency: 'USD', quoteBasis: 'per_unit' },
      date: '2027-01-02',
      quantity,
      price: '10',
      movesCash: false,
    };
    document = applyOperation(document, input, at('2027-01-05')).document;
  }
  return document;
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
const tickers = (): string[] =>
  [...root.querySelectorAll('.holdings--positions tbody .ticker')].map((item) => item.textContent!);
function change(element: HTMLInputElement | HTMLSelectElement, value?: string): void {
  if (value !== undefined) element.value = value;
  element.dispatchEvent(new Event('change', { bubbles: true }));
}
function say(phrase: string): void {
  click('[data-action="open-operation"]');
  $('#assistant-phrase').value = phrase;
  $<HTMLFormElement>('#assistant-form').dispatchEvent(
    new Event('submit', { bubbles: true, cancelable: true }),
  );
}

describe('sorting holdings', () => {
  it('toggles from the header and marks the column', async () => {
    await open(portfolio());
    expect(tickers()).toEqual(['MSFT', 'AL30']);
    const header = () => $<HTMLElement>('[data-sort="instrument"]').closest('th')!;
    expect(header().getAttribute('aria-sort')).toBe('none');
    click('[data-sort="instrument"]');
    expect(tickers()).toEqual(['AL30', 'MSFT']);
    expect(header().getAttribute('aria-sort')).toBe('ascending');
    expect(document.activeElement).toBe($('[data-sort="instrument"]'));
    click('[data-sort="instrument"]');
    expect(tickers()).toEqual(['MSFT', 'AL30']);
    expect(header().getAttribute('aria-sort')).toBe('descending');
    click('[data-sort="value"]');
    expect($<HTMLElement>('[data-sort="value"]').closest('th')!.getAttribute('aria-sort')).toBe('descending');
    expect(header().getAttribute('aria-sort')).toBe('none');
  });

  it('offers a labelled select for narrow screens, also in the demo', () => {
    click('[data-action="show-demo"]');
    const original = tickers();
    expect($<HTMLElement>('label[for="holdings-sort"]').textContent).toBe('Ordenar por');
    change($<HTMLSelectElement>('#holdings-sort'), 'instrument:asc');
    expect(tickers()).toEqual([...original].sort((a, b) => a.localeCompare(b)));
    expect(document.activeElement).toBe($('#holdings-sort'));
    change($<HTMLSelectElement>('#holdings-sort'), '');
    expect(tickers()).toEqual(original);
  });
});

describe('composition grouping', () => {
  const legend = (): string[] =>
    [...root.querySelectorAll('[data-composition] .legend-name')].map((item) => item.textContent!);
  const total = (): number =>
    [...root.querySelectorAll('[data-composition] .legend-pct')].reduce(
      (sum, item) => sum + Number(item.textContent!.replace('%', '').replace(',', '.').trim()),
      0,
    );
  const group = (value: string): void => {
    const radio = $(`[name="composition-group"][value="${value}"]`);
    radio.checked = true;
    change(radio);
    expect(document.activeElement).toBe($(`[name="composition-group"][value="${value}"]`));
  };

  it('regroups by type, platform and currency', async () => {
    await open(portfolio());
    expect(legend()).toEqual(['MSFT', 'AL30', 'Efectivo']);
    group('type');
    expect(legend()).toEqual(['Bono', 'Efectivo', 'Acción US']);
    expect(total()).toBeCloseTo(100, 6);
    group('platform');
    expect(legend()).toEqual(['IOL', 'Efectivo (sin plataforma)']);
    group('currency');
    expect(legend()).toEqual(['Dólares']);
    group('instrument');
    expect(legend()).toEqual(['MSFT', 'AL30', 'Efectivo']);
  });

  it('works in the demo', () => {
    click('[data-action="show-demo"]');
    group('currency');
    expect(legend().sort()).toEqual(['Dólares', 'Pesos']);
    expect(total()).toBeCloseTo(100, 6);
  });
});

describe('CSV export', () => {
  it('downloads the movements and says the file is not encrypted', async () => {
    await open(portfolio());
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((value: Blob) => {
      blob = value;
      return 'blob:x';
    });
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
    click('[data-action="open-settings"]');
    expect($<HTMLElement>('[data-export]').textContent).toContain('no está cifrado');
    click('[data-action="export-csv"]');
    expect(clicked).toEqual(['a-movimientos.csv']);
    expect(await blob!.text()).toContain('Compra;MSFT');
    expect($<HTMLElement>('[data-toast]').textContent).toContain('CSV exportado');
  });

  it('is disabled in the demo', () => {
    click('[data-action="show-demo"]');
    click('[data-action="open-settings"]');
    expect($<HTMLButtonElement>('[data-action="export-csv"]').disabled).toBe(true);
  });
});

describe('payouts by phrase', () => {
  const value = (name: string): string => $(`#real-payout-form [name="${name}"]`).value;
  const status = (): string => $<HTMLElement>('[data-payout-phrase-status]').textContent!;

  it('opens a pre-filled payout form without saving', async () => {
    await open(portfolio());
    say('amortización de AL30 80 usd ayer');
    expect(root.querySelector('#real-operation-form')).toBeNull();
    expect($<HTMLSelectElement>('#real-payout-form [name="holding"]').selectedOptions[0]!.textContent).toBe(
      'AL30 · IOL',
    );
    expect(value('amount')).toBe('80');
    expect(value('currency')).toBe('USD');
    expect($('#real-payout-form [name="kind"][value="amortization"]').checked).toBe(true);
    expect(value('date')).toBe('2027-01-08');
    expect(root.querySelector('[data-payouts]')).toBeNull();
    expect(status()).toContain('Revisá y guardá');
  });

  it('uses the defaults of the instrument for what was not said', async () => {
    await open(portfolio());
    say('cobré 25 de AL30');
    expect($('#real-payout-form [name="kind"][value="interest"]').checked).toBe(true);
    expect(value('currency')).toBe('USD');
    expect(value('date')).toBe(TODAY);
  });

  it('asks for the platform instead of choosing one', async () => {
    await open(portfolio([['MSFT', 'Balanz', '1']]));
    say('cobré 25 de MSFT');
    expect(value('holding')).toBe('');
    expect(status()).toContain('Falta: plataforma');
    $<HTMLFormElement>('#real-payout-form').dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    expect($<HTMLElement>('[data-payout-error="holding"]').textContent).toBe('Elegí la tenencia.');
  });

  it('asks for the amount', async () => {
    await open(portfolio());
    say('cobré dividendos de MSFT');
    expect(value('amount')).toBe('');
    expect(status()).toContain('Falta: importe');
    expect(document.activeElement).toBe($('#real-payout-form [name="amount"]'));
  });

  it('stays on the operation form when the instrument is not held', async () => {
    await open(portfolio());
    say('cobré 25 de AAPL');
    expect(root.querySelector('#real-payout-form')).toBeNull();
    expect($<HTMLElement>('[data-assistant-status]').textContent).toContain('No tenés AAPL');
    expect($('#real-operation-form [name="quantity"]').value).toBe('');
  });
});
