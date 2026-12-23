// @vitest-environment happy-dom
import { TEST_PASSPHRASE } from './support/passphrase';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyCartera,
  decryptCartera,
  encryptCartera,
  type CarteraDocument,
} from '../src/infrastructure/persistence/cartera-file';
import type { Snapshot } from '../src/domain/types';
import { mountApp, type AppHandle } from '../src/presentation/app';
import { todayIso } from '../src/presentation/format';

const NOW = '2026-10-28T12:00:00.000Z';
const AS_OF = '2026-10-28';
const PASSPHRASE = TEST_PASSPHRASE;
const ITERATIONS = 100_000;
const FILE_NAME = 'cartera.cartera';

let root: HTMLElement;
let handle: AppHandle | null = null;
let encrypted = '';
let incompleteEncrypted = '';
let emptyEncrypted = '';
let restoreDownload: (() => void) | null = null;

/** Stored `twr` is deliberately wrong: the dashboard computes it from holdings. */
function makeSnapshot(date: string, valueUsd: string): Snapshot {
  return {
    date,
    totalValueUsd: valueUsd,
    totalCostUsd: '500',
    realizedPnlUsd: '0',
    unrealizedPnlUsd: '0',
    twr: '9',
    fxByPlatform: {},
    positions: [
      {
        instrumentId: 'inst-aapl',
        platformId: 'iol',
        quantity: '1',
        priceNative: valueUsd,
        currency: 'ARS',
        valueUsd,
        costUsd: '0',
        weightPct: '0',
        unrealizedPnlUsd: '0',
        daysHeld: '0',
      },
    ],
  };
}

function makeDocument(withPrices: boolean): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.valuationAsOf = AS_OF;
  document.cashUsd = '500';
  document.platforms.push({ id: 'iol', name: 'IOL' });
  document.instruments.push({
    id: 'inst-aapl',
    ticker: 'AAPL',
    name: 'Apple CEDEAR',
    type: 'cedear',
    currency: 'ARS',
    unitKind: 'unit',
    unitLabel: 'CEDEARs',
    quoteBasis: 'per_unit',
    dataSource: 'manual',
  });
  document.positions.push({
    id: 'pos-aapl',
    instrumentId: 'inst-aapl',
    platformId: 'iol',
  });
  document.lots.push({
    id: 'lot-1',
    positionId: 'pos-aapl',
    side: 'buy',
    date: '2026-01-01',
    quantity: '10',
    price: '20000',
    currency: 'ARS',
    fxRate: '1000',
  });
  document.snapshots.push(
    makeSnapshot('2026-06-01', '500'),
    makeSnapshot(AS_OF, '537.1'),
  );

  if (withPrices) {
    document.prices.push({
      instrumentId: 'inst-aapl',
      date: AS_OF,
      price: '28560',
      currency: 'ARS',
      source: 'manual',
      timestamp: NOW,
    });
    document.fxRates.push({
      date: AS_OF,
      platformId: 'iol',
      arsPerUsd: '1570',
      source: 'manual',
    });
  }

  return document;
}

beforeAll(async () => {
  if (globalThis.crypto?.subtle === undefined) {
    vi.stubGlobal('crypto', webcrypto);
  }

  encrypted = await encryptCartera(makeDocument(true), {
    passphrase: PASSPHRASE,
    iterations: ITERATIONS,
  });
  emptyEncrypted = await encryptCartera(createEmptyCartera(NOW), {
    passphrase: PASSPHRASE,
    iterations: ITERATIONS,
  });
  incompleteEncrypted = await encryptCartera(makeDocument(false), {
    passphrase: PASSPHRASE,
    iterations: ITERATIONS,
  });
});

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app') as HTMLElement;
  window.localStorage.clear();
  window.sessionStorage.clear();
  handle = mountApp(root, { today: AS_OF });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  restoreDownload?.();
  restoreDownload = null;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
});

async function selectFile(text: string, name = FILE_NAME): Promise<void> {
  const input = root.querySelector<HTMLInputElement>('[data-file-input]');
  expect(input).not.toBeNull();
  if (!input) return;

  const file = { name, size: text.length, text: async () => text };
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));

  await vi.waitFor(() => {
    expect(root.querySelector('#unlock-form')).not.toBeNull();
  });
}

