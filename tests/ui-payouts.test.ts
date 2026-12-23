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

const D0 = '2027-01-02';
const TYPED = '2027-01-05';
const TODAY = '2027-01-09';
const at = (today: string) => ({ today, now: `${today}T12:00:00.000Z` });

let root: HTMLElement;
let handle: AppHandle | null = null;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app') as HTMLElement;
  window.localStorage.clear();
  handle = mountApp(root, { today: TODAY });
  vi.stubGlobal('confirm', () => true);
  window.confirm = () => true;
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

interface Holding {
  ticker: string;
  type: CarteraDocument['instruments'][number]['type'];
  currency: 'ARS' | 'USD';
  name?: string;
}

const AL30: Holding = { ticker: 'AL30', type: 'bond', currency: 'ARS' };
const MSFT: Holding = { ticker: 'MSFT', type: 'stock_us', currency: 'USD' };

/** A portfolio with USD 1000 typed on TYPED and one legacy buy per holding. */
function portfolio(holdings: Holding[] = [AL30], cashUsd = '1000'): CarteraDocument {
  let document = applyValuation(
    createEmptyCartera(`${D0}T12:00:00.000Z`),
    { date: TYPED, prices: {}, fxRates: {}, globalFx: '1500', cashUsd },
    at(TYPED),
  ).document;

  for (const holding of holdings) {
    const platform = document.platforms[0];
    const input: OperationInput = {
      kind: 'buy',
      platform: platform ? { kind: 'existing', id: platform.id } : { kind: 'new', name: 'IOL' },
      instrument: {
        kind: 'new',
        ticker: holding.ticker,
        name: holding.name ?? holding.ticker,
        type: holding.type,
        currency: holding.currency,
        quoteBasis: 'per_unit',
      },
      date: D0,
      quantity: '10',
      price: holding.currency === 'ARS' ? '15000' : '10',
      ...(holding.currency === 'ARS' ? { fxRate: '1500' } : {}),
    };
    document = applyOperation(document, input, at(TYPED)).document;
  }
  return document;
}

