// @vitest-environment happy-dom
import { TEST_PASSPHRASE } from './support/passphrase';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CarteraError,
  CIPHER_ALGORITHM,
  IV_BYTE_LENGTH,
  KDF_ALGORITHM,
  SALT_BYTE_LENGTH,
  buildAad,
  bytesToBase64,
  createEmptyCartera,
  deriveKey,
  encryptCartera,
  encryptPayload,
  randomBytes,
  type CarteraDocument,
  type CarteraErrorCode,
} from '../src/infrastructure/persistence/cartera-file';
import { carteraErrorMessage, mountApp, renderApp, type AppHandle } from '../src/presentation/app';
import { createState } from '../src/presentation/state';
import { buildDashboard } from '../src/application/queries/dashboard';

const NOW = '2026-10-28T12:00:00.000Z';
const AS_OF = '2026-10-28';
const PASSPHRASE = TEST_PASSPHRASE;
const ITERATIONS = 100_000;
const FILE_NAME = 'cartera.cartera';

interface FakeFile {
  name: string;
  size: number;
  text: () => Promise<string>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

let root: HTMLElement;
let handle: AppHandle | null = null;
let completeEncrypted = '';
let noHoldingsEncrypted = '';
let staleEncrypted = '';
let oversellEncrypted = '';
let malformedEncrypted = '';
let restoreDownload: (() => void) | null = null;

function makeAaplDocument(): CarteraDocument {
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
  return document;
}

function makeNoHoldingsDocument(): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.valuationAsOf = AS_OF;
  document.cashUsd = '1000';
  return document;
}

function makeStaleDocument(): CarteraDocument {
  const document = makeAaplDocument();
  const price = document.prices[0];
  if (price !== undefined) price.date = '2026-10-20';
  const fx = document.fxRates[0];
  if (fx !== undefined) fx.date = '2026-10-20';
  return document;
}

function makeOversellDocument(): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.valuationAsOf = AS_OF;
  document.cashUsd = '0';
  document.platforms.push({ id: 'bull', name: 'Bull' });
  document.instruments.push({
    id: 'inst-msft',
    ticker: 'MSFT',
    name: 'Microsoft',
    type: 'stock_us',
    currency: 'USD',
    unitKind: 'unit',
    unitLabel: 'units',
    quoteBasis: 'per_unit',
    dataSource: 'manual',
  });
  document.positions.push({
    id: 'pos-msft',
    instrumentId: 'inst-msft',
    platformId: 'bull',
  });
  document.lots.push(
    {
      id: 'lot-buy',
      positionId: 'pos-msft',
      side: 'buy',
      date: '2026-01-01',
      quantity: '10',
      price: '100',
      currency: 'USD',
    },
    {
      id: 'lot-sell',
      positionId: 'pos-msft',
      side: 'sell',
      date: '2026-06-01',
      quantity: '20',
      price: '150',
      currency: 'USD',
    },
  );
  return document;
}

/**
 * Builds a genuine authenticated envelope around arbitrary plaintext.
 *
 * `encryptCartera` validates the document first, so a malformed v2 payload
 * cannot be produced through it. The exported crypto primitives are the same
 * ones the envelope uses, which keeps this a real encrypted fixture instead of
 * a spy.
 */
async function encryptRawPayload(payloadText: string): Promise<string> {
  const plaintext = new TextEncoder().encode(payloadText);
  const salt = randomBytes(SALT_BYTE_LENGTH);
  const iv = randomBytes(IV_BYTE_LENGTH);
  const saltBase64 = bytesToBase64(salt);
  const ivBase64 = bytesToBase64(iv);
  const aad = buildAad({ iterations: ITERATIONS, saltBase64, ivBase64 });
  const key = await deriveKey(PASSPHRASE, salt, ITERATIONS);
  const { payload, tag } = await encryptPayload(key, iv, aad, plaintext);

  return JSON.stringify({
    format: 'cartera',
    version: 1,
    kdf: { algorithm: KDF_ALGORITHM, iterations: ITERATIONS, salt: saltBase64 },
    cipher: { algorithm: CIPHER_ALGORITHM, iv: ivBase64, tag: bytesToBase64(tag) },
    payload: bytesToBase64(payload),
  });
}