function submitPassphrase(passphrase: string): void {
  const form = root.querySelector<HTMLFormElement>('#unlock-form');
  const input = root.querySelector<HTMLInputElement>('[name="passphrase"]');
  expect(form).not.toBeNull();
  expect(input).not.toBeNull();

  if (input) input.value = passphrase;
  form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

async function openRealSession(text = encrypted): Promise<void> {
  await selectFile(text);
  submitPassphrase(PASSPHRASE);
  await vi.waitFor(() => {
    expect(handle?.getState().view).toBe('real');
  });
}

function data912Response(rows: unknown[]): Response {
  return { ok: true, status: 200, json: async () => rows } as Response;
}

function pressEscape(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

function clickAction(action: string): void {
  const element = root.querySelector<HTMLElement>(`[data-action="${action}"]`);
  expect(element).not.toBeNull();
  element?.click();
}

function fillCreateForm(
  fileName: string,
  passphrase: string,
  confirmation: string,
): void {
  const nameInput = root.querySelector<HTMLInputElement>('[name="fileName"]');
  const passphraseInput = root.querySelector<HTMLInputElement>('[name="passphrase"]');
  const confirmationInput = root.querySelector<HTMLInputElement>(
    '[name="passphraseConfirm"]',
  );
  expect(nameInput).not.toBeNull();
  expect(passphraseInput).not.toBeNull();
  expect(confirmationInput).not.toBeNull();

  if (nameInput) nameInput.value = fileName;
  if (passphraseInput) passphraseInput.value = passphrase;
  if (confirmationInput) confirmationInput.value = confirmation;
}

function submitCreate(): void {
  const form = root.querySelector<HTMLFormElement>('#create-form');
  expect(form).not.toBeNull();
  form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

async function createEmptySession(): Promise<void> {
  clickAction('create-file');
  fillCreateForm('mi-cartera', PASSPHRASE, PASSPHRASE);
  submitCreate();
  await vi.waitFor(() => {
    expect(handle?.getState().view).toBe('real');
  });
}

function setOperationField(
  name: string,
  value: string,
  eventName: 'input' | 'change' = 'input',
): void {
  const element = root.querySelector<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >(`#real-operation-form [name="${name}"]`);
  expect(element, name).not.toBeNull();
  if (!element) return;

  element.value = value;
  element.dispatchEvent(new Event(eventName, { bubbles: true }));
}

function selectOperationSide(side: 'buy' | 'sell'): void {
  const input = root.querySelector<HTMLInputElement>(
    `#real-operation-form [name="side"][value="${side}"]`,
  );
  expect(input).not.toBeNull();
  if (!input) return;
  input.checked = true;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function submitRealOperation(): void {
  const form = root.querySelector<HTMLFormElement>('#real-operation-form');
  expect(form).not.toBeNull();
  form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function fillNewArsOperation(overrides: { quantity?: string; price?: string } = {}): void {
  setOperationField('platformName', 'IOL');
  setOperationField('ticker', 'AAPL');
  setOperationField('instrumentName', 'Apple CEDEAR');
  setOperationField('instrumentType', 'cedear', 'change');
  setOperationField('instrumentCurrency', 'ARS', 'change');
  setOperationField('quoteBasis', 'per_unit', 'change');
  setOperationField('date', AS_OF);
  setOperationField('quantity', overrides.quantity ?? '10');
  setOperationField('price', overrides.price ?? '20000');
  setOperationField('markPrice', '25000');
  setOperationField('fx', '1000');
}

async function recordFirstBuy(): Promise<void> {
  clickAction('open-operation');
  expect(root.querySelector('#real-operation-form')).not.toBeNull();
  fillNewArsOperation();
  submitRealOperation();
  await vi.waitFor(() => {
    expect(handle?.getState().drawer).toBeNull();
  });
}

function setValuationField(selector: string, value: string): void {
  const element = root.querySelector<HTMLInputElement>(selector);
  expect(element, selector).not.toBeNull();
  if (!element) return;
  element.value = value;
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

function submitValuation(): void {
  const form = root.querySelector<HTMLFormElement>('#valuation-form');
  expect(form).not.toBeNull();
  form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function restoreDescriptor(
  target: object,
  key: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, descriptor);
}

function stubDownload(): {
  names: string[];
  blobs: Blob[];
  create: ReturnType<typeof vi.fn>;
  revoke: ReturnType<typeof vi.fn>;
} {
  const names: string[] = [];
  const blobs: Blob[] = [];
  const create = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return 'blob:cartera';
  });
  const revoke = vi.fn();
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const originalClick = Object.getOwnPropertyDescriptor(
    HTMLAnchorElement.prototype,
    'click',
  );

  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke });
  Object.defineProperty(HTMLAnchorElement.prototype, 'click', {
    configurable: true,
    value(this: HTMLAnchorElement) {
      names.push(this.download);
    },
  });

  restoreDownload = () => {
    restoreDescriptor(URL, 'createObjectURL', originalCreate);
    restoreDescriptor(URL, 'revokeObjectURL', originalRevoke);
    restoreDescriptor(HTMLAnchorElement.prototype, 'click', originalClick);
  };

  return {
    names,
    blobs,
    create,
    revoke,
  };
}

function stubConfirm(answer: () => boolean): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const original = Object.getOwnPropertyDescriptor(window, 'confirm');

  Object.defineProperty(window, 'confirm', {
    configurable: true,
    value: (message?: string) => {
      calls.push(message ?? '');
      return answer();
    },
  });

  return {
    calls,
    restore: () => restoreDescriptor(window, 'confirm', original),
  };
}

describe('real session rendering', () => {
  it('opens an encrypted v2 file and renders the real dashboard', async () => {
    await openRealSession();

    expect(handle?.getState().view).toBe('real');
    expect(handle?.getState().selectedFileName).toBe(FILE_NAME);
    expect(handle?.getState().dashboard?.source).toBe('real');
    expect(root.textContent).toContain('Abierto:');
    expect(root.textContent).toContain('AAPL');
    expect(root.textContent).toContain('USD 681,91');
    expect(root.textContent).toContain('7,42 %');
    expect(root.querySelectorAll('.type-chip')).toHaveLength(1);
    expect(root.textContent).not.toContain('GGAL');
    expect(root.querySelectorAll('[data-action="open-valuation"]')).toHaveLength(1);
    expect(root.querySelector('.state-panel--error')).toBeNull();
  });

  it('records a sell against the existing position', async () => {
    await openRealSession();

    clickAction('open-operation');
    selectOperationSide('sell');
    setOperationField('date', AS_OF);
    setOperationField('quantity', '4');
    setOperationField('price', '21000');
    setOperationField('fx', '1000');
    submitRealOperation();

    await vi.waitFor(() => {
      expect(handle?.getState().drawer).toBeNull();
    });
    expect(handle?.getState().dashboard?.holdings[0]?.quantity).toBe('6');
    expect(handle?.getState().dashboard?.dirty).toBe(true);
  });

  it('edits and deletes an operation from the main view', async () => {
    await openRealSession();

    const editButton = root.querySelector<HTMLElement>(
      '[data-action="edit-operation"]',
    );
    expect(editButton).not.toBeNull();
    editButton?.click();

    expect(root.querySelector('#drawer-title')?.textContent).toBe('Editar operación');
    expect(
      root.querySelector<HTMLInputElement>('#real-operation-form [name="quantity"]')
        ?.value,
    ).toBe('10');
    setOperationField('quantity', '6');
    submitRealOperation();

    await vi.waitFor(() => {
      expect(handle?.getState().dashboard?.holdings[0]?.quantity).toBe('6');
    });

    const confirm = stubConfirm(() => true);
    try {
      root.querySelector<HTMLElement>('[data-action="delete-operation"]')?.click();
    } finally {
      confirm.restore();
    }

    expect(handle?.getState().dashboard?.holdings).toHaveLength(0);
    expect(handle?.getState().dashboard?.dirty).toBe(true);
    expect(root.textContent).toContain('Todavía no hay operaciones');
  });

  it('keeps the current session when the next passphrase is wrong', async () => {
    await openRealSession();
    await selectFile(encrypted, 'otra.cartera');

    submitPassphrase('wrong horse battery staple');

    await vi.waitFor(() => {
      expect(root.querySelector('.field-error')?.textContent).toContain(
        'No se pudo descifrar',
      );
    });

    expect(root.querySelector('#unlock-form')).not.toBeNull();
    expect(document.activeElement).toBe(root.querySelector('[name="passphrase"]'));
    expect(handle?.getState().view).toBe('real');
    expect(handle?.getState().selectedFileName).toBe(FILE_NAME);
    expect(root.textContent).toContain('AAPL');

    pressEscape();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(handle?.getState().view).toBe('real');
    expect(handle?.getState().selectedFileName).toBe(FILE_NAME);
  });

  it('shows an incomplete valuation without zero totals', async () => {
    await openRealSession(incompleteEncrypted);

    expect(root.textContent).toContain('Valuación incompleta');
    expect(root.textContent).toContain('No se muestran totales parciales.');
    expect(root.textContent).toContain('Falta el precio de AAPL.');
    expect(root.textContent).toContain('Sin valuación.');
    expect(root.textContent).not.toContain('USD 0,00');

    const values = Array.from(root.querySelectorAll('.metric-value')).map((element) =>
      element.textContent?.trim(),
    );
    expect(values).toEqual(['—', '—', '—', '—', '—']);

    clickAction('open-valuation');
    expect(root.querySelector('#valuation-form')).not.toBeNull();
    expect(root.querySelector<HTMLInputElement>('[data-valuation-price]')?.value).toBe(
      '',
    );
    expect(root.querySelector<HTMLInputElement>('[data-valuation-fx]')?.value).toBe(
      '',
    );
    expect(document.activeElement).toBe(
      root.querySelector('[data-valuation-price]'),
    );
  });

  it('saves through an encrypted download and stores only the theme', async () => {
    clickAction('cycle-theme');
    await openRealSession();

    const download = stubDownload();
    clickAction('save-file');

    await vi.waitFor(() => {
      expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
        'Cartera guardada.',
      );
    });

    expect(download.create).toHaveBeenCalledTimes(1);
    expect(download.names).toEqual([FILE_NAME]);
    await vi.waitFor(
      () => {
        expect(download.revoke).toHaveBeenCalledTimes(1);
      },
      { timeout: 2000 },
    );
    expect(handle?.getState().dashboard?.fileName).toBe(FILE_NAME);
    expect(handle?.getState().selectedFileName).toBe(FILE_NAME);

    const blob = download.blobs[0];
    expect(blob).toBeDefined();
    if (blob) {
      expect(blob.type).toBe('application/vnd.cartera+json');
      const payloadText = await blob.text();
      const saved = await decryptCartera(payloadText, PASSPHRASE);
      expect(saved.schemaVersion).toBe(5);
      expect(saved.valuationAsOf).toBe(AS_OF);
      expect(saved.platforms).toEqual([{ id: 'iol', name: 'IOL' }]);
      expect(saved.instruments[0]?.ticker).toBe('AAPL');
      expect(saved.positions).toHaveLength(1);
      expect(saved.lots).toHaveLength(1);
      expect(JSON.parse(payloadText)).toMatchObject({ format: 'cartera', version: 1 });
    }

    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key !== null) keys.push(key);
    }

    expect(keys).toEqual(['cartera.theme']);
    const stored = keys
      .map((key) => window.localStorage.getItem(key) ?? '')
      .join('\n');
    expect(stored).not.toContain(PASSPHRASE);
    expect(stored).not.toContain('"format"');
    expect(window.sessionStorage.length).toBe(0);
  });

  it('closes a real session back to the empty state', async () => {
    await openRealSession();

    clickAction('open-settings');
    clickAction('close-file');

    expect(handle?.getState().view).toBe('empty');
    expect(handle?.getState().dashboard).toBeNull();
    expect(handle?.getState().selectedFileName).toBeNull();
    expect(root.textContent).toContain('Tu cartera, clara y en tu equipo');
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });

  it('records a first buy through the real operation form and keeps it dirty', async () => {
    await createEmptySession();

    clickAction('open-operation');

    expect(root.querySelector('#operation-form')).toBeNull();
    expect(root.querySelector('#real-operation-form')).not.toBeNull();
    expect(document.activeElement).toBe(
      root.querySelector('#real-operation-form [name="platform"]'),
    );

    fillNewArsOperation();
    submitRealOperation();

    await vi.waitFor(() => {
      expect(handle?.getState().drawer).toBeNull();
    });

    expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
      'Operación agregada. Guardá el archivo para conservarla.',
    );
    expect(handle?.getState().operationCatalog).toBeNull();
    expect(handle?.getState().dashboard?.holdings).toHaveLength(1);
    expect(handle?.getState().dashboard?.holdings[0]?.ticker).toBe('AAPL');
    expect(handle?.getState().dashboard?.holdings[0]?.quantity).toBe('10');
    expect(handle?.getState().dashboard?.dirty).toBe(true);
    expect(root.textContent).toContain('AAPL');
    expect(document.activeElement).toBe(
      root.querySelector('[data-action="open-operation"]'),
    );

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('saves the recorded buy and reopens it with the same holding', async () => {
    await createEmptySession();
    await recordFirstBuy();

    const download = stubDownload();
    clickAction('save-file');

    await vi.waitFor(() => {
      expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
        'Cartera guardada.',
      );
    });

    const blob = download.blobs[0];
    if (!blob) throw new Error('download blob missing');
    const text = await blob.text();
    const saved = await decryptCartera(text, PASSPHRASE);

    expect(saved.platforms).toHaveLength(1);
    expect(saved.platforms[0]?.name).toBe('IOL');
    expect(saved.instruments).toHaveLength(1);
    expect(saved.instruments[0]?.ticker).toBe('AAPL');
    expect(saved.positions).toHaveLength(1);
    expect(saved.lots).toHaveLength(1);
    expect(saved.lots[0]).toMatchObject({
      side: 'buy',
      date: AS_OF,
      quantity: '10',
      price: '20000',
      currency: 'ARS',
      fxRate: '1000',
    });
    expect(saved.prices[0]?.price).toBe('25000');
    expect(saved.fxRates[0]?.arsPerUsd).toBe('1000');

    await openRealSession(text);
    expect(handle?.getState().dashboard?.holdings).toHaveLength(1);
    expect(handle?.getState().dashboard?.holdings[0]?.ticker).toBe('AAPL');
    expect(root.textContent).toContain('AAPL');
  });

  it('keeps typed values and focus when the operation is invalid', async () => {
    await createEmptySession();
    clickAction('open-operation');
    fillNewArsOperation({ quantity: '' });

    submitRealOperation();

    const error = root.querySelector<HTMLElement>('#real-op-quantity-error');
    const quantity = root.querySelector<HTMLInputElement>('[name="quantity"]');
    expect(error?.textContent).toBe('La cantidad debe ser mayor a cero.');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(quantity?.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(quantity);
    expect(root.querySelector('#real-operation-form')).not.toBeNull();
    expect(
      root.querySelector<HTMLInputElement>('[name="platformName"]')?.value,
    ).toBe('IOL');
    expect(root.querySelector<HTMLInputElement>('[name="ticker"]')?.value).toBe(
      'AAPL',
    );
    expect(root.querySelector<HTMLInputElement>('[name="price"]')?.value).toBe(
      '20000',
    );
    expect(handle?.getState().dashboard?.holdings).toHaveLength(0);
  });

  it('reuses platform and instrument for a second buy without duplicates', async () => {
    await createEmptySession();
    await recordFirstBuy();

    clickAction('open-operation');

    const platform = root.querySelector<HTMLSelectElement>('[name="platform"]');
    const instrument = root.querySelector<HTMLSelectElement>('[name="instrument"]');
    expect(platform?.value).not.toBe('__new__');
    expect(instrument?.value).not.toBe('__new__');
    expect(
      root.querySelector<HTMLElement>('[data-new-platform]')?.hasAttribute('hidden'),
    ).toBe(true);
    expect(
      root.querySelector<HTMLElement>('[data-new-instrument]')?.hasAttribute('hidden'),
    ).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[name="markPrice"]')?.value).toBe(
      '',
    );
    const fxInput = root.querySelector<HTMLInputElement>('[name="fx"]');
    expect(fxInput?.value).toBe('');
    expect(fxInput?.placeholder).toBe('1000');

    setOperationField('quantity', '5');
    setOperationField('price', '21000');
    setOperationField('fx', '1000');
    submitRealOperation();

    await vi.waitFor(() => {
      expect(handle?.getState().drawer).toBeNull();
    });

    expect(handle?.getState().dashboard?.holdings).toHaveLength(1);
    expect(handle?.getState().dashboard?.holdings[0]?.quantity).toBe('15');

    const download = stubDownload();
    clickAction('save-file');
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
        'Cartera guardada.',
      );
    });

    const blob = download.blobs[0];
    if (!blob) throw new Error('download blob missing');
    const saved = await decryptCartera(await blob.text(), PASSPHRASE);
    expect(saved.platforms).toHaveLength(1);
    expect(saved.instruments).toHaveLength(1);
    expect(saved.positions).toHaveLength(1);
    expect(saved.lots).toHaveLength(2);
    expect(saved.lots.map((lot) => lot.quantity)).toEqual(['10', '5']);
  });

  it('starts a new operation with a blank mark price and never inherits one on instrument change', async () => {
    await createEmptySession();
    await recordFirstBuy();
    clickAction('open-operation');

    const mark = root.querySelector<HTMLInputElement>('[name="markPrice"]');
    expect(mark?.value).toBe('');
    expect(mark?.placeholder).toBe('Igual al de la operación');

    const instrument = root.querySelector<HTMLSelectElement>('[name="instrument"]');
    expect(instrument).not.toBeNull();
    if (!instrument) return;
    instrument.dispatchEvent(new Event('change', { bubbles: true }));

    expect(mark?.value).toBe('');
  });

  it('applies currency and quote-basis defaults when the instrument type changes', async () => {
    await createEmptySession();
    clickAction('open-operation');

    setOperationField('instrumentType', 'bond', 'change');
    expect(root.querySelector<HTMLSelectElement>('[name="quoteBasis"]')?.value).toBe('per_100_vn');
    expect(root.querySelector('[data-price-unit]')?.textContent).toBe('cada 100 VN');

    setOperationField('instrumentType', 'stock_us', 'change');
    expect(root.querySelector<HTMLSelectElement>('[name="instrumentCurrency"]')?.value).toBe('USD');
    expect(root.querySelector<HTMLSelectElement>('[name="quoteBasis"]')?.value).toBe('per_unit');
    expect(root.querySelector<HTMLElement>('[data-real-fx-field]')?.hidden).toBe(true);
  });

  it('previews the operation total with quote basis, fees and FX', async () => {
    await createEmptySession();
    clickAction('open-operation');

    setOperationField('instrumentType', 'bond', 'change');
    setOperationField('quantity', '10000');
    setOperationField('price', '84000');
    setOperationField('fees', '1000');
    setOperationField('fx', '1500');

    const preview = root.querySelector<HTMLElement>('[data-real-operation-preview]');
    expect(preview?.textContent).toContain('Total a pagar');
    // 10,000 VN at ARS 84,000 per 100 VN = 8,400,000 + 1,000 fees.
    expect(preview?.textContent).toContain('8.401.000');
    expect(preview?.textContent).toContain('5.600,67');

    const sell = root.querySelector<HTMLInputElement>(
      '#real-operation-form input[name="side"][value="sell"]',
    );
    if (!sell) throw new Error('sell radio missing');
    const buy = root.querySelector<HTMLInputElement>(
      '#real-operation-form input[name="side"][value="buy"]',
    );
    if (buy) buy.checked = false;
    sell.checked = true;
    sell.dispatchEvent(new Event('change', { bubbles: true }));
    expect(preview?.textContent).toContain('Neto a cobrar');
    expect(preview?.textContent).toContain('8.399.000');
  });

  it('opens collapsed advanced options when a hidden field fails validation', async () => {
    await createEmptySession();
    clickAction('open-operation');
    fillNewArsOperation();
    setOperationField('markPrice', '-5');
    const details = root
      .querySelector('#real-operation-form [name="markPrice"]')
      ?.closest('details');
    expect(details?.open).toBe(false);
    submitRealOperation();

    await vi.waitFor(() => {
      expect(details?.open).toBe(true);
    });
  });

  it('keeps a typed mark price when the instrument changes', async () => {
    await createEmptySession();
    await recordFirstBuy();
    clickAction('open-operation');

    setOperationField('markPrice', '26000');
    const instrument = root.querySelector<HTMLSelectElement>('[name="instrument"]');
    expect(instrument).not.toBeNull();
    if (!instrument) return;
    instrument.dispatchEvent(new Event('change', { bubbles: true }));

    expect(root.querySelector<HTMLInputElement>('[name="markPrice"]')?.value).toBe(
      '26000',
    );
  });

  it('uses the global rate as the operation FX placeholder when it wins', async () => {
    const document = makeDocument(true);
    document.fxRates = [
      { date: '2026-10-20', platformId: 'iol', arsPerUsd: '1570', source: 'manual' },
    ];
    document.globalFx = { date: '2026-10-27', arsPerUsd: '1600', source: 'manual' };
    const text = await encryptCartera(document, {
      passphrase: PASSPHRASE,
      iterations: ITERATIONS,
    });

    await openRealSession(text);
    clickAction('open-operation');

    const fxInput = root.querySelector<HTMLInputElement>('[name="fx"]');
    expect(fxInput?.value).toBe('');
    expect(fxInput?.placeholder).toBe('1600');
  });

  it('rounds the weighted days held in the holdings row', async () => {
    const document = makeDocument(true);
    document.lots = [
      {
        id: 'lot-old',
        positionId: 'pos-aapl',
        side: 'buy',
        date: '2026-01-01',
        quantity: '10',
        price: '20000',
        currency: 'ARS',
        fxRate: '1000',
      },
      {
        id: 'lot-new',
        positionId: 'pos-aapl',
        side: 'buy',
        date: '2026-09-28',
        quantity: '3',
        price: '21000',
        currency: 'ARS',
        fxRate: '1000',
      },
    ];
    const text = await encryptCartera(document, {
      passphrase: PASSPHRASE,
      iterations: ITERATIONS,
    });

    await openRealSession(text);

    expect(
      root.querySelector<HTMLElement>('td[data-label="Días"]')?.textContent,
    ).toBe('238');
  });

  it('shows FX for ARS instruments and hides it for USD', async () => {
    await createEmptySession();
    clickAction('open-operation');

    const fxField = root.querySelector<HTMLElement>('[data-real-fx-field]');
    expect(fxField?.hidden).toBe(false);

    setOperationField('instrumentCurrency', 'USD', 'change');
    expect(fxField?.hidden).toBe(true);

    setOperationField('instrumentCurrency', 'ARS', 'change');
    expect(fxField?.hidden).toBe(false);
  });

  it('updates price and FX through the valuation drawer and survives save/reopen', async () => {
    await openRealSession();

    clickAction('open-valuation');

    expect(root.querySelector('#valuation-form')).not.toBeNull();
    expect(root.querySelector<HTMLInputElement>('[name="date"]')?.min).toBe(AS_OF);
    expect(root.querySelector<HTMLInputElement>('[name="date"]')?.value).toBe(AS_OF);
    expect(root.querySelector<HTMLElement>('#drawer-title')?.textContent).toBe(
      'Actualizar valuación',
    );
    expect(root.querySelector('.drawer-note')?.textContent).toBe(
      'Se guarda una foto de la cartera con esa fecha.',
    );
    expect(
      root.querySelector<HTMLButtonElement>(
        'button[form="valuation-form"][type="submit"]',
      )?.textContent,
    ).toBe('Guardar valuación');
    const price = root.querySelector<HTMLInputElement>('[data-valuation-price]');
    const fx = root.querySelector<HTMLInputElement>('[data-valuation-fx]');
    expect(price?.value).toBe('28560');
    expect(fx?.value).toBe('1570');
    expect(document.activeElement).toBe(price);

    setValuationField('[data-valuation-price]', '30000');
    setValuationField('[data-valuation-fx]', '1100');
    submitValuation();

    await vi.waitFor(() => {
      expect(handle?.getState().drawer).toBeNull();
    });

    expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
      'Valuación actualizada. Guardá el archivo para conservarla.',
    );
    expect(handle?.getState().valuationDraft).toBeNull();
    expect(handle?.getState().dashboard?.holdings[0]?.price).toBe('30000');
    expect(handle?.getState().dashboard?.holdings[0]?.fxRate).toBe('1100');
    expect(handle?.getState().dashboard?.dirty).toBe(true);
    expect(handle?.getState().dashboard?.asOf).toBe(AS_OF);
    expect(handle?.getState().dashboard?.twrAsOf).toBe(AS_OF);
    expect(document.activeElement).toBe(
      root.querySelector('[data-action="open-valuation"]'),
    );

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    const download = stubDownload();
    clickAction('save-file');
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
        'Cartera guardada.',
      );
    });

    const blob = download.blobs[0];
    if (!blob) throw new Error('download blob missing');
    const text = await blob.text();
    const saved = await decryptCartera(text, PASSPHRASE);
    expect(saved.valuationAsOf).toBe(AS_OF);
    expect(saved.prices[0]).toMatchObject({ price: '30000', currency: 'ARS' });
    expect(saved.fxRates[0]).toMatchObject({ arsPerUsd: '1100' });
    expect(saved.snapshots.some((snapshot) => snapshot.date === AS_OF)).toBe(true);

    await openRealSession(text);
    expect(handle?.getState().dashboard?.holdings[0]?.price).toBe('30000');
    expect(handle?.getState().dashboard?.holdings[0]?.fxRate).toBe('1100');
    expect(handle?.getState().dashboard?.twrAsOf).toBe(AS_OF);
    expect(root.textContent).toContain('AAPL');
  });

  it('refreshes Data912 quotes from the market rail and links the manual instrument', async () => {
    const fetchSpy = vi.fn((url: string) => {
      if (url.endsWith('/live/arg_cedears')) {
        return Promise.resolve(data912Response([{ symbol: 'AAPL', c: '30000' }]));
      }
      if (url.endsWith('/live/mep')) {
        return Promise.resolve(data912Response([{ ticker: 'AL30', close: '1151' }]));
      }
      if (url.endsWith('/live/ccl')) {
        return Promise.resolve(
          data912Response([{ ticker_usa: 'AAPL', ticker_ar: 'AAPL', CCL_close: '1201' }]),
        );
      }
      return Promise.reject(new Error(`unexpected Data912 URL: ${url}`));
    });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', fetchSpy);

    try {
      await openRealSession();

      expect(root.querySelector('[data-market-quote]')).toBeNull();

      clickAction('refresh-market');

      await vi.waitFor(() => {
        expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
          'Precios y dólar MEP actualizados desde Data912.',
        );
      });

      expect(fetchSpy.mock.calls.map(([url]) => url).sort()).toEqual([
        'https://data912.com/live/arg_cedears',
        'https://data912.com/live/ccl',
        'https://data912.com/live/mep',
      ]);
      expect(handle?.getState().market.status).toBe('success');
      expect(handle?.getState().market.mep).toBe('1151');
      expect(handle?.getState().market.ccl).toBe('1201');
      expect(root.textContent).toContain('ARS 1.151');
      expect(root.textContent).toContain('ARS 1.201');
      expect(
        root.querySelector<HTMLElement>('[data-market-quote="AAPL"]')?.textContent,
      ).toBe('ARS 30.000');
      expect(handle?.getState().dashboard?.holdings[0]?.price).toBe('30000');
      expect(handle?.getState().dashboard?.dirty).toBe(true);

      const download = stubDownload();
      clickAction('save-file');
      await vi.waitFor(() => {
        expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
          'Cartera guardada.',
        );
      });

      const blob = download.blobs[0];
      if (!blob) throw new Error('download blob missing');
      const saved = await decryptCartera(await blob.text(), PASSPHRASE);
      expect(saved.instruments[0]).toMatchObject({
        dataSource: 'data912',
        data912Panel: 'arg_cedears',
      });
      expect(saved.prices[0]).toMatchObject({ price: '30000', source: 'data912' });
      expect(saved.globalFx).toMatchObject({ arsPerUsd: '1151', source: 'mep' });
    } finally {
      vi.stubGlobal('fetch', originalFetch);
    }
  });

  it('fills the operation price and blank FX from Data912 on demand', async () => {
    const fetchSpy = vi.fn((url: string) => {
      if (url.endsWith('/live/arg_cedears')) {
        return Promise.resolve(data912Response([{ symbol: 'AAPL', c: '30000' }]));
      }
      if (url.endsWith('/live/mep')) {
        return Promise.resolve(data912Response([{ ticker: 'AL30', close: '1151' }]));
      }
      return Promise.reject(new Error(`unexpected Data912 URL: ${url}`));
    });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', fetchSpy);

    try {
      await createEmptySession();
      clickAction('open-operation');

      setOperationField('platformName', 'IOL');
      setOperationField('ticker', 'AAPL');
      setOperationField('instrumentName', 'Apple CEDEAR');
      setOperationField('instrumentType', 'cedear', 'change');
      setOperationField('instrumentCurrency', 'ARS', 'change');
      setOperationField('quoteBasis', 'per_unit', 'change');
      setOperationField('date', AS_OF);
      setOperationField('quantity', '10');
      setOperationField('fx', '');

      clickAction('fetch-operation-price');

      await vi.waitFor(() => {
        const status =
          root.querySelector<HTMLElement>('[data-price-status]')?.textContent ?? '';
        expect(status).toMatch(/^ARS 30\.000 · consulta Data912 .+ · FX MEP ARS 1\.151$/);
      });
      expect(
        root.querySelector<HTMLInputElement>('#real-operation-form [name="price"]')?.value,
      ).toBe('30000');
      expect(
        root.querySelector<HTMLInputElement>('#real-operation-form [name="fx"]')?.value,
      ).toBe('1151');
      expect(fetchSpy.mock.calls.map(([url]) => url).sort()).toEqual([
        'https://data912.com/live/arg_cedears',
        'https://data912.com/live/mep',
      ]);

      setOperationField('fx', '1500');
      clickAction('fetch-operation-price');

      await vi.waitFor(() => {
        expect(
          root.querySelector<HTMLElement>('[data-price-status]')?.textContent,
        ).toMatch(/^ARS 30\.000 · consulta Data912 /);
      });
      expect(
        root.querySelector<HTMLInputElement>('#real-operation-form [name="fx"]')?.value,
      ).toBe('1500');
    } finally {
      vi.stubGlobal('fetch', originalFetch);
    }
  });

  it('keeps typed valuation values and focuses the invalid price', async () => {
    await openRealSession(emptyEncrypted);
    await recordFirstBuy();

    clickAction('open-valuation');
    setValuationField('[data-valuation-price]', '');
    setValuationField('[data-valuation-fx]', '1150');
    submitValuation();

    const error = root.querySelector<HTMLElement>('[data-valuation-error^="price:"]');
    const price = root.querySelector<HTMLInputElement>('[data-valuation-price]');
    expect(error?.textContent).toBe('El precio de AAPL debe ser mayor a cero.');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(price?.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(price);
    expect(root.querySelector('#valuation-form')).not.toBeNull();
    expect(root.querySelector<HTMLInputElement>('[data-valuation-fx]')?.value).toBe(
      '1150',
    );
    expect(handle?.getState().dashboard?.holdings[0]?.price).toBe('25000');
    expect(handle?.getState().dashboard?.dirty).toBe(true);

    setValuationField('[data-valuation-price]', '26000');
    expect(error?.textContent).toBe('');
    expect(price?.getAttribute('aria-invalid')).toBe('false');
  });

  it('uses the global ARS/USD rate when the platform override is cleared', async () => {
    await openRealSession();

    clickAction('open-valuation');
    const globalFx = root.querySelector<HTMLInputElement>('[name="globalFx"]');
    expect(globalFx).not.toBeNull();
    expect(globalFx?.value).toBe('');

    setValuationField('[data-valuation-fx]', '');
    setValuationField('[name="globalFx"]', '1600');
    submitValuation();

    await vi.waitFor(() => {
      expect(handle?.getState().drawer).toBeNull();
    });

    expect(handle?.getState().dashboard?.holdings[0]?.fxRate).toBe('1600');

    const download = stubDownload();
    clickAction('save-file');
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
        'Cartera guardada.',
      );
    });

    const blob = download.blobs[0];
    if (!blob) throw new Error('download blob missing');
    const saved = await decryptCartera(await blob.text(), PASSPHRASE);
    expect(saved.globalFx).toMatchObject({ arsPerUsd: '1600', source: 'manual' });
    expect(saved.fxRates.filter((rate) => rate.platformId === 'iol')).toEqual([]);
    expect(saved.snapshots.find((snapshot) => snapshot.date === AS_OF)?.fxByPlatform).toEqual({
      iol: '1600',
    });
  });

  it('applies an online CCL reference and records an external flow', async () => {
    const fetchSpy = vi.fn((url: string) => {
      if (url.endsWith('/live/ccl')) {
        return Promise.resolve(
          data912Response([{ ticker_usa: 'AAPL', ticker_ar: 'AAPL', CCL_close: '1201' }]),
        );
      }
      return Promise.reject(new Error(`unexpected Data912 URL: ${url}`));
    });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal('fetch', fetchSpy);

    try {
      await openRealSession();
      clickAction('open-valuation');

      root
        .querySelector<HTMLElement>(
          '[data-action="fetch-valuation-fx"][data-fx-source="ccl"]',
        )
        ?.click();

      await vi.waitFor(() => {
        expect(root.querySelector<HTMLInputElement>('[name="globalFx"]')?.value).toBe(
          '1201',
        );
      });
      expect(
        root.querySelector<HTMLElement>('[data-valuation-fx-status]')?.textContent,
      ).toContain('CCL');

      setValuationField('[name="externalFlowUsd"]', '100');
      setValuationField('[name="externalFlowNote"]', 'Aporte');
      submitValuation();

      await vi.waitFor(() => {
        expect(handle?.getState().drawer).toBeNull();
      });

      const download = stubDownload();
      clickAction('save-file');
      await vi.waitFor(() => {
        expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
          'Cartera guardada.',
        );
      });

      const blob = download.blobs[0];
      if (!blob) throw new Error('download blob missing');
      const saved = await decryptCartera(await blob.text(), PASSPHRASE);
      expect(saved.globalFx).toMatchObject({
        arsPerUsd: '1201',
        date: AS_OF,
        source: 'ccl',
      });
      expect(saved.externalFlows).toContainEqual(
        expect.objectContaining({
          date: AS_OF,
          amountUsd: '100',
          note: 'Aporte',
        }),
      );
      expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
        'https://data912.com/live/ccl',
      ]);
    } finally {
      vi.stubGlobal('fetch', originalFetch);
    }
  });

  it('omits FX from the valuation drawer for a USD-only holding', async () => {
    await createEmptySession();
    clickAction('open-operation');
    setOperationField('platformName', 'IBKR');
    setOperationField('ticker', 'MSFT');
    setOperationField('instrumentName', 'Microsoft');
    setOperationField('instrumentType', 'stock_us', 'change');
    setOperationField('instrumentCurrency', 'USD', 'change');
    setOperationField('quoteBasis', 'per_unit', 'change');
    setOperationField('date', AS_OF);
    setOperationField('quantity', '2');
    setOperationField('price', '300');
    setOperationField('markPrice', '310');
    submitRealOperation();

    await vi.waitFor(() => {
      expect(handle?.getState().drawer).toBeNull();
    });

    clickAction('open-valuation');

    expect(root.querySelectorAll('[data-valuation-price]')).toHaveLength(1);
    expect(root.querySelectorAll('[data-valuation-fx]')).toHaveLength(0);
    expect(root.querySelector<HTMLInputElement>('[data-valuation-price]')?.value).toBe(
      '310',
    );
    expect(document.activeElement).toBe(
      root.querySelector('[data-valuation-price]'),
    );
  });
});