async function open(document: CarteraDocument): Promise<void> {
  const text = serializePlainCartera(document);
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

function set(form: string, name: string, value: string): void {
  const element = $(`${form} [name="${name}"]`);
  element.value = value;
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

function choose(form: string, name: string, value: string): void {
  const radio = $(`${form} [name="${name}"][value="${value}"]`);
  radio.checked = true;
  radio.dispatchEvent(new Event('change', { bubbles: true }));
}

function submit(form: string): void {
  $<HTMLFormElement>(form).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

const OP = '#real-operation-form';
const PAY = '#real-payout-form';
const tick = (form: string): HTMLInputElement => $(`${form} [name="movesCash"]`);
const text = (selector: string): string =>
  $<HTMLElement>(selector).textContent!.replace(/\s+/g, ' ').trim();

function metric(label: string): string {
  const found = [...root.querySelectorAll('.metric')].find(
    (item) => item.querySelector('.metric-label')?.textContent === label,
  );
  return found?.querySelector('.metric-value')?.textContent ?? '';
}

/** Value of the holding option whose label starts with the ticker. */
function pick(ticker: string): void {
  const select = $<HTMLSelectElement>(`${PAY} [name="holding"]`);
  const option = [...select.options].find((item) => item.textContent!.startsWith(ticker))!;
  set(PAY, 'holding', option.value);
}

describe('operation drawer cash box', () => {
  it('follows the date and side until the user touches it', async () => {
    await open(portfolio());
    click('[data-action="open-operation"]');
    expect(tick(OP).checked).toBe(true);
    expect(text(`${OP} [data-cash-label]`)).toBe('Descontar del efectivo');
    expect(text(`${OP} [data-cash-hint]`)).toBe('Efectivo disponible: USD 1.000,00.');

    set(OP, 'date', D0);
    expect(tick(OP).checked).toBe(false);
    expect(text(`${OP} [data-cash-hint]`)).toContain(
      'Tu efectivo del 05 ENE 2027 ya incluye operaciones anteriores.',
    );
    set(OP, 'date', TODAY);
    expect(tick(OP).checked).toBe(true);

    tick(OP).click();
    set(OP, 'date', D0);
    set(OP, 'date', TODAY);
    choose(OP, 'side', 'sell');
    expect(tick(OP).checked).toBe(false);
    expect(text(`${OP} [data-cash-label]`)).toBe('Sumar al efectivo');
  });

  it('starts unticked for a buy with an empty balance but ticked for a sell', async () => {
    await open(portfolio([AL30], '0'));
    click('[data-action="open-operation"]');
    expect(tick(OP).checked).toBe(false);
    choose(OP, 'side', 'sell');
    expect(tick(OP).checked).toBe(true);
  });

  it('moves the Efectivo metric on a buy and a sell, with a preview', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="open-operation"]');
    set(OP, 'quantity', '5');
    set(OP, 'price', '20');
    expect(text(`${OP} [data-cash-after]`)).toBe('Efectivo después: USD 900,00');
    submit(OP);
    expect(metric('Efectivo')).toBe('USD 900,00');

    click('[data-action="open-operation"]');
    choose(OP, 'side', 'sell');
    set(OP, 'quantity', '5');
    set(OP, 'price', '30');
    submit(OP);
    expect(metric('Efectivo')).toBe('USD 1.050,00');
  });

  it('puts an insufficient balance on the checkbox', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="open-operation"]');
    set(OP, 'quantity', '500');
    set(OP, 'price', '10');
    expect($<HTMLElement>(`${OP} [data-cash-after] dd`).className).toBe('neg');
    submit(OP);
    expect(text(`${OP} [data-operation-error="cash"]`)).toContain('no alcanza');
    expect(tick(OP).getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(tick(OP));
    expect(handle?.getState().drawer).toBe('operation');
    tick(OP).click();
    expect(text(`${OP} [data-operation-error="cash"]`)).toBe('');
  });

  it('leaves cash alone when editing a legacy operation', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="edit-operation"]');
    expect(tick(OP).checked).toBe(false);
    set(OP, 'date', TODAY);
    expect(tick(OP).checked).toBe(false);
    set(OP, 'quantity', '3');
    submit(OP);
    expect(metric('Efectivo')).toBe('USD 1.000,00');
  });

  it('accounts for the old amount when previewing an edit', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="open-operation"]');
    set(OP, 'quantity', '10');
    set(OP, 'price', '10');
    submit(OP);
    click('[data-action="edit-operation"]');
    expect(tick(OP).checked).toBe(true);
    set(OP, 'quantity', '20');
    expect(text(`${OP} [data-cash-after]`)).toBe('Efectivo después: USD 800,00');
  });

  it('re-evaluates when a phrase changes the side or date', async () => {
    await open(portfolio([MSFT], '0'));
    click('[data-action="open-operation"]');
    expect(tick(OP).checked).toBe(false);
    set('#assistant-form', 'phrase', 'vendí 2 MSFT a 12');
    submit('#assistant-form');
    expect(tick(OP).checked).toBe(true);
  });
});

