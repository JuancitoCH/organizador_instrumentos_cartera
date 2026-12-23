// @vitest-environment happy-dom
import { TEST_PASSPHRASE } from './support/passphrase';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyCartera, encryptCartera, type CarteraDocument } from '../src/infrastructure/persistence/cartera-file';
import { mountApp, type AppHandle } from '../src/presentation/app';

const NOW = '2026-10-28T12:00:00.000Z';
const TODAY = '2026-10-28';
const PASSPHRASE = TEST_PASSPHRASE;

let root: HTMLElement;
let handle: AppHandle | null = null;
let encrypted = '';

function makeDocument(): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.valuationAsOf = TODAY;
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
  // Not in the bundled directory, so the parser keeps it as an existing instrument.
  document.instruments.push({
    id: 'inst-xyz',
    ticker: 'XYZ1',
    name: 'Local only',
    type: 'other',
    currency: 'ARS',
    unitKind: 'unit',
    unitLabel: 'acciones',
    quoteBasis: 'per_unit',
    dataSource: 'manual',
  });
  document.positions.push({ id: 'pos-aapl', instrumentId: 'inst-aapl', platformId: 'iol' });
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
  return document;
}

beforeAll(async () => {
  if (globalThis.crypto?.subtle === undefined) vi.stubGlobal('crypto', webcrypto);
  encrypted = await encryptCartera(makeDocument(), { passphrase: PASSPHRASE, iterations: 100_000 });
});

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app') as HTMLElement;
  window.localStorage.clear();
  window.sessionStorage.clear();
  // Any price auto-fetch must fail fast instead of reaching the network.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  handle = mountApp(root, { today: TODAY });
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function openSession(): Promise<void> {
  const input = root.querySelector<HTMLInputElement>('[data-file-input]');
  const file = { name: 'c.cartera', size: encrypted.length, text: async () => encrypted };
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input?.dispatchEvent(new Event('change', { bubbles: true }));
  await vi.waitFor(() => expect(root.querySelector('#unlock-form')).not.toBeNull());
  const pass = root.querySelector<HTMLInputElement>('[name="passphrase"]');
  if (pass) pass.value = PASSPHRASE;
  root
    .querySelector('#unlock-form')
    ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(handle?.getState().view).toBe('real'));
}

function openOperation(): void {
  root.querySelector<HTMLElement>('[data-action="open-operation"]')?.click();
}