describe('FCI operations from ArgentinaDatos', () => {
  function stubFciFetch(vcp: () => number) {
    const fetchSpy = vi.fn((url: string) => {
      if (url.endsWith('/fci/mercadoDinero/ultimo')) {
        return Promise.resolve(
          data912Response([
            { fondo: 'Mercado Fondo - Clase A', horizonte: 'corto', fecha: AS_OF, vcp: vcp() },
            { fondo: 'Fima Premium Dólares - Clase A', horizonte: 'corto', fecha: AS_OF, vcp: 1016.384 },
          ]),
        );
      }
      if (url.includes('/fci/')) return Promise.resolve(data912Response([]));
      if (url.endsWith('/live/mep')) {
        return Promise.resolve(data912Response([{ ticker: 'AL30', close: '1000' }]));
      }
      if (url.endsWith('/live/ccl')) {
        return Promise.resolve(
          data912Response([{ ticker_usa: 'AAPL', ticker_ar: 'AAPL', CCL_close: '1050' }]),
        );
      }
      return Promise.reject(new Error(`unexpected URL: ${url}`));
    });
    vi.stubGlobal('fetch', fetchSpy);
    return fetchSpy;
  }

  function chooseSource(value: 'market' | 'fci'): void {
    for (const radio of root.querySelectorAll<HTMLInputElement>(
      '#real-operation-form input[name="instrumentSource"]',
    )) {
      radio.checked = radio.value === value;
    }
    root
      .querySelector<HTMLInputElement>(`#real-operation-form input[name="instrumentSource"][value="${value}"]`)
      ?.dispatchEvent(new Event('change', { bubbles: true }));
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('buys a fund picked from the list and refreshes its price', async () => {
    let vcp = 26804.019;
    const fetchSpy = stubFciFetch(() => vcp);
    // A created portfolio is valued on the real local date; refresh on that day.
    handle?.destroy();
    handle = mountApp(root, { today: todayIso() });
    await createEmptySession();
    clickAction('open-operation');
    setOperationField('platformName', 'IOL');

    chooseSource('fci');
    expect(root.querySelector<HTMLElement>('[data-fci-field]')?.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>('[data-ticker-field]')?.hidden).toBe(true);
    expect(root.querySelector<HTMLSelectElement>('[name="instrumentType"]')?.value).toBe('fci');
    expect(root.querySelector<HTMLSelectElement>('[name="quoteBasis"]')?.value).toBe('per_cuotaparte');
    expect(root.querySelector('[data-price-unit]')?.textContent).toBe('por cuotaparte');

    const fund = root.querySelector<HTMLInputElement>('[name="fciFund"]');
    fund?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await vi.waitFor(() => {
      expect(root.querySelector('[data-fci-status]')?.textContent).toContain('2 fondos');
    });
    expect(root.querySelectorAll('#real-op-fci-options option')).toHaveLength(2);

    setOperationField('fciFund', 'mercado fondo - clase a');
    expect(root.querySelector<HTMLElement>('[data-fci-detected]')?.hidden).toBe(false);
    expect(root.querySelector<HTMLInputElement>('[name="ticker"]')?.value).toBe('MERCADO FONDO A');
    expect(root.querySelector<HTMLInputElement>('[name="instrumentName"]')?.value).toBe(
      'Mercado Fondo - Clase A',
    );
    await vi.waitFor(() => {
      // vcp is per 1,000 cuotapartes.
      expect(root.querySelector<HTMLInputElement>('[name="price"]')?.value).toBe('26,804019');
    });

    setOperationField('date', AS_OF);
    setOperationField('quantity', '1000');
    setOperationField('fx', '1000');
    submitRealOperation();
    await vi.waitFor(() => {
      expect(handle?.getState().drawer).toBeNull();
    });

    vcp = 27000;
    clickAction('refresh-market');
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
        'Precios y dólar MEP actualizados desde Data912 y ArgentinaDatos.',
      );
    });
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('/live/arg_'))).toBe(false);

    const download = stubDownload();
    clickAction('save-file');
    await vi.waitFor(() => {
      expect(download.blobs).toHaveLength(1);
    });
    const blob = download.blobs[0];
    if (!blob) throw new Error('download blob missing');
    const saved = await decryptCartera(await blob.text(), PASSPHRASE);
    expect(saved.instruments[0]).toMatchObject({
      type: 'fci',
      dataSource: 'argentinadatos',
      fciFund: 'Mercado Fondo - Clase A',
      quoteBasis: 'per_cuotaparte',
      currency: 'ARS',
    });
    expect(saved.prices[0]).toMatchObject({ price: '27', source: 'argentinadatos' });
  });

  it('asks for a fund from the list instead of saving an unlinked FCI', async () => {
    stubFciFetch(() => 26804.019);
    await createEmptySession();
    clickAction('open-operation');
    setOperationField('platformName', 'IOL');
    chooseSource('fci');
    setOperationField('fciFund', 'Fondo inventado');
    setOperationField('date', AS_OF);
    setOperationField('quantity', '10');
    setOperationField('price', '5');
    setOperationField('fx', '1000');
    submitRealOperation();

    await vi.waitFor(() => {
      expect(root.querySelector('[data-operation-error="instrument"]')?.textContent).toBe(
        'Elegí un fondo de la lista.',
      );
    });
    expect(document.activeElement).toBe(root.querySelector('[name="fciFund"]'));
    expect(handle?.getState().drawer).toBe('operation');
  });

  it('guesses USD for dollar funds and switching back clears fund values', async () => {
    stubFciFetch(() => 26804.019);
    await createEmptySession();
    clickAction('open-operation');
    chooseSource('fci');
    root
      .querySelector<HTMLInputElement>('[name="fciFund"]')
      ?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await vi.waitFor(() => {
      expect(root.querySelectorAll('#real-op-fci-options option')).toHaveLength(2);
    });

    setOperationField('fciFund', 'Fima Premium Dólares - Clase A');
    expect(root.querySelector<HTMLSelectElement>('[name="instrumentCurrency"]')?.value).toBe('USD');
    expect(root.querySelector<HTMLElement>('[data-real-fx-field]')?.hidden).toBe(true);

    chooseSource('market');
    expect(root.querySelector<HTMLInputElement>('[name="ticker"]')?.value).toBe('');
    expect(root.querySelector<HTMLInputElement>('[name="instrumentName"]')?.value).toBe('');
    expect(root.querySelector<HTMLSelectElement>('[name="instrumentType"]')?.value).toBe('cedear');
  });
});