describe('payout flow', () => {
  it('records, edits and deletes a payout', async () => {
    await open(portfolio([MSFT]));
    expect(root.querySelector('[data-payouts]')).toBeNull();
    click('[data-action="open-payout"]');
    expect(tick(PAY).checked).toBe(true);
    set(PAY, 'amount', '25');
    expect(text(`${PAY} [data-payout-preview]`)).toContain('Efectivo después: USD 1.025,00');
    set(PAY, 'notes', 'cupón');
    submit(PAY);
    expect(text('[data-toast]')).toBe('Cobro registrado. Guardá el archivo para conservarlo.');
    expect(metric('Efectivo')).toBe('USD 1.025,00');
    expect(text('[data-payouts]')).toContain('Total cobrado: USD 25,00');
    expect(text('[data-payouts] .chip')).toBe('1');
    expect(text('[data-payouts] tbody')).toContain('Dividendo');

    click('[data-action="edit-payout"]');
    expect($(`${PAY} [name="amount"]`).value).toBe('25');
    expect($(`${PAY} [name="notes"]`).value).toBe('cupón');
    set(PAY, 'amount', '40');
    expect(text(`${PAY} [data-payout-preview]`)).toContain('Efectivo después: USD 1.040,00');
    submit(PAY);
    expect(text('[data-toast]')).toBe('Cobro actualizado. Guardá el archivo para conservarlo.');
    expect(metric('Efectivo')).toBe('USD 1.040,00');

    click('[data-action="delete-payout"]');
    expect(text('[data-toast]')).toBe('Cobro eliminado. Guardá el archivo para conservarlo.');
    expect(root.querySelector('[data-payouts]')).toBeNull();
    expect(metric('Efectivo')).toBe('USD 1.000,00');
  });

  it('says why an operation that payouts depend on cannot be edited', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="open-payout"]');
    set('#real-payout-form', 'date', '2027-01-03');
    set('#real-payout-form', 'amount', '5');
    submit('#real-payout-form');
    click('[data-action="edit-operation"]');
    set('#real-operation-form', 'date', '2027-01-06');
    submit('#real-operation-form');

    expect(root.querySelector('#real-operation-form')).not.toBeNull();
    expect(root.textContent).toContain(
      'Hay cobros de MSFT que dependen de esta operación. Eliminalos primero.',
    );
  });

  it('opens an operation edit with its preview filled', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="edit-operation"]');
    expect($<HTMLElement>('[data-real-operation-preview]').textContent).toContain('USD 100,00');
  });

  it('sends payout phrases to the payout form without filling a buy', async () => {
    await open(portfolio([MSFT]));
    for (const phrase of ['cobré 25 de MSFT', 'me pagaron dividendos de MSFT 25', 'renta de MSFT 25']) {
      click('[data-action="open-operation"]');
      $('#assistant-phrase').value = phrase;
      submit('#assistant-form');
      expect(root.querySelector('#real-operation-form'), phrase).toBeNull();
      expect($(`${PAY} [name="amount"]`).value, phrase).toBe('25');
      expect(root.querySelector('[data-payouts]'), phrase).toBeNull();
      click('[data-action="close-drawer"]');
    }
  });

  it('keeps the payout when deletion is not confirmed', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="open-payout"]');
    set(PAY, 'amount', '25');
    submit(PAY);
    window.confirm = () => false;
    click('[data-action="delete-payout"]');
    expect(root.querySelector('[data-payouts]')).not.toBeNull();
  });

  it('uses the effective rate for an ARS payout with a blank rate', async () => {
    await open(portfolio([AL30]));
    click('[data-action="open-payout"]');
    expect($<HTMLElement>(`${PAY} [data-payout-fx-field]`).hidden).toBe(true);
    set(PAY, 'currency', 'ARS');
    expect($<HTMLElement>(`${PAY} [data-payout-fx-field]`).hidden).toBe(false);
    expect(text(`${PAY} [data-payout-fx-hint]`)).toContain('Vacío usa el dólar global');
    set(PAY, 'amount', '3000');
    expect(text(`${PAY} [data-payout-preview]`)).toContain('USD 2,00');
    submit(PAY);
    expect(metric('Efectivo')).toBe('USD 1.002,00');
    const row = text('[data-payouts] tbody');
    expect(row).toContain('ARS 3.000');
    expect(row).toContain('USD 2,00');
  });

  it('shows errors on their fields', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="open-payout"]');
    submit(PAY);
    expect(text(`${PAY} [data-payout-error="amount"]`)).toBe('El importe debe ser mayor a cero.');
    expect(document.activeElement).toBe($(`${PAY} [name="amount"]`));
    set(PAY, 'amount', '5');
    set(PAY, 'date', '2027-01-01');
    submit(PAY);
    expect(text(`${PAY} [data-payout-error="date"]`)).toBe('No tenías MSFT en IOL en esa fecha.');
    expect($(`${PAY} [name="date"]`).getAttribute('aria-invalid')).toBe('true');
  });

  it('defaults kind and currency by type until each is touched', async () => {
    await open(
      portfolio([
        AL30,
        MSFT,
        { ticker: 'GGAL', type: 'stock_ar', currency: 'ARS' },
        { ticker: 'S31', type: 'note', currency: 'ARS' },
        { ticker: 'FCI1', type: 'other', currency: 'ARS' },
      ]),
    );
    click('[data-action="open-payout"]');
    const current = () => [
      // Not `:checked`: happy-dom caches that selector across property writes.
      [...root.querySelectorAll<HTMLInputElement>(`${PAY} [name="kind"]`)].find((item) => item.checked)!.value,
      $(`${PAY} [name="currency"]`).value,
    ];
    expect(current()).toEqual(['interest', 'USD']);
    expect(text(`${PAY} [data-kind-hint]`)).toBe('Es ganancia: no cambia el costo.');
    const expected: Array<[string, string[]]> = [
      ['MSFT', ['dividend', 'USD']],
      ['GGAL', ['dividend', 'ARS']],
      ['S31', ['interest', 'ARS']],
      ['FCI1', ['dividend', 'ARS']],
    ];
    for (const [ticker, defaults] of expected) {
      pick(ticker);
      expect(current()).toEqual(defaults);
    }

    choose(PAY, 'kind', 'amortization');
    expect(text(`${PAY} [data-kind-hint]`)).toBe(
      'Es devolución de capital: baja el costo de la tenencia.',
    );
    pick('MSFT');
    expect(current()).toEqual(['amortization', 'USD']);
    set(PAY, 'currency', 'ARS');
    pick('AL30');
    expect(current()).toEqual(['amortization', 'ARS']);
  });

  it('adds up totals in holdings and performance', async () => {
    let document = portfolio([MSFT]);
    const instrumentId = document.instruments[0]!.id;
    document = applyValuation(
      document,
      { date: TODAY, prices: { [instrumentId]: '12' }, fxRates: {} },
      at(TODAY),
    ).document;
    await open(document);
    expect(text('.holdings tbody')).not.toContain('Cobros');
    click('[data-ledger-tab="performance"]');
    expect(text('.perf-results')).not.toContain('Dividendos');
    click('[data-ledger-tab="holdings"]');

    click('[data-action="open-payout"]');
    set(PAY, 'amount', '5');
    submit(PAY);
    expect(text('.holdings tbody')).toContain('Cobros +USD 5,00');
    expect(metric('Resultado')).toBe('+USD 25,00');
    click('[data-ledger-tab="performance"]');
    const rows = [...root.querySelectorAll('.perf-result dd')].map((item) => item.textContent);
    expect(rows).toEqual(['USD 0,00', '+USD 5,00', '+USD 20,00', '+USD 25,00']);
    expect(text('.perf-results')).toMatch(/ventas.*Dividendos y renta cobrados.*Sin vender.*Total/);
  });

  it('escapes hostile tickers, names and notes', async () => {
    await open(
      portfolio([{ ticker: '<img src=x>', name: '"><b>n</b>', type: 'other', currency: 'USD' }]),
    );
    click('[data-action="open-payout"]');
    set(PAY, 'amount', '1');
    set(PAY, 'notes', '</textarea><img src=y>');
    submit(PAY);
    expect(root.querySelector('[data-payouts] img, [data-payouts] b')).toBeNull();
    click('[data-action="edit-payout"]');
    expect(root.querySelector(`${PAY} img, ${PAY} b`)).toBeNull();
    expect($(`${PAY} [name="notes"]`).value).toBe('</textarea><img src=y>');
  });

  it('disables the button without purchases', async () => {
    await open(portfolio([]));
    expect($<HTMLButtonElement>('[data-action="open-payout"]').disabled).toBe(true);
  });

  it('forgets payout state when the file is closed', async () => {
    await open(portfolio([MSFT]));
    click('[data-action="open-payout"]');
    set(PAY, 'amount', '1');
    submit(PAY);
    click('[data-action="edit-payout"]');
    click('[data-action="close-drawer"]');
    expect(handle?.getState()).toMatchObject({ payoutDraft: null, payoutEditId: null });

    click('[data-action="open-settings"]');
    click('[data-action="close-file"]');
    expect(handle?.getState()).toMatchObject({
      view: 'empty',
      payoutLedger: null,
      payoutCatalog: null,
      payoutDraft: null,
      payoutEditId: null,
    });
    expect(root.textContent).not.toContain('Cobros');
  });

  it('renders as before for the demo and portfolios without payouts', async () => {
    click('[data-action="show-demo"]');
    expect(root.textContent).not.toContain('Cobro');
    await open(portfolio([MSFT]));
    expect(root.querySelector('[data-payouts]')).toBeNull();
    expect(root.querySelector('.ledger-panel')!.textContent).not.toContain('Cobros');
  });
});