function say(phrase: string): void {
  const input = root.querySelector<HTMLInputElement>('#assistant-phrase');
  expect(input).not.toBeNull();
  if (input) input.value = phrase;
  root
    .querySelector('#assistant-form')
    ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function value(name: string): string {
  return root.querySelector<HTMLInputElement>(`#real-operation-form [name="${name}"]`)?.value ?? '';
}

function marked(name: string): boolean {
  return (
    root
      .querySelector(`#real-operation-form [name="${name}"]`)
      ?.hasAttribute('data-assistant-filled') ?? false
  );
}

function status(): string {
  return root.querySelector('[data-assistant-status]')?.textContent ?? '';
}

describe('assistant box', () => {
  it('renders in the new-operation drawer but not when editing', async () => {
    await openSession();
    openOperation();
    expect(root.querySelector('#assistant-form')).not.toBeNull();
    expect(status()).toContain('Escribí o dictá la operación');

    root.querySelector<HTMLElement>('[data-action="close-drawer"]')?.click();
    root.querySelector<HTMLElement>('[data-action="edit-operation"]')?.click();
    expect(root.querySelector('#real-operation-form')).not.toBeNull();
    expect(root.querySelector('#assistant-form')).toBeNull();
  });

  it('fills the form from a phrase without saving the operation', async () => {
    await openSession();
    openOperation();
    const lotsBefore = root.querySelectorAll('[data-action="edit-operation"]').length;
    say('compré 10 Amazon en dólares MEP a 1,85 ayer');

    expect(root.querySelector<HTMLInputElement>('[name="side"][value="buy"]')?.checked).toBe(true);
    expect(value('instrument')).toBe('__new__');
    expect(value('ticker')).toBe('AMZND');
    expect(value('quantity')).toBe('10');
    expect(value('price')).toBe('1,85');
    expect(value('date')).toBe('2026-10-27');
    expect(value('instrumentCurrency')).toBe('USD');
    expect(marked('ticker')).toBe(true);
    expect(marked('quantity')).toBe(true);
    expect(status()).toContain('Entendí:');
    expect(status()).toContain('Revisá y guardá.');

    // Still in the drawer, nothing recorded.
    expect(handle?.getState().drawer).toBe('operation');
    const confirm = vi.fn(() => true);
    window.confirm = confirm;
    root.querySelector<HTMLElement>('[data-action="close-drawer"]')?.click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(root.querySelectorAll('[data-action="edit-operation"]').length).toBe(lotsBefore);
  });

  it('leaves the form untouched when it understands nothing', async () => {
    await openSession();
    openOperation();
    say('hola qué tal');
    expect(status()).toContain('No entendí la operación');
    expect(value('quantity')).toBe('');
    expect(root.querySelector('[data-assistant-filled]')).toBeNull();
  });

  it('selects an existing instrument and platform', async () => {
    await openSession();
    openOperation();
    say('vendí 5 AAPL a 20.000 en IOL');
    expect(root.querySelector<HTMLInputElement>('[name="side"][value="sell"]')?.checked).toBe(true);
    expect(value('instrument')).toBe('inst-aapl');
    expect(value('platform')).toBe('iol');
    expect(value('quantity')).toBe('5');
    expect(value('price')).toBe('20000');
  });

  it('removes the mark when the user edits a filled field', async () => {
    await openSession();
    openOperation();
    say('compré 10 Amazon MEP a 1,85');
    const quantity = root.querySelector<HTMLInputElement>('#real-operation-form [name="quantity"]');
    expect(quantity?.hasAttribute('data-assistant-filled')).toBe(true);
    if (quantity) quantity.value = '12';
    quantity?.dispatchEvent(new Event('input', { bubbles: true }));
    expect(quantity?.hasAttribute('data-assistant-filled')).toBe(false);
    expect(marked('price')).toBe(true);
  });
});

function fakeRecognition(options: { onDevice: boolean; available?: string }) {
  class FakeRecognition {
    static last: FakeRecognition | null = null;
    static starts = 0;
    static available?: (opts: unknown) => Promise<string>;
    lang = '';
    interimResults = false;
    continuous = true;
    maxAlternatives = 0;
    onresult: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    constructor() {
      FakeRecognition.last = this;
    }
    start(): void {
      FakeRecognition.starts += 1;
    }
    stop(): void {}
    abort(): void {}
  }
  if (options.onDevice) {
    Object.defineProperty(FakeRecognition.prototype, 'processLocally', {
      value: false,
      writable: true,
      configurable: true,
    });
  }
  if (options.available !== undefined) {
    const answer = options.available;
    FakeRecognition.available = async () => answer;
  }
  (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;
  return FakeRecognition;
}

describe('assistant dictation', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  });

  it('keeps the mic hidden without SpeechRecognition', async () => {
    await openSession();
    openOperation();
    expect(root.querySelector<HTMLElement>('[data-action="assistant-dictate"]')?.hidden).toBe(true);
  });

  it('keeps the mic hidden and never starts without on-device support', async () => {
    const Fake = fakeRecognition({ onDevice: false });
    await openSession();
    openOperation();
    const mic = root.querySelector<HTMLElement>('[data-action="assistant-dictate"]');
    expect(mic?.hidden).toBe(true);
    mic?.click();
    expect(Fake.starts).toBe(0);
    expect(status()).toContain('sin conexión no está disponible');
  });

  it('treats a language that is not installed as unavailable', async () => {
    const Fake = fakeRecognition({ onDevice: true, available: 'unavailable' });
    await openSession();
    openOperation();
    root.querySelector<HTMLElement>('[data-action="assistant-dictate"]')?.click();
    await vi.waitFor(() => expect(status()).toContain('sin conexión no está disponible'));
    expect(Fake.starts).toBe(0);
  });

  it('maps language-not-supported to the offline message', async () => {
    const Fake = fakeRecognition({ onDevice: true });
    await openSession();
    openOperation();
    root.querySelector<HTMLElement>('[data-action="assistant-dictate"]')?.click();
    Fake.last?.onerror?.({ error: 'language-not-supported' });
    expect(status()).toContain('sin conexión no está disponible');
  });

  it('applies a final dictation result', async () => {
    const Fake = fakeRecognition({ onDevice: true, available: 'available' });
    await openSession();
    openOperation();
    const mic = root.querySelector<HTMLElement>('[data-action="assistant-dictate"]');
    expect(mic?.hidden).toBe(false);
    mic?.click();
    await vi.waitFor(() => expect(Fake.starts).toBe(1));
    const recognition = Fake.last as unknown as {
      lang: string;
      processLocally: boolean;
      onresult: (event: unknown) => void;
    };
    expect(recognition.lang).toBe('es-AR');
    expect(recognition.processLocally).toBe(true);
    expect(mic?.getAttribute('aria-pressed')).toBe('true');

    recognition.onresult({
      results: [{ isFinal: true, 0: { transcript: 'compré 3 AAPL a 20.000' } }],
    });
    expect(mic?.getAttribute('aria-pressed')).toBe('false');
    expect(value('quantity')).toBe('3');
    expect(value('instrument')).toBe('inst-aapl');
  });

  it('stops dictating when the view changes', async () => {
    const Fake = fakeRecognition({ onDevice: true });
    const abort = vi.spyOn(Fake.prototype, 'abort');
    await openSession();
    openOperation();
    root.querySelector<HTMLElement>('[data-action="assistant-dictate"]')?.click();
    expect(Fake.starts).toBe(1);
    // Closing the drawer repaints the app, which must abort the recognition.
    root.querySelector<HTMLElement>('[data-action="close-drawer"]')?.click();
    expect(abort).toHaveBeenCalled();
  });
});