describe('instrument search in the operation form', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function tickerInput(): HTMLInputElement {
    const input = root.querySelector<HTMLInputElement>('#real-operation-form [name="ticker"]');
    expect(input).not.toBeNull();
    return input!;
  }

  function typeTicker(value: string): void {
    const input = tickerInput();
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function key(name: string): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    tickerInput().dispatchEvent(event);
    return event;
  }

  function optionSymbols(): string[] {
    return [...root.querySelectorAll<HTMLElement>('[data-combo-list] [role="option"]')].map(
      (option) => `${option.dataset.symbol}@${option.dataset.panel}`,
    );
  }

  async function openForm(): Promise<void> {
    // Price lookups are not under test here; keep them offline.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    await createEmptySession();
    clickAction('open-operation');
  }

  it('lists every Amazon series for "amazon" without loading anything', async () => {
    await openForm();
    typeTicker('amazon');

    expect(tickerInput().getAttribute('aria-expanded')).toBe('true');
    expect(optionSymbols().slice(0, 4)).toEqual([
      'AMZN@arg_cedears',
      'AMZND@arg_cedears',
      'AMZNC@arg_cedears',
      'AMZN@usa_stocks',
    ]);
    expect(root.querySelector('[data-action="load-catalog"]')).toBeNull();
  });

  it('picks with the keyboard and fills type, currency, panel and name', async () => {
    await openForm();
    typeTicker('amazon');

    key('ArrowDown');
    key('ArrowDown');
    expect(tickerInput().getAttribute('aria-activedescendant')).toBe('real-op-ticker-option-1');
    const enter = key('Enter');

    expect(enter.defaultPrevented).toBe(true);
    expect(tickerInput().value).toBe('AMZND');
    expect(tickerInput().getAttribute('aria-expanded')).toBe('false');
    const form = root.querySelector<HTMLFormElement>('#real-operation-form')!;
    expect(form.querySelector<HTMLInputElement>('[name="data912Panel"]')?.value).toBe('arg_cedears');
    expect(form.querySelector<HTMLSelectElement>('[name="instrumentType"]')?.value).toBe('cedear');
    expect(form.querySelector<HTMLSelectElement>('[name="instrumentCurrency"]')?.value).toBe('USD');
    expect(form.querySelector<HTMLInputElement>('[name="instrumentName"]')?.value).toBe('Amazon.com');
    expect(form.querySelector('[data-instrument-detected]')?.textContent).toContain('dólar MEP');
  });

  it('keeps the US listing when it is clicked, even though the CEDEAR shares the ticker', async () => {
    await openForm();
    typeTicker('amazon');
    root.querySelector<HTMLElement>('[data-symbol="AMZN"][data-panel="usa_stocks"]')?.click();

    const form = root.querySelector<HTMLFormElement>('#real-operation-form')!;
    expect(tickerInput().value).toBe('AMZN');
    expect(form.querySelector<HTMLInputElement>('[name="data912Panel"]')?.value).toBe('usa_stocks');
    expect(form.querySelector<HTMLSelectElement>('[name="instrumentType"]')?.value).toBe('stock_us');
  });

  it('closes the list on Escape without closing the drawer', async () => {
    await openForm();
    typeTicker('galicia');
    const escape = key('Escape');

    expect(escape.defaultPrevented).toBe(true);
    expect(root.querySelector<HTMLElement>('[data-combo-list]')?.hidden).toBe(true);
    expect(handle?.getState().drawer).toBe('operation');
  });

  it('still accepts a ticker that is not in the directory', async () => {
    await openForm();
    typeTicker('ZZZZ9');

    expect(root.querySelector<HTMLElement>('[data-combo-list]')?.hidden).toBe(true);
    expect(root.querySelector('[data-catalog-status]')?.textContent).toContain('a mano');
  });
});