function deferred<T>(): Deferred<T> {
  let resolveValue: (value: T) => void = () => undefined;
  let rejectValue: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveValue = resolve;
    rejectValue = reject;
  });
  return { promise, resolve: resolveValue, reject: rejectValue };
}

beforeAll(async () => {
  if (globalThis.crypto?.subtle === undefined) {
    vi.stubGlobal('crypto', webcrypto);
  }

  completeEncrypted = await encryptCartera(makeAaplDocument(), {
    passphrase: PASSPHRASE,
    iterations: ITERATIONS,
  });
  noHoldingsEncrypted = await encryptCartera(makeNoHoldingsDocument(), {
    passphrase: PASSPHRASE,
    iterations: ITERATIONS,
  });
  staleEncrypted = await encryptCartera(makeStaleDocument(), {
    passphrase: PASSPHRASE,
    iterations: ITERATIONS,
  });
  oversellEncrypted = await encryptCartera(makeOversellDocument(), {
    passphrase: PASSPHRASE,
    iterations: ITERATIONS,
  });
  malformedEncrypted = await encryptRawPayload(
    JSON.stringify({ schemaVersion: 2, createdAt: NOW }),
  );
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

function clickAction(action: string): void {
  const element = root.querySelector<HTMLElement>(`[data-action="${action}"]`);
  if (!element) throw new Error(`action "${action}" not found`);
  element.click();
}

function pressEscape(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

function toastText(): string | null {
  return root.querySelector<HTMLElement>('[data-toast]')?.textContent ?? null;
}

function localStorageKeys(): string[] {
  const keys: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

function dispatchFileChange(file: FakeFile): HTMLInputElement {
  const input = root.querySelector<HTMLInputElement>('[data-file-input]');
  if (!input) throw new Error('file input not found');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return input;
}

async function selectFile(text: string, name = FILE_NAME): Promise<void> {
  dispatchFileChange({ name, size: text.length, text: async () => text });
  await vi.waitFor(() => {
    expect(root.querySelector('#unlock-form')).not.toBeNull();
  });
}

function submitPassphrase(passphrase: string): void {
  const form = root.querySelector<HTMLFormElement>('#unlock-form');
  const input = root.querySelector<HTMLInputElement>('[name="passphrase"]');
  if (!form || !input) throw new Error('unlock form not found');
  input.value = passphrase;
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

async function openRealSession(text: string, name = FILE_NAME): Promise<void> {
  await selectFile(text, name);
  submitPassphrase(PASSPHRASE);
  await vi.waitFor(() => {
    expect(handle?.getState().view).toBe('real');
  });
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

function stubDownload(): { names: string[]; create: ReturnType<typeof vi.fn> } {
  const names: string[] = [];
  const create = vi.fn(() => 'blob:cartera');
  const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const originalClick = Object.getOwnPropertyDescriptor(
    HTMLAnchorElement.prototype,
    'click',
  );

  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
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

  return { names, create };
}

function stubConfirm(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const original = Object.getOwnPropertyDescriptor(window, 'confirm');

  Object.defineProperty(window, 'confirm', {
    configurable: true,
    value: (message?: string) => {
      calls.push(message ?? '');
      return true;
    },
  });

  return {
    calls,
    restore: () => restoreDescriptor(window, 'confirm', original),
  };
}

describe('file size guard', () => {
  it('rejects a file over 50 MiB before reading it', async () => {
    const text = vi.fn(async () => '{}');

    dispatchFileChange({
      name: 'demasiado-grande.cartera',
      size: 50 * 1024 * 1024 + 1,
      text,
    });

    await vi.waitFor(() => {
      expect(toastText()).toBe('El archivo supera el límite de 50 MB.');
    });
    expect(text).not.toHaveBeenCalled();
    expect(root.querySelector('#unlock-form')).toBeNull();
    expect(handle?.getState().busy).toBe(false);
    expect(handle?.getState().pendingFileName).toBeNull();
  });
});

describe('cartera error copy', () => {
  it('maps all twelve CarteraErrorCode values to Spanish copy', () => {
    const expected: Record<CarteraErrorCode, string> = {
      DECRYPT_FAILED: 'No se pudo descifrar. Revisá la passphrase o el archivo.',
      PASSPHRASE_TOO_WEAK: 'La passphrase debe tener al menos 8 caracteres.',
      UNSUPPORTED_VERSION: 'El archivo usa una versión no compatible con esta app.',
      INVALID_FORMAT: 'El archivo no es una cartera válida.',
      INVALID_DOCUMENT: 'El archivo contiene datos de cartera inválidos.',
      FILE_TOO_LARGE: 'El archivo supera el límite de 50 MB.',
      CRYPTO_UNAVAILABLE: 'Este navegador no permite descifrar archivos.',
      INVALID_KDF: 'El archivo usa un cifrado no compatible o está dañado.',
      INVALID_CIPHER: 'El archivo usa un cifrado no compatible o está dañado.',
      INVALID_PAYLOAD: 'El archivo está dañado o incompleto.',
      UNSUPPORTED_ENCRYPTION: 'El archivo usa una protección no compatible con esta app.',
      WRONG_PROTECTION: 'El archivo no coincide con el tipo de protección esperado.',
    };

    const codes = Object.keys(expected) as CarteraErrorCode[];
    expect(codes).toHaveLength(12);

    for (const code of codes) {
      const message = carteraErrorMessage(new CarteraError(code, 'internal detail'));
      expect(message, code).toBe(expected[code]);
      expect(message, code).not.toContain('internal detail');
    }

    expect(carteraErrorMessage(new Error('unexpected'))).toBe(
      'No se pudo abrir la cartera.',
    );
  });

  it('surfaces a real encrypted malformed v2 payload without zero totals', async () => {
    await selectFile(malformedEncrypted, 'rota.cartera');
    submitPassphrase(PASSPHRASE);

    await vi.waitFor(() => {
      expect(root.querySelector('#unlock-error')?.textContent).toBe(
        'El archivo contiene datos de cartera inválidos.',
      );
    });

    const alert = root.querySelector<HTMLElement>('#unlock-error');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(root.querySelector('[name="passphrase"]')?.getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(handle?.getState().view).toBe('empty');
    expect(handle?.getState().dashboard).toBeNull();
    expect(handle?.getState().busy).toBe(false);
    expect(root.querySelector('.state-panel--error')).toBeNull();
    expect(root.textContent).not.toContain('USD 0,00');
  });
});

describe('real dashboard edge states', () => {
  it('renders a real cash-only dashboard with no demo rows', async () => {
    await openRealSession(noHoldingsEncrypted);

    expect(handle?.getState().dashboard?.source).toBe('real');
    expect(handle?.getState().dashboard?.holdings).toEqual([]);
    expect(handle?.getState().dashboard?.cashUsd.toFixed(2)).toBe('1000.00');
    expect(handle?.getState().dashboard?.totalValueUsd.toFixed(2)).toBe('1000.00');

    expect(root.textContent).toContain('No hay tenencias abiertas.');
    expect(root.textContent).toContain('El efectivo sigue formando parte de la valuación.');
    expect(root.textContent).toContain('USD 1.000,00');
    expect(root.querySelector('table.holdings caption')?.textContent).toBe(
      'Tenencias de la cartera',
    );
    expect(root.querySelectorAll('tbody > tr:not(.empty-row)')).toHaveLength(0);
    expect(root.querySelectorAll('.type-chip')).toHaveLength(0);
    expect(root.textContent).not.toContain('GGAL');
    expect(root.textContent).not.toContain('AL30');
    expect(root.textContent).not.toContain('BBA27');
    expect(root.textContent).not.toContain('FCI');

    const legend = root.querySelector<HTMLElement>('.legend');
    expect(legend?.textContent).toContain('Efectivo');
    expect(legend?.textContent).toContain('100,0 %');
    expect(root.textContent).not.toContain('Sin valuación');
    expect(root.textContent).not.toContain('Sin posiciones');
  });

  it('marks stale price and FX dates in the holding row', async () => {
    await openRealSession(staleEncrypted);

    expect(handle?.getState().dashboard?.holdings[0]?.priceStale).toBe(true);
    expect(handle?.getState().dashboard?.holdings[0]?.fxStale).toBe(true);
    expect(
      root.querySelector('td[data-label="Precio"] .cell-flag')?.textContent,
    ).toBe('· precio del 20 OCT 2026');
    expect(
      root.querySelector('td[data-label="Plataforma"] .cell-flag')?.textContent,
    ).toBe('FX del 20 OCT 2026');
    expect(root.querySelector('.platform')?.getAttribute('title')).toBe(
      'FX del 20 OCT 2026',
    );
    expect(root.querySelector('.state-panel--warning')).toBeNull();
    expect(root.querySelector('.state-panel--error')).toBeNull();
  });

  it('renders a real engine failure as an error panel instead of zero totals', async () => {
    await openRealSession(oversellEncrypted);

    expect(handle?.getState().dashboard?.error?.code).toBe('OVERSELL');
    const panel = root.querySelector<HTMLElement>('.state-panel--error');
    expect(panel?.getAttribute('role')).toBe('alert');
    expect(panel?.textContent).toContain('No se pudo valuar la cartera');
    expect(panel?.textContent).toContain('Una venta supera la tenencia disponible.');
    expect(panel?.textContent).toContain('OVERSELL');

    const values = Array.from(root.querySelectorAll('.metric-value')).map((element) =>
      element.textContent?.trim(),
    );
    expect(values).toEqual(['—', '—', '—', '—', '—']);
    expect(root.textContent).not.toContain('USD 0,00');
  });

  it('renders a complete dashboard with a null return as an em dash', async () => {
    await openRealSession(completeEncrypted);

    expect(handle?.getState().dashboard?.twrPct).toBeNull();
    expect(handle?.getState().dashboard?.holdings).toHaveLength(1);
    expect(root.textContent).toContain('USD 681,91');

    const twrMetric = Array.from(root.querySelectorAll<HTMLElement>('.metric')).find(
      (metric) => metric.querySelector('.metric-label')?.textContent === 'Rendimiento',
    );
    if (!twrMetric) throw new Error('return metric not found');

    const value = twrMetric.querySelector('.metric-value')?.textContent;
    expect(value).toBe('—');
    expect(value?.trim()).not.toBe('');
    expect(value).not.toBe('0,00 %');
  });
});

describe('settings and storage boundaries', () => {
  it('shows the real file facts in the settings drawer', async () => {
    await openRealSession(completeEncrypted);

    clickAction('open-settings');
    const drawer = root.querySelector<HTMLElement>('[role="dialog"]');
    if (!drawer) throw new Error('settings drawer not found');

    expect(drawer.textContent).toContain('Ajustes');
    expect(drawer.textContent).toContain(FILE_NAME);
    expect(drawer.textContent).toContain('28 OCT 2026');
    expect(drawer.textContent).toContain('AES-256-GCM');
    expect(drawer.textContent).toContain('La passphrase no se guarda y no se puede recuperar.');
    expect(drawer.querySelector('[data-action="close-file"]')?.textContent).toBe(
      'Cerrar cartera',
    );
  });

  it('does not download or persist anything when saving the demo', async () => {
    clickAction('cycle-theme');
    clickAction('show-demo');
    const download = stubDownload();

    clickAction('save-file');

    await vi.waitFor(() => {
      expect(toastText()).toBe('Primero abrí o creá una cartera.');
    });
    expect(download.create).not.toHaveBeenCalled();
    expect(download.names).toEqual([]);
    expect(handle?.getState().view).toBe('demo');
    expect(localStorageKeys()).toEqual(['cartera.theme']);
    expect(window.localStorage.getItem('cartera.theme')).toBe('light');
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe('close paths', () => {
  it('toasts instead of closing when there is no open file', () => {
    clickAction('open-settings');
    clickAction('close-file');

    expect(toastText()).toBe('No hay una cartera abierta.');
    expect(handle?.getState().view).toBe('empty');
    expect(handle?.getState().dashboard).toBeNull();
  });

  it('closes the demo back to the empty view', () => {
    clickAction('show-demo');
    expect(handle?.getState().view).toBe('demo');

    clickAction('open-settings');
    clickAction('close-file');

    expect(handle?.getState().view).toBe('empty');
    expect(handle?.getState().dashboard).toBeNull();
    expect(handle?.getState().selectedFileName).toBeNull();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.style.overflow).toBe('');
    expect(root.textContent).toContain('Todavía no hay tenencias.');
  });

  it('clears the pending file name and input after cancelling unlock', async () => {
    await selectFile(completeEncrypted, 'pendiente.cartera');
    expect(handle?.getState().pendingFileName).toBe('pendiente.cartera');
    expect(root.querySelector('.unlock-file')?.textContent).toBe('pendiente.cartera');

    clickAction('close-drawer');

    expect(handle?.getState().drawer).toBeNull();
    expect(handle?.getState().pendingFileName).toBeNull();
    expect(handle?.getState().unlockError).toBeNull();
    expect(handle?.getState().busy).toBe(false);
    expect(root.querySelector('#unlock-form')).toBeNull();
    expect(root.querySelector<HTMLInputElement>('[data-file-input]')?.value).toBe('');

    await selectFile(noHoldingsEncrypted, 'otra.cartera');
    expect(handle?.getState().pendingFileName).toBe('otra.cartera');
    expect(root.querySelector('.unlock-file')?.textContent).toBe('otra.cartera');
  });

  // A session opened from disk is always clean; the dirty close path is covered
  // through a newly created session in tests/ui-session-render.test.ts.
  it('closes a clean real session without asking for confirmation', async () => {
    const confirm = stubConfirm();

    try {
      await openRealSession(completeEncrypted);
      expect(handle?.getState().dashboard?.dirty).toBe(false);

      clickAction('open-settings');
      clickAction('close-file');

      expect(confirm.calls).toEqual([]);
      expect(handle?.getState().view).toBe('empty');
      expect(handle?.getState().dashboard).toBeNull();
      expect(root.textContent).toContain('Todavía no hay tenencias.');
      await vi.waitFor(() => {
        expect(toastText()).toBe('Cartera cerrada.');
      });
    } finally {
      confirm.restore();
    }
  });
});

describe('busy state', () => {
  it('locks open, save and demo controls while a file read is in flight', async () => {
    const read = deferred<string>();
    const text = vi.fn(() => read.promise);

    dispatchFileChange({ name: 'lento.cartera', size: 10, text });

    expect(root.querySelector('.app')?.getAttribute('aria-busy')).toBe('true');
    const processing = Array.from(root.querySelectorAll<HTMLElement>('[role="status"]')).find(
      (element) => element.textContent === 'Procesando…',
    );
    expect(processing).toBeDefined();
    expect(root.querySelector<HTMLInputElement>('[data-file-input]')?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[data-action="open-file"]')?.disabled).toBe(
      true,
    );
    expect(root.querySelector<HTMLButtonElement>('[data-action="save-file"]')?.disabled).toBe(
      true,
    );
    expect(
      root.querySelector<HTMLButtonElement>('[data-action="create-file"]')?.disabled,
    ).toBe(true);
    expect(
      root.querySelector<HTMLButtonElement>('[data-action="open-settings"]')?.disabled,
    ).toBe(true);

    const demoButtons = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[data-action="show-demo"]'),
    );
    expect(demoButtons).toHaveLength(1);
    expect(demoButtons.every((button) => button.disabled)).toBe(true);
    expect(root.querySelector('[data-action="show-empty"]')).toBeNull();

    read.resolve(completeEncrypted);

    await vi.waitFor(() => {
      expect(root.querySelector('#unlock-form')).not.toBeNull();
    });
    expect(handle?.getState().busy).toBe(false);
    expect(handle?.getState().pendingFileName).toBe('lento.cartera');
    expect(root.querySelector<HTMLButtonElement>('[data-action="open-file"]')?.disabled).toBe(
      false,
    );
    expect(root.querySelector<HTMLButtonElement>('[data-action="save-file"]')?.disabled).toBe(
      false,
    );
    expect(
      root.querySelector<HTMLButtonElement>('[data-action="create-file"]')?.disabled,
    ).toBe(false);
    expect(
      root.querySelector<HTMLButtonElement>('[data-action="open-settings"]')?.disabled,
    ).toBe(false);
  });

  it('disables the error panel open-file action while busy', () => {
    const dashboard = buildDashboard(makeOversellDocument());
    expect(dashboard.error?.code).toBe('OVERSELL');

    const container = document.createElement('div');
    container.innerHTML = renderApp(
      { ...createState(), view: 'real', dashboard, busy: true },
      AS_OF,
    );

    const button = container.querySelector<HTMLButtonElement>(
      '.state-panel--error [data-action="open-file"]',
    );
    expect(button?.disabled).toBe(true);
  });

  it('disables the incomplete panel valuation action while busy', () => {
    const cartera = makeAaplDocument();
    cartera.prices = [];
    const dashboard = buildDashboard(cartera);
    expect(dashboard.incomplete).toHaveLength(1);

    const container = document.createElement('div');
    container.innerHTML = renderApp(
      { ...createState(), view: 'real', dashboard, busy: true },
      AS_OF,
    );

    const button = container.querySelector<HTMLButtonElement>(
      '.state-panel--warning [data-action="open-valuation"]',
    );
    expect(button?.disabled).toBe(true);
  });

  it('disables both settings close controls while busy', () => {
    const container = document.createElement('div');
    container.innerHTML = renderApp(
      { ...createState(), busy: true, drawer: 'settings' },
      AS_OF,
    );

    const closeControls = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-action="close-drawer"]'),
    );
    expect(closeControls).toHaveLength(2);
    expect(closeControls.every((button) => button.disabled)).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>('[data-action="close-file"]')?.disabled,
    ).toBe(true);
  });

  it('restores focus to the open-file control after a read error', async () => {
    const read = deferred<string>();

    dispatchFileChange({ name: 'roto.cartera', size: 10, text: () => read.promise });
    expect(handle?.getState().busy).toBe(true);

    read.reject(new Error('read failed'));

    await vi.waitFor(() => {
      expect(toastText()).toBe('No se pudo leer el archivo.');
    });

    expect(handle?.getState().busy).toBe(false);
    expect(document.activeElement).toBe(root.querySelector('[data-action="open-file"]'));
  });

  it('locks the demo exit control while reading from the demo view', async () => {
    clickAction('show-demo');
    const read = deferred<string>();

    dispatchFileChange({
      name: 'desde-demo.cartera',
      size: 10,
      text: () => read.promise,
    });

    expect(root.querySelector('.app')?.getAttribute('aria-busy')).toBe('true');
    expect(
      root.querySelector<HTMLButtonElement>('[data-action="show-empty"]')?.disabled,
    ).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[data-action="open-file"]')?.disabled).toBe(
      true,
    );
    expect(root.querySelector<HTMLButtonElement>('[data-action="save-file"]')?.disabled).toBe(
      true,
    );

    read.resolve(completeEncrypted);

    await vi.waitFor(() => {
      expect(root.querySelector('#unlock-form')).not.toBeNull();
    });
    expect(handle?.getState().busy).toBe(false);
    expect(handle?.getState().pendingFileName).toBe('desde-demo.cartera');
  });
});

describe('unlock accessibility', () => {
  it('traps Tab and Shift+Tab inside the unlock drawer', async () => {
    await selectFile(completeEncrypted);

    const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) throw new Error('unlock dialog not found');

    const close = dialog.querySelector<HTMLButtonElement>('[data-action="close-drawer"]');
    const passphrase = dialog.querySelector<HTMLInputElement>('[name="passphrase"]');
    const submit = dialog.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!close || !passphrase || !submit) throw new Error('drawer controls not found');

    expect(document.activeElement).toBe(passphrase);

    submit.focus();
    const forward = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(forward);
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);

    close.focus();
    const backward = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(backward);
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(submit);
  });

  it('closes the unlock drawer with Escape when not busy', async () => {
    await selectFile(completeEncrypted);

    pressEscape();

    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(handle?.getState().view).toBe('empty');
    expect(handle?.getState().pendingFileName).toBeNull();
    expect(handle?.getState().drawer).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });

  it('marks a wrong passphrase with alert semantics and refocuses the field', async () => {
    await selectFile(completeEncrypted);
    submitPassphrase('wrong horse battery staple');

    await vi.waitFor(() => {
      expect(root.querySelector('#unlock-error')?.textContent).toBe(
        'No se pudo descifrar. Revisá la passphrase o el archivo.',
      );
    });

    const input = root.querySelector<HTMLInputElement>('[name="passphrase"]');
    const error = root.querySelector<HTMLElement>('#unlock-error');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(input?.getAttribute('aria-invalid')).toBe('true');
    expect(input?.getAttribute('aria-describedby')).toBe('unlock-error');
    expect(document.activeElement).toBe(input);
    expect(handle?.getState().view).toBe('empty');
  });

  it('escapes the pending file name in the unlock drawer', async () => {
    const name = '<img src=x onerror=alert(1)>.cartera';

    await selectFile(completeEncrypted, name);

    expect(handle?.getState().pendingFileName).toBe(name);
    expect(root.querySelector('.unlock-file')?.textContent).toBe(name);
    expect(root.querySelector('img')).toBeNull();

    const html = renderApp(
      { ...createState(), drawer: 'unlock', pendingFileName: name },
      AS_OF,
    );
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x');
  });
});

describe('create accessibility', () => {
  it('marks a mismatched passphrase and returns focus to the create trigger', () => {
    clickAction('create-file');

    const form = root.querySelector<HTMLFormElement>('#create-form');
    const passphrase = root.querySelector<HTMLInputElement>('[name="passphrase"]');
    const confirmation = root.querySelector<HTMLInputElement>(
      '[name="passphraseConfirm"]',
    );
    if (!form || !passphrase || !confirmation) {
      throw new Error('create form not found');
    }

    passphrase.value = PASSPHRASE;
    confirmation.value = 'otra passphrase';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    const error = root.querySelector<HTMLElement>('#create-passphrase-confirm-error');
    const refreshed = root.querySelector<HTMLInputElement>('[name="passphraseConfirm"]');
    expect(error?.textContent).toBe('Las passphrases no coinciden.');
    expect(refreshed?.getAttribute('aria-invalid')).toBe('true');
    expect(refreshed?.getAttribute('aria-describedby')).toBe(
      'create-passphrase-confirm-error',
    );
    expect(document.activeElement).toBe(refreshed);
    expect(handle?.getState().view).toBe('empty');

    pressEscape();

    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(
      root.querySelector('[data-action="create-file"]'),
    );
  });
});

describe('file read epochs', () => {
  it('ignores an older read that resolves after a newer one', async () => {
    const firstRead = deferred<string>();
    const secondRead = deferred<string>();

    dispatchFileChange({
      name: 'primera.cartera',
      size: 10,
      text: () => firstRead.promise,
    });
    dispatchFileChange({
      name: 'segunda.cartera',
      size: 10,
      text: () => secondRead.promise,
    });

    expect(handle?.getState().busy).toBe(true);

    firstRead.resolve(completeEncrypted);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.querySelector('#unlock-form')).toBeNull();
    expect(handle?.getState().pendingFileName).toBeNull();
    expect(handle?.getState().busy).toBe(true);

    secondRead.resolve(noHoldingsEncrypted);
    await vi.waitFor(() => {
      expect(root.querySelector('#unlock-form')).not.toBeNull();
    });

    expect(handle?.getState().pendingFileName).toBe('segunda.cartera');
    expect(root.querySelector('.unlock-file')?.textContent).toBe('segunda.cartera');
    expect(root.textContent).not.toContain('primera.cartera');

    submitPassphrase(PASSPHRASE);
    await vi.waitFor(() => {
      expect(handle?.getState().view).toBe('real');
    });

    expect(handle?.getState().selectedFileName).toBe('segunda.cartera');
    expect(handle?.getState().dashboard?.holdings).toEqual([]);
    expect(root.textContent).toContain('No hay tenencias abiertas.');
    expect(root.textContent).not.toContain('AAPL');
  });
});