describe('assistant inference from the portfolio', () => {
  it('infers the platform of a held instrument and says why', async () => {
    await openSession();
    openOperation();
    say('vendí 5 AAPL');
    expect(value('platform')).toBe('iol');
    expect(status()).toContain('IOL (tenencia)');
    expect(status()).not.toContain('Falta: plataforma');
  });

  it('fills the held quantity for "vendí todo"', async () => {
    await openSession();
    openOperation();
    say('vendí todo AAPL');
    expect(value('quantity')).toBe('10');
    expect(status()).toContain('todo (10)');
    expect(status()).not.toContain('Falta: cantidad');
  });

  it('still says it did not understand garbage', async () => {
    await openSession();
    openOperation();
    say('asdf qwer');
    expect(status()).toContain('No entendí la operación');
  });
});

describe('assistant dictation biasing', () => {
  class FakePhrase {
    constructor(
      public phrase: string,
      public boost: number,
    ) {}
  }
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).SpeechRecognitionPhrase;
  });

  it('gives the recognizer the portfolio vocabulary', async () => {
    const Fake = fakeRecognition({ onDevice: true });
    Object.defineProperty(Fake.prototype, 'phrases', { value: [], writable: true, configurable: true });
    (window as unknown as Record<string, unknown>).SpeechRecognitionPhrase = FakePhrase;
    await openSession();
    openOperation();
    root.querySelector<HTMLElement>('[data-action="assistant-dictate"]')?.click();
    expect(Fake.starts).toBe(1);
    const phrases = (Fake.last as unknown as { phrases: FakePhrase[] }).phrases;
    expect(phrases.length).toBeGreaterThan(0);
    expect(phrases.every((item) => item instanceof FakePhrase)).toBe(true);
    expect(phrases.some((item) => item.phrase.toLowerCase().includes('aapl'))).toBe(true);
  });

  it('restarts once without phrases on phrases-not-supported, still on-device', async () => {
    const Fake = fakeRecognition({ onDevice: true });
    Object.defineProperty(Fake.prototype, 'phrases', { value: [], writable: true, configurable: true });
    (window as unknown as Record<string, unknown>).SpeechRecognitionPhrase = FakePhrase;
    await openSession();
    openOperation();
    root.querySelector<HTMLElement>('[data-action="assistant-dictate"]')?.click();
    expect(Fake.starts).toBe(1);
    Fake.last?.onerror?.({ error: 'phrases-not-supported' } as never);
    expect(Fake.starts).toBe(2);
    const second = Fake.last as unknown as { phrases: unknown[]; processLocally: boolean };
    expect(second.phrases).toEqual([]);
    expect(second.processLocally).toBe(true);
    // A second failure does not loop.
    Fake.last?.onerror?.({ error: 'phrases-not-supported' } as never);
    expect(Fake.starts).toBe(2);
  });
});