describe('create session flow', () => {
  it('opens from the empty state and validates name, passphrase, and confirmation', () => {
    clickAction('create-file');

    expect(root.querySelector('[role="dialog"]')?.textContent).toContain(
      'Crear cartera',
    );
    expect(document.activeElement).toBe(root.querySelector('[name="fileName"]'));

    fillCreateForm('  ', PASSPHRASE, PASSPHRASE);
    submitCreate();

    const nameError = root.querySelector<HTMLElement>('#create-file-name-error');
    const nameInput = root.querySelector<HTMLInputElement>('[name="fileName"]');
    expect(nameError?.textContent).toBe('Ingresá un nombre de archivo.');
    expect(nameError?.getAttribute('role')).toBe('alert');
    expect(nameInput?.getAttribute('aria-invalid')).toBe('true');
    expect(nameInput?.getAttribute('aria-describedby')).toBe('create-file-name-error');
    expect(document.activeElement).toBe(nameInput);

    fillCreateForm('mi-cartera', 'short', 'short');
    submitCreate();

    expect(root.querySelector('#create-passphrase-error')?.textContent).toBe(
      'La passphrase debe tener al menos 8 caracteres.',
    );
    expect(document.activeElement).toBe(root.querySelector('[name="passphrase"]'));

    const tooLong = 'a'.repeat(1025);
    fillCreateForm('mi-cartera', tooLong, tooLong);
    submitCreate();

    expect(root.querySelector('#create-passphrase-error')?.textContent).toBe(
      'La passphrase no puede superar los 1024 caracteres.',
    );
    expect(document.activeElement).toBe(root.querySelector('[name="passphrase"]'));

    fillCreateForm('mi-cartera', PASSPHRASE, 'otra passphrase');
    submitCreate();

    expect(root.querySelector('#create-passphrase-confirm-error')?.textContent).toBe(
      'Las passphrases no coinciden.',
    );
    expect(document.activeElement).toBe(
      root.querySelector('[name="passphraseConfirm"]'),
    );
    expect(handle?.getState().view).toBe('empty');
  });

  it('creates a dirty empty real session without exposing the passphrase', async () => {
    await createEmptySession();

    expect(handle?.getState().selectedFileName).toBe('mi-cartera.cartera');
    expect(handle?.getState().dashboard?.source).toBe('real');
    expect(handle?.getState().dashboard?.dirty).toBe(true);
    expect(root.textContent).toContain('Abierto:');
    expect(root.textContent).toContain('Cargá tu primera operación');
    expect(root.textContent).toContain('USD 0,00');
    expect(root.querySelector('.state-panel--error')).toBeNull();
    expect(
      root.querySelector<HTMLButtonElement>('[data-action="save-file"]')?.disabled,
    ).toBe(false);
    expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toContain(
      'Cartera creada',
    );
    expect(root.innerHTML).not.toContain(PASSPHRASE);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('saves the created session and stops asking before closing', async () => {
    await createEmptySession();
    const download = stubDownload();

    clickAction('save-file');
    await vi.waitFor(() => {
      expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
        'Cartera guardada.',
      );
    });

    expect(download.names).toEqual(['mi-cartera.cartera']);
    const blob = download.blobs[0];
    if (!blob) throw new Error('download blob missing');
    const saved = await decryptCartera(await blob.text(), PASSPHRASE);
    expect(saved).toMatchObject({
      schemaVersion: 5,
      cashUsd: '0',
      globalFx: null,
      platforms: [],
      instruments: [],
      positions: [],
      lots: [],
    });
    expect(handle?.getState().dashboard?.dirty).toBe(false);

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);

    const confirm = stubConfirm(() => true);
    try {
      clickAction('open-settings');
      clickAction('close-file');

      expect(confirm.calls).toEqual([]);
      expect(handle?.getState().view).toBe('empty');
      expect(handle?.getState().dashboard).toBeNull();
    } finally {
      confirm.restore();
    }
  });

  it('keeps the created session dirty when the download cannot start', async () => {
    await createEmptySession();
    const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const create = vi.fn(() => {
      throw new Error('download blocked');
    });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });

    try {
      clickAction('save-file');
      await vi.waitFor(() => {
        expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
          'No se pudo guardar la cartera.',
        );
      });

      expect(create).toHaveBeenCalledTimes(1);
      expect(handle?.getState().dashboard?.dirty).toBe(true);
      expect(root.textContent).toContain('Cambios sin guardar');
      const unload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);
    } finally {
      restoreDescriptor(URL, 'createObjectURL', originalCreate);
    }
  });

  it('keeps a dirty created session when opening another file is cancelled', async () => {
    await createEmptySession();
    const confirm = stubConfirm(() => false);

    try {
      await selectFile(encrypted, 'otra.cartera');
      submitPassphrase(PASSPHRASE);
      await vi.waitFor(() => {
        expect(root.querySelector('#unlock-form')).toBeNull();
        expect(root.querySelector<HTMLElement>('[data-toast]')?.textContent).toBe(
          'Abrir cancelado.',
        );
      });

      expect(confirm.calls).toEqual([
        'Hay cambios sin guardar. ¿Abrir otra cartera igual?',
      ]);
      expect(handle?.getState().selectedFileName).toBe('mi-cartera.cartera');
      expect(handle?.getState().dashboard?.dirty).toBe(true);
    } finally {
      confirm.restore();
    }
  });

  it('asks before closing a dirty created session', async () => {
    await createEmptySession();
    let answer = false;
    const confirm = stubConfirm(() => answer);

    try {
      clickAction('open-settings');
      clickAction('close-file');

      expect(confirm.calls).toEqual([
        'Hay cambios sin guardar. ¿Cerrar la cartera igual?',
      ]);
      expect(handle?.getState().view).toBe('real');
      expect(handle?.getState().dashboard?.dirty).toBe(true);

      answer = true;
      clickAction('close-file');

      expect(handle?.getState().view).toBe('empty');
      expect(handle?.getState().dashboard).toBeNull();
    } finally {
      confirm.restore();
    }
  });
});