describe('assistant corrections', () => {
  it('does not fill a price stated in another currency than the instrument', async () => {
    await openSession();
    openOperation();
    say('compré 5 XYZ1 a 10 dólares en IOL');
    expect(value('instrument')).toBe('inst-xyz');
    expect(value('price')).toBe('');
    expect(status()).toContain('El precio dicho está en USD pero XYZ1 cotiza en ARS: revisalo.');
  });

  it('does not fill a conflicting price for a directory instrument', async () => {
    await openSession();
    openOperation();
    say('compré 10 AMZND a 25000 pesos');
    expect(value('ticker')).toBe('AMZND');
    expect(value('price')).toBe('');
    expect(status()).toContain('revisalo');
  });

  it('clears fields from the previous phrase that the next one does not set', async () => {
    await openSession();
    openOperation();
    say('compré 10 Amazon MEP a 1,85 ayer');
    expect(value('date')).toBe('2026-10-27');
    expect(value('price')).toBe('1,85');
    say('vendí 5 AAPL');
    expect(root.querySelector<HTMLInputElement>('[name="side"][value="sell"]')?.checked).toBe(true);
    expect(value('instrument')).toBe('inst-aapl');
    expect(value('quantity')).toBe('5');
    expect(value('price')).toBe('');
    expect(value('ticker')).toBe('');
    expect(marked('price')).toBe(false);
    expect(marked('ticker')).toBe(false);
  });

  it('fetches the current quote for an existing instrument without a price', async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error('offline')));
    vi.stubGlobal('fetch', fetchMock);
    await openSession();
    openOperation();
    say('vendí 4 AAPL en IOL');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('data912');
  });

  it('labels alternatives by listing, clears a price in another currency and keeps focus', async () => {
    await openSession();
    openOperation();
    say('compré 10 Amazon MEP a 1,85');
    const buttons = root.querySelectorAll<HTMLElement>('[data-action="assistant-alternative"]');
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(button.textContent).toMatch(/^¿Era \S+ · .+\?$/);

    const other = Array.from(buttons).find((button) => {
      const symbol = button.dataset.symbol ?? '';
      return symbol !== 'AMZND' && /^[A-Z]+$/.test(symbol);
    });
    expect(other).toBeDefined();
    other?.click();
    expect(value('price')).not.toBe('1,85');
    expect(marked('price')).toBe(false);
    expect(document.activeElement?.id).toBe('assistant-phrase');
  });
});

describe('assistant stale prices and "todo"', () => {
  it('drops an auto-fetched price when the next phrase changes the instrument', async () => {
    await openSession();
    openOperation();
    say('vendí 4 AAPL en IOL');
    const price = root.querySelector<HTMLInputElement>('#real-operation-form [name="price"]');
    // The assistant marks the quote it asks for as automatic.
    expect(price?.dataset.autoTicker).toBe('AAPL');
    if (price) price.value = '87200';

    say('compré 5 XYZ1 en IOL');
    expect(value('instrument')).toBe('inst-xyz');
    expect(value('price')).toBe('');
  });

  it('keeps a price the user typed when the instrument changes', async () => {
    await openSession();
    openOperation();
    say('vendí 4 AAPL en IOL');
    const price = root.querySelector<HTMLInputElement>('#real-operation-form [name="price"]');
    if (price) {
      price.value = '999';
      delete price.dataset.autoTicker;
    }
    say('compré 5 XYZ1 en IOL');
    expect(value('price')).toBe('999');
  });

  it('clears the quantity of "vendí todo" when an alternative has no holding', async () => {
    await openSession();
    openOperation();
    say('vendí todo Amazon MEP en IOL');
    const other = Array.from(
      root.querySelectorAll<HTMLElement>('[data-action="assistant-alternative"]'),
    )[0];
    expect(other).toBeDefined();
    const quantity = root.querySelector<HTMLInputElement>('#real-operation-form [name="quantity"]');
    if (quantity) quantity.value = '77';
    other?.click();
    expect(value('quantity')).toBe('');
    expect(status()).toContain('Completá la cantidad');
  });
});
