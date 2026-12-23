import Decimal from 'decimal.js';
import type { Currency, Instrument, InstrumentType, QuoteBasis } from '../domain/types';
import {
  Data912Client,
  Data912Error,
  cclReference,
  fetchInstrumentQuotes,
  mepReference,
  type Data912QuoteTarget,
} from '../infrastructure/market/data912';
import { data912PanelFor } from '../domain/instrument-panel';
import {
  findInstrument,
  searchInstruments,
  type DirectoryEntry,
} from '../application/instruments/directory';
import {
  isPayoutPhrase,
  parseOperationPhrase,
  parsePayoutPhrase,
  type PayoutPhraseMissing,
  type MissingField,
  type ParsedOperation,
  type PhraseContext,
} from '../application/assistant/parse';
import { speechPhrases } from '../application/assistant/vocabulary';
import {
  ArgentinaDatosClient,
  ArgentinaDatosError,
  FCI_CATEGORY_LABELS,
  fciQuotesFor,
  fetchFciCatalog,
  fundKey,
  type FciFundQuote,
} from '../infrastructure/market/argentinadatos';
import {
  availableSteps,
  hasSeenTour,
  markTourSeen,
  startTour,
  TOUR_STEPS,
  type TourHandle,
} from './tour';
import { carteraProtection, isCarteraError, type CarteraErrorCode } from '../infrastructure/persistence/cartera-file';
import { demoDashboard, demoInstrumentOptions, demoNativeValue } from './demo';
import { downloadCartera } from '../infrastructure/persistence/cartera-file/download';
import {
  pickOpenHandle,
  pickSaveHandle,
  supportsFilePickers,
  writeCarteraFile,
  type CarteraFileHandle,
} from '../infrastructure/persistence/cartera-file/file-access';
import {
  formatArs,
  formatDate,
  formatDateTime,
  formatNativePrice,
  formatQuantity,
  formatUnitPrice,
  formatUsd,
  toInputNumber,
  todayIso,
} from './format';
import {
  data912Instruments,
  fciInstruments,
  MarketRefreshError,
  refreshableInstruments,
} from '../application/use-cases/market-refresh';
import {
  buildOperationCatalog,
  buildOperationDraft,
  buildOperationLedger,
  OperationInputError,
  parseDecimalInput,
  type InstrumentSelection,
  type OperationCatalog,
  type OperationField,
  type OperationInput,
  type PlatformSelection,
} from '../application/use-cases/operations';
import {
  applyCashDelta,
  defaultMovesCash,
  reverseCashDelta,
  toCashDelta,
} from '../application/use-cases/cash';
import {
  buildPayoutCatalog,
  buildPayoutDraft,
  buildPayoutLedger,
  PayoutInputError,
  type PayoutField,
  type PayoutInput,
} from '../application/use-cases/payouts';
import type { PayoutKind } from '../domain/types';
import { cashHintText, fxHintText, PAYOUT_FX_MISSING, payoutDefaults } from './payout-form';
import { buildMovementsCsv } from '../application/queries/export-csv';
import { HOLDINGS_SORT_KEYS, type HoldingsSortKey } from '../application/queries/holdings-sort';
import { downloadCsv } from '../infrastructure/persistence/cartera-file/download';
import { kindHint } from './payout-view';
import { CarteraSession, withCarteraExtension } from './session';
import {
  createMarketState,
  createState,
  DEFAULT_CREATE_FILE_NAME,
  type CreateError,
  type CreateField,
  type Drawer,
  type ProtectError,
  type Theme,
  type UiState,
} from './state';
import {
  buildValuationDraft,
  ValuationInputError,
  type ValuationField,
  type ValuationInput,
} from '../application/use-cases/valuation';
import {
  directoryKindLabel,
  escapeHtml,
  CREATE_PLAIN_HINT,
  CREATE_PROTECT_HINT,
  PRICE_UNIT_LABELS,
  renderComboOptions,
  renderDrawer,
  renderLedger,
  renderLedgerPanel,
  renderMasthead,
  renderPreviewHint,
  renderComposition,
  renderOperationRows,
  operationsCountText,
  renderRail,
  themeIcon,
} from './views';
import { nativeValueDecimal } from '../domain/units';
import {
  buildPerformanceView,
  PERFORMANCE_RANGES,
  type LedgerTab,
} from '../application/queries/performance';
import { buildChartGeometry, chartValueText, type ChartSample } from './performance-view';

/** Default currency and quote basis implied by each instrument type. */
const TYPE_DEFAULTS: Partial<Record<InstrumentType, { currency: Currency; quoteBasis: QuoteBasis }>> = {
  cedear: { currency: 'ARS', quoteBasis: 'per_unit' },
  stock_ar: { currency: 'ARS', quoteBasis: 'per_unit' },
  stock_us: { currency: 'USD', quoteBasis: 'per_unit' },
  etf: { currency: 'USD', quoteBasis: 'per_unit' },
  bond: { currency: 'ARS', quoteBasis: 'per_100_vn' },
  note: { currency: 'ARS', quoteBasis: 'percent_of_par' },
  fci: { currency: 'ARS', quoteBasis: 'per_cuotaparte' },
};

/** Minimal Web Speech API surface (no lib typings needed). */
interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
}

interface SpeechRecognitionEventLike {
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  phrases?: unknown[];
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike;
  available?(options: { langs: string[]; processLocally: boolean }): Promise<string>;
  install?(options: { langs: string[]; processLocally: boolean }): Promise<boolean>;
}

const DICTATION_OPTIONS = { langs: ['es-AR'], processLocally: true };
const DICTATION_UNAVAILABLE =
  'El dictado sin conexión no está disponible en este navegador. Escribí la frase.';

/** Only on-device recognition is allowed (D23): no constructor, no mic. */
function speechRecognitionCtor(): SpeechRecognitionCtor | null {
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  const Ctor = scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
  if (Ctor === null || !('processLocally' in Ctor.prototype)) return null;
  return Ctor;
}

const PLATFORM_SOURCE_LABELS: Record<'holding' | 'only' | 'recent', string> = {
  holding: 'tenencia',
  only: 'única plataforma',
  recent: 'última usada',
};

const PAYOUT_MISSING_LABELS: Record<PayoutPhraseMissing, string> = {
  instrument: 'instrumento',
  platform: 'plataforma',
  amount: 'importe',
  date: 'fecha',
};

const ASSISTANT_MISSING_LABELS: Record<MissingField, string> = {
  side: 'tipo',
  quantity: 'cantidad',
  instrument: 'instrumento',
  platform: 'plataforma',
  price: 'precio',
  date: 'fecha',
};

function fciOptionLabel(quote: FciFundQuote): string {
  return `${FCI_CATEGORY_LABELS[quote.category]} · ${quote.currency} · ${formatDate(quote.date)}`;
}

/** A short, editable ticker for a fund: "Mercado Fondo - Clase A" -> "MERCADO FONDO A". */
export function tickerFromFund(fund: string): string {
  return fund
    .replace(/\s*-\s*clase\s+/i, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .slice(0, 30)
    .trim();
}

function findFund(catalog: readonly FciFundQuote[], text: string): FciFundQuote | undefined {
  const key = fundKey(text);
  return key === '' ? undefined : catalog.find((quote) => fundKey(quote.fund) === key);
}

function isFciMode(form: HTMLFormElement): boolean {
  return fieldValue(form, 'instrument') === '__new__' && fieldValue(form, 'instrumentSource') === 'fci';
}

function isQuoteBasis(value: string | undefined): value is QuoteBasis {
  return value !== undefined && Object.hasOwn(PRICE_UNIT_LABELS, value);
}

/** "Efectivo después" preview row, empty when the cash box is unticked. */
function cashAfterRow(form: HTMLFormElement, signedUsd: Decimal | null): string {
  const moves = form.querySelector<HTMLInputElement>('[name="movesCash"]')?.checked === true;
  if (!moves || signedUsd === null) return '';

  // An edit replaces the amount it had already moved.
  const reversed = reverseCashDelta(form.dataset.cashUsd ?? '0', form.dataset.oldDelta || undefined);
  const after = applyCashDelta(reversed.toFixed(), toCashDelta(signedUsd));
  return `<div data-cash-after><dt>Efectivo después:</dt> <dd class="${
    after.isNegative() && !after.isZero() ? 'neg' : ''
  }">${formatUsd(after)}</dd></div>`;
}

/**
 * Live "what will this operation cost" preview for the real operation form.
 * Uses the engine's quote-basis math; FX falls back to the effective rate shown
 * as the placeholder, so the preview matches what a blank FX would record.
 */
function updateRealOperationPreview(form: HTMLFormElement, currency: Currency, basis: QuoteBasis): void {
  const preview = form.querySelector<HTMLElement>('[data-real-operation-preview]');
  if (!preview) return;

  const quantity = parseDecimalInput(fieldValue(form, 'quantity'));
  const price = parseDecimalInput(fieldValue(form, 'price'));
  const feesRaw = fieldValue(form, 'fees').trim();
  const fees = feesRaw === '' ? new Decimal(0) : parseDecimalInput(feesRaw);
  if (!quantity || quantity.lte(0) || !price || price.lte(0)) {
    preview.innerHTML = previewMessage('Completá cantidad y precio para ver el total.');
    return;
  }
  if (!fees || fees.lt(0)) {
    preview.innerHTML = previewMessage('Las comisiones deben ser un número mayor o igual a cero.');
    return;
  }

  const side = form.querySelector<HTMLInputElement>('input[name="side"]:checked')?.value ?? 'buy';
  const gross = nativeValueDecimal(quantity, price, basis);
  const total = side === 'sell' ? gross.minus(fees) : gross.plus(fees);
  const fmt = currency === 'ARS' ? formatArs : formatUsd;
  const fxInput = form.querySelector<HTMLInputElement>('[name="fx"]');
  const fx =
    currency === 'ARS'
      ? parseDecimalInput(fxInput?.value.trim() || fxInput?.placeholder || '')
      : null;
  const usdLine =
    currency === 'USD'
      ? ''
      : fx && fx.gt(0)
        ? `<div><dt>Equivale a</dt><dd>${formatUsd(total.div(fx))}</dd></div>`
        : '<div><dt>Equivale a</dt><dd class="preview-missing">Falta el dólar</dd></div>';

  const totalUsd = currency === 'USD' ? total : fx && fx.gt(0) ? total.div(fx) : null;
  const cashRow = cashAfterRow(
    form,
    totalUsd === null ? null : side === 'sell' ? totalUsd : totalUsd.negated(),
  );

  preview.innerHTML = `<dl class="preview-grid">
    <div><dt>Bruto</dt><dd>${fmt(gross)}</dd></div>
    <div><dt>Comisiones</dt><dd>${fmt(fees)}</dd></div>
    <div class="preview-total"><dt>${side === 'sell' ? 'Neto a cobrar' : 'Total a pagar'}</dt><dd>${fmt(total)}</dd></div>
    ${usdLine}
    ${cashRow}
  </dl>`;
}

const THEME_KEY = 'cartera.theme';
const MAX_FILE_BYTES = 50 * 1024 * 1024;

const CARTERA_ERROR_MESSAGES: Record<CarteraErrorCode, string> = {
  DECRYPT_FAILED: 'No se pudo descifrar. Revisá la passphrase o el archivo.',
  PASSPHRASE_TOO_WEAK: 'La passphrase debe tener al menos 8 caracteres.',
  UNSUPPORTED_VERSION: 'El archivo usa una versión no compatible con esta app.',
  INVALID_FORMAT: 'El archivo no es una cartera válida.',
  INVALID_DOCUMENT: 'El archivo contiene datos de cartera inválidos.',
  FILE_TOO_LARGE: 'El archivo supera el límite de 50 MB.',
  UNSUPPORTED_ENCRYPTION: 'El archivo usa una protección no compatible con esta app.',
  WRONG_PROTECTION: 'El archivo no coincide con el tipo de protección esperado.',
  CRYPTO_UNAVAILABLE: 'Este navegador no permite descifrar archivos.',
  INVALID_KDF: 'El archivo usa un cifrado no compatible o está dañado.',
  INVALID_CIPHER: 'El archivo usa un cifrado no compatible o está dañado.',
  INVALID_PAYLOAD: 'El archivo está dañado o incompleto.',
};
const THEME_ORDER: Theme[] = ['light', 'dark', 'system'];
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const THEME_LABELS: Record<Theme, string> = {
  light: 'claro',
  dark: 'oscuro',
  system: 'sistema',
};

/** Pure full-page render. The DOM shell owns every side effect. */
export function renderApp(state: UiState, today = todayIso()): string {
  return `<div class="app"${state.busy ? ' aria-busy="true"' : ''} tabindex="-1">
    ${state.busy ? '<p class="sr-only" role="status">Procesando…</p>' : ''}
    ${renderMasthead(state, today)}
    <main class="workspace">
      ${renderLedger(state, today)}
      ${renderRail(state)}
    </main>
    ${renderDrawer(state, today)}
    <div class="toast" role="status" aria-live="polite" data-toast></div>
  </div>`;
}

function readStoredTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  } catch {
    // Storage can be unavailable in private or file contexts.
  }
  return 'system';
}

function persistTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // A blocked storage API must not break the interface.
  }
}

function resolveTheme(theme: Theme, media: MediaQueryList | null): 'light' | 'dark' {
  if (theme !== 'system') return theme;
  return media?.matches ? 'dark' : 'light';
}

function applyTheme(theme: Theme, media: MediaQueryList | null): void {
  const resolved = resolveTheme(theme, media);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.setProperty('color-scheme', resolved);
}

/** Maps storage failures to the Spanish copy shown by the UI. */
export function carteraErrorMessage(error: unknown): string {
  if (isCarteraError(error)) {
    return CARTERA_ERROR_MESSAGES[error.code];
  }
  return 'No se pudo abrir la cartera.';
}

function data912ErrorMessage(error: unknown): string {
  if (error instanceof Data912Error) {
    switch (error.code) {
      case 'RATE_LIMITED':
        return 'Data912 limitó las consultas. Probá más tarde.';
      case 'TIMEOUT':
        return 'Data912 tardó demasiado en responder.';
      case 'NETWORK_ERROR':
        return 'No se pudo conectar con Data912.';
      case 'HTTP_ERROR':
        return 'Data912 respondió con un error.';
      case 'NO_DATA':
        return 'Data912 no devolvió cotizaciones.';
      default:
        return 'Data912 devolvió una respuesta inválida.';
    }
  }
  if (error instanceof ArgentinaDatosError) {
    switch (error.code) {
      case 'RATE_LIMITED':
        return 'ArgentinaDatos limitó las consultas. Probá más tarde.';
      case 'TIMEOUT':
        return 'ArgentinaDatos tardó demasiado en responder.';
      case 'NETWORK_ERROR':
        return 'No se pudo conectar con ArgentinaDatos.';
      default:
        return 'ArgentinaDatos respondió con un error.';
    }
  }
  if (error instanceof MarketRefreshError) {
    switch (error.code) {
      case 'NO_QUOTES':
        return 'No hay cotizaciones nuevas para las tenencias.';
      case 'DATE_BEFORE_VALUATION':
        return 'La cartera ya está valuada en una fecha posterior.';
      default:
        return 'La fecha de actualización no es válida.';
    }
  }
  return 'No se pudieron actualizar los precios.';
}

function safeReference(read: () => string): string | null {
  try {
    return read();
  } catch {
    return null;
  }
}

function fieldValue(form: HTMLFormElement, name: string): string {
  const elements = form.querySelectorAll<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >(`[name="${name}"]`);
  if (elements.length === 1) return elements[0]?.value ?? '';

  for (const element of elements) {
    if (element instanceof HTMLInputElement && element.type === 'radio') {
      if (element.checked) return element.value;
      continue;
    }
    return element.value;
  }

  return '';
}

/** Client-side gate before a session exists; storage still validates on save. */
function validatePassphraseFields(
  passphrase: string,
  confirmation: string,
): ProtectError | null {
  if (passphrase.trim().length < 8) {
    return {
      field: 'passphrase',
      message: 'La passphrase debe tener al menos 8 caracteres.',
    };
  }
  if (passphrase.length > 1024) {
    return {
      field: 'passphrase',
      message: 'La passphrase no puede superar los 1024 caracteres.',
    };
  }
  if (passphrase !== confirmation) {
    return { field: 'passphraseConfirm', message: 'Las passphrases no coinciden.' };
  }
  return null;
}

function validateCreateFields(
  fileName: string,
  passphrase: string,
  confirmation: string,
  protect = true,
): CreateError | null {
  if (!fileName.trim()) {
    return { field: 'fileName', message: 'Ingresá un nombre de archivo.' };
  }
  return protect ? validatePassphraseFields(passphrase, confirmation) : null;
}

function previewMessage(message: string): string {
  return `<p class="preview-hint">${message}</p>`;
}

function updateOperationPreview(form: HTMLFormElement): void {
  const preview = form.querySelector<HTMLElement>('[data-operation-preview]');
  if (!preview) return;

  const currency = fieldValue(form, 'currency');
  const fxField = form.querySelector<HTMLElement>('[data-fx-field]');
  const fxInput = form.querySelector<HTMLInputElement>('[name="fx"]');
  if (fxField) fxField.hidden = currency !== 'ARS';
  if (fxInput) fxInput.disabled = currency !== 'ARS';

  const instrument =
    demoInstrumentOptions.find((option) => option.id === fieldValue(form, 'instrument')) ??
    demoInstrumentOptions[0];
  const priceHint = form.querySelector<HTMLElement>('[data-price-hint]');
  if (instrument && priceHint) priceHint.textContent = instrument.priceUnitLabel;
  if (!instrument) return;

  const quantity = parseDecimalInput(fieldValue(form, 'quantity'));
  const price = parseDecimalInput(fieldValue(form, 'price'));
  const feesRaw = fieldValue(form, 'fees').trim();
  const fees = feesRaw ? parseDecimalInput(feesRaw) : new Decimal(0);
  const fx = parseDecimalInput(fieldValue(form, 'fx'));

  if (!quantity || quantity.lte(0) || !price || price.lte(0)) {
    preview.innerHTML = renderPreviewHint();
    return;
  }

  if (feesRaw && !fees) {
    preview.innerHTML = previewMessage('Las comisiones deben ser un número válido.');
    return;
  }

  if (!fees || fees.lt(0)) {
    preview.innerHTML = previewMessage('Las comisiones no pueden ser negativas.');
    return;
  }

  if (currency === 'ARS' && (!fx || fx.lte(0))) {
    preview.innerHTML = previewMessage('Ingresá un FX mayor a cero para convertir a USD.');
    return;
  }

  const nativeValue = demoNativeValue(quantity, price, instrument.quoteBasis);
  const valueUsd = currency === 'ARS' && fx ? nativeValue.div(fx) : nativeValue;
  const feesUsd = currency === 'ARS' && fx ? fees.div(fx) : fees;
  const side = form.querySelector<HTMLInputElement>('input[name="side"]:checked')?.value ?? 'buy';
  const total = side === 'sell' ? valueUsd.minus(feesUsd) : valueUsd.plus(feesUsd);
  const nativeLabel = currency === 'ARS' ? formatArs(nativeValue) : formatUsd(nativeValue);

  preview.innerHTML = `<dl class="preview-grid">
    <div><dt>Valor nativo</dt><dd>${nativeLabel}</dd></div>
    <div><dt>Valor en USD</dt><dd>${formatUsd(valueUsd)}</dd></div>
    <div><dt>Comisiones</dt><dd>${formatUsd(feesUsd)}</dd></div>
    <div class="preview-total"><dt>Total estimado</dt><dd>${formatUsd(total)}</dd></div>
  </dl>
  <p class="preview-note">${
    side === 'sell' ? 'Venta: las comisiones se descuentan.' : 'Compra: las comisiones se suman.'
  }</p>`;
}

export interface MountOptions {
  today?: string;
  /** Show the guided tour on first visit. Off by default so tests stay deterministic. */
  autoTour?: boolean;
}

export interface AppHandle {
  destroy: () => void;
  getState: () => Readonly<UiState>;
}

export function mountApp(root: HTMLElement, options: MountOptions = {}): AppHandle {
  let today = options.today ?? todayIso();
  /** A tab left open overnight must not date today's prices yesterday. */
  const syncToday = (): void => {
    if (options.today === undefined) today = todayIso();
  };
  const state = createState(readStoredTheme());
  const media =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;

  let restoreAction: string | null = null;
  let toastTimer: number | undefined;
  let session: CarteraSession | null = null;
  let pendingFileText: string | null = null;
  /** Handle of `pendingFileText`, when it came from the file picker. */
  let pendingFileHandle: CarteraFileHandle | null = null;
  /** Where "Guardar" writes the open session. Never persisted. */
  let fileHandle: CarteraFileHandle | null = null;
  let pickingFile = false;
  let sessionEpoch = 0;
  let fileEpoch = 0;
  let tour: TourHandle | null = null;
  /** The search result the user chose; cleared when they type a different ticker. */
  let pickedInstrument: DirectoryEntry | null = null;
  let comboResults: DirectoryEntry[] = [];
  let comboActive = -1;
  /** True while the assistant drives the form, so its events do not clear its own marks. */
  let applyingAssistant = false;
  let assistantAlternatives: DirectoryEntry[] = [];
  let recognition: SpeechRecognitionLike | null = null;
  /** Bumped by stopDictation so a pending availability check cannot start late. */
  let dictationEpoch = 0;
  let dictationPending = false;
  /** Currency the assistant's price was stated in, to detect a wrong listing. */
  let assistantPriceCurrency: 'ARS' | 'USD' | null = null;
  /** The last phrase said "all" (sell everything) without a fixed quantity. */
  let assistantQuantityAll = false;
  /** Fields the user chose by hand: defaults never override them again. */
  let operationCashTouched = false;
  let payoutTouched = { kind: false, currency: false, cash: false };
  /** The open form holds something the user would lose by closing it. */
  let drawerTouched = false;

  const syncLedgers = (): void => {
    state.operationLedger =
      state.view === 'real' && session !== null
        ? buildOperationLedger(session.getDocument())
        : null;
    state.payoutLedger =
      state.view === 'real' && session !== null ? buildPayoutLedger(session.getDocument()) : null;
    state.payoutCatalog =
      state.view === 'real' && session !== null ? buildPayoutCatalog(session.getDocument()) : null;
  };

  let painted: { view: string | null; drawer: Drawer } = { view: null, drawer: null };
  /** Tells the CSS what just appeared, so repainting the same screen does not animate. */
  const markEntrances = (): void => {
    root.dataset.entering = [
      state.view === painted.view ? '' : 'view',
      state.drawer === null || state.drawer === painted.drawer ? '' : 'drawer',
    ]
      .filter((name) => name !== '')
      .join(' ');
    painted = { view: state.view, drawer: state.drawer };
  };

  const paint = (): void => {
    syncToday();
    syncLedgers();
    stopDictation();
    markEntrances();
    root.innerHTML = renderApp(state, today);
    applyTheme(state.theme, media);
    const mic = root.querySelector<HTMLElement>('[data-action="assistant-dictate"]');
    if (mic) mic.hidden = speechRecognitionCtor() === null;
  };

  /**
   * Repaints everything behind an open drawer. A full paint would replace the
   * form and wipe what the user is typing in it.
   */
  const paintBehindDrawer = (): void => {
    syncLedgers();
    markEntrances();
    const masthead = root.querySelector<HTMLElement>('.masthead');
    const workspace = root.querySelector<HTMLElement>('.workspace');
    if (masthead) masthead.outerHTML = renderMasthead(state, today);
    if (workspace) workspace.innerHTML = `${renderLedger(state, today)}${renderRail(state)}`;
  };

  /** New prices or rates arrived while a form was open: refresh what it derives from them. */
  const syncOpenDrawer = (): void => {
    if (session === null) return;
    const touched = drawerTouched;
    const operationForm = root.querySelector<HTMLFormElement>('#real-operation-form');
    const payoutForm = root.querySelector<HTMLFormElement>('#real-payout-form');
    const valuationForm = root.querySelector<HTMLFormElement>('#valuation-form');
    if (operationForm) {
      state.operationCatalog = buildOperationCatalog(
        session.getDocument(),
        fieldValue(operationForm, 'date') || today,
      );
      // Not a user edit: the fields the assistant filled keep their mark.
      applyingAssistant = true;
      try {
        operationForm
          .querySelector('[name="date"]')
          ?.dispatchEvent(new Event('input', { bubbles: true }));
      } finally {
        applyingAssistant = false;
      }
    }
    if (payoutForm) updatePayoutForm(payoutForm);
    if (valuationForm) {
      state.valuationDraft = buildValuationDraft(session.getDocument());
      const fresh = document.createElement('div');
      fresh.innerHTML = renderDrawer(state, today);
      const freshForm = fresh.querySelector<HTMLFormElement>('#valuation-form');
      const globalFx = valuationForm.querySelector<HTMLInputElement>('[name="globalFx"]');
      if (freshForm && globalFx?.value === globalFx?.defaultValue) {
        valuationForm.dataset.globalFxSource = freshForm.dataset.globalFxSource ?? 'manual';
      }
      // Only fields nobody edited take the new value.
      freshForm?.querySelectorAll<HTMLInputElement>('input[name]').forEach((next) => {
        const current = Array.from(
          valuationForm.querySelectorAll<HTMLInputElement>('input[name]'),
        ).find((input) => input.name === next.name);
        if (!current) return;
        current.placeholder = next.placeholder;
        if (current.value !== current.defaultValue) return;
        current.defaultValue = next.defaultValue;
        current.value = next.defaultValue;
      });
    }
    drawerTouched = touched;
  };

  const showToast = (message: string): void => {
    const toast = root.querySelector<HTMLElement>('[data-toast]');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.classList.remove('is-visible');
    }, 5000);
  };

  const focusDialog = (): void => {
    const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
    const first = dialog?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (first ?? dialog)?.focus();
  };

  const focusPassphrase = (): void => {
    root.querySelector<HTMLInputElement>('[name="passphrase"]')?.focus();
  };

  const focusCreateField = (field: CreateField): void => {
    root.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
  };

  const focusOperationControl = (
    form: HTMLFormElement,
    field: OperationField,
  ): HTMLElement | null => {
    switch (field) {
      case 'platform':
        return form.querySelector<HTMLElement>(
          fieldValue(form, 'platform') === '__new__'
            ? '[name="platformName"]'
            : '[name="platform"]',
        );
      case 'instrument':
        return form.querySelector<HTMLElement>(
          fieldValue(form, 'instrument') !== '__new__'
            ? '[name="instrument"]'
            : isFciMode(form)
              ? '[name="fciFund"]'
              : '[name="ticker"]',
        );
      case 'fxRate':
        return form.querySelector<HTMLElement>('[name="fx"]');
      case 'cash':
        return form.querySelector<HTMLElement>('[name="movesCash"]');
      case 'markPrice':
        return form.querySelector<HTMLElement>('[name="markPrice"]');
      default:
        return form.querySelector<HTMLElement>(`[name="${field}"]`);
    }
  };

  const clearOperationErrors = (form: HTMLFormElement): void => {
    form.querySelectorAll<HTMLElement>('[data-operation-error]').forEach((slot) => {
      slot.textContent = '';
    });
    form.querySelectorAll<HTMLElement>('[aria-invalid="true"]').forEach((control) => {
      control.setAttribute('aria-invalid', 'false');
    });
  };

  const showOperationError = (
    form: HTMLFormElement,
    field: OperationField,
    message: string,
  ): void => {
    // The whole operation is at fault, not one field.
    if (field === 'lot') {
      showToast(message);
      return;
    }
    const slot = form.querySelector<HTMLElement>(`[data-operation-error="${field}"]`);
    if (slot) slot.textContent = message;
    const control = focusOperationControl(form, field);
    // A collapsed <details> section would hide the field we need to focus.
    const collapsed = control?.closest('details');
    if (collapsed && !collapsed.open) collapsed.open = true;
    control?.setAttribute('aria-invalid', 'true');
    control?.focus();
  };

  const valuationFieldOf = (element: HTMLElement): ValuationField | null => {
    const priceId = element.dataset.valuationPrice;
    if (priceId !== undefined) return `price:${priceId}`;

    const fxId = element.dataset.valuationFx;
    if (fxId !== undefined) return `fx:${fxId}`;

    const name = element.getAttribute('name');
    if (name === 'date') return 'date';
    if (name === 'cashUsd') return 'cash';
    if (name === 'globalFx') return 'globalFx';
    if (name === 'externalFlowUsd' || name === 'externalFlowNote') return 'externalFlow';
    return null;
  };

  const valuationControl = (
    form: HTMLFormElement,
    field: ValuationField,
  ): HTMLElement | null => {
    const controls = form.querySelectorAll<HTMLElement>(
      '[data-valuation-price], [data-valuation-fx], [name="date"], [name="cashUsd"], [name="globalFx"], [name="externalFlowUsd"], [name="externalFlowNote"]',
    );

    for (const control of controls) {
      if (valuationFieldOf(control) === field) return control;
    }

    return null;
  };

  const clearValuationErrors = (form: HTMLFormElement): void => {
    form.querySelectorAll<HTMLElement>('[data-valuation-error]').forEach((slot) => {
      slot.textContent = '';
    });
    form.querySelectorAll<HTMLElement>('[aria-invalid="true"]').forEach((control) => {
      control.setAttribute('aria-invalid', 'false');
    });
  };

  const showValuationError = (
    form: HTMLFormElement,
    field: ValuationField,
    message: string,
  ): void => {
    const slots = form.querySelectorAll<HTMLElement>('[data-valuation-error]');
    for (const slot of slots) {
      if (slot.dataset.valuationError === field) slot.textContent = message;
    }

    const control = valuationControl(form, field);
    control?.setAttribute('aria-invalid', 'true');
    control?.focus();
  };

  const readValuationInput = (form: HTMLFormElement): ValuationInput => {
    const prices: Record<string, string> = {};
    form.querySelectorAll<HTMLInputElement>('[data-valuation-price]').forEach((input) => {
      const id = input.dataset.valuationPrice;
      if (id !== undefined) prices[id] = input.value;
    });

    const fxRates: Record<string, string> = {};
    form.querySelectorAll<HTMLInputElement>('[data-valuation-fx]').forEach((input) => {
      const id = input.dataset.valuationFx;
      if (id !== undefined) fxRates[id] = input.value;
    });

    return {
      date: fieldValue(form, 'date').trim(),
      cashUsd: fieldValue(form, 'cashUsd').trim(),
      prices,
      fxRates,
      globalFx: fieldValue(form, 'globalFx').trim(),
      globalFxSource: form.dataset.globalFxSource === 'mep' || form.dataset.globalFxSource === 'ccl'
        ? form.dataset.globalFxSource
        : 'manual',
      externalFlowUsd: fieldValue(form, 'externalFlowUsd').trim(),
      externalFlowNote: fieldValue(form, 'externalFlowNote').trim(),
    };
  };

  const submitValuation = (form: HTMLFormElement): void => {
    if (session === null || state.valuationDraft === null) {
      showToast('Primero creá o abrí una cartera.');
      return;
    }

    clearValuationErrors(form);
    const input = readValuationInput(form);

    try {
      const dashboard = session.applyValuation(input, { today });
      state.dashboard = dashboard;
      state.selectedFileName = session.getFileName();
      state.market = createMarketState();
      state.valuationDraft = null;
      syncBeforeUnload();
      closeDrawer();
      showToast('Valuación actualizada. Guardá el archivo para conservarla.');
    } catch (error) {
      if (error instanceof ValuationInputError) {
        showValuationError(form, error.field, error.message);
        return;
      }
      if (isCarteraError(error)) {
        showToast(CARTERA_ERROR_MESSAGES[error.code]);
        return;
      }
      showToast('No se pudo actualizar la valuación.');
    }
  };

  /**
   * "Fondo común (FCI)" mode: swaps the ticker search for a fund search, forces
   * FCI/cuotaparte metadata, and fills name, ticker, currency, and price from
   * the chosen ArgentinaDatos fund. Values the user typed are never replaced.
   */
  const updateFciFields = (form: HTMLFormElement, event?: Event): void => {
    const fciMode = isFciMode(form);
    const fciField = form.querySelector<HTMLElement>('[data-fci-field]');
    const tickerField = form.querySelector<HTMLElement>('[data-ticker-field]');
    const typeSelect = form.querySelector<HTMLSelectElement>('[name="instrumentType"]');
    const quoteSelect = form.querySelector<HTMLSelectElement>('[name="quoteBasis"]');
    const currencySelect = form.querySelector<HTMLSelectElement>('[name="instrumentCurrency"]');
    const tickerInput = form.querySelector<HTMLInputElement>('[name="ticker"]');
    const nameInput = form.querySelector<HTMLInputElement>('[name="instrumentName"]');
    const priceInput = form.querySelector<HTMLInputElement>('[name="price"]');
    const fundInput = form.querySelector<HTMLInputElement>('[name="fciFund"]');
    const detected = form.querySelector<HTMLElement>('[data-fci-detected]');
    if (fciField) fciField.hidden = !fciMode;
    if (tickerField) tickerField.hidden = fciMode;

    const target = event?.target;
    const switched = target instanceof HTMLInputElement && target.name === 'instrumentSource';
    if (switched) {
      // Values filled for the other mode must not leak into this one.
      for (const input of [tickerInput, nameInput]) {
        if (input?.dataset.auto !== undefined) {
          input.value = '';
          delete input.dataset.auto;
        }
      }
      if (priceInput?.dataset.autoTicker !== undefined) {
        priceInput.value = '';
        delete priceInput.dataset.autoTicker;
      }
      // The ticker field is hidden in FCI mode, so a typed market ticker must go.
      if (fciMode && tickerInput) {
        tickerInput.value = '';
        delete tickerInput.dataset.auto;
      }
      if (typeSelect && quoteSelect && currencySelect) {
        const type: InstrumentType = fciMode ? 'fci' : 'cedear';
        typeSelect.value = type;
        quoteSelect.value = TYPE_DEFAULTS[type]?.quoteBasis ?? 'per_unit';
        currencySelect.value = 'ARS';
      }
      const panelInput = form.querySelector<HTMLInputElement>('[name="data912Panel"]');
      if (panelInput) panelInput.value = '';
      form.querySelector<HTMLElement>('[data-instrument-detected]')?.setAttribute('hidden', '');
      if (fciMode) fundInput?.focus();
      else tickerInput?.focus();
    }

    if (!fciMode || target !== fundInput || fundInput === null) return;
    const fund = findFund(state.fciCatalog, fundInput.value);
    if (priceInput?.dataset.autoTicker !== undefined && priceInput.dataset.autoTicker !== `fci:${fund?.fund ?? ''}`) {
      priceInput.value = '';
      delete priceInput.dataset.autoTicker;
    }
    if (detected) detected.hidden = fund === undefined;
    if (fund === undefined) return;

    if (detected) {
      detected.textContent = `Encontrado en ArgentinaDatos: ${fciOptionLabel(fund)}, cuotaparte ${formatUnitPrice(fund.currency, fund.price)}.`;
    }
    if (currencySelect) currencySelect.value = fund.currency;
    if (tickerInput && (tickerInput.value.trim() === '' || tickerInput.dataset.auto !== undefined)) {
      tickerInput.value = tickerFromFund(fund.fund);
      tickerInput.dataset.auto = '';
    }
    if (nameInput && (nameInput.value.trim() === '' || nameInput.dataset.auto !== undefined)) {
      nameInput.value = fund.fund;
      nameInput.dataset.auto = '';
    }
    if (priceInput && priceInput.value.trim() === '') void fetchFciPrice(form, fund.fund);
  };

  /**
   * Updates dynamic sections in place so typed values and focus survive.
   * A blank FX or mark stays blank: it resolves to the current one on save, and
   * a prefilled value would stick when the user picks another instrument.
   */
  const updateRealOperationForm = (form: HTMLFormElement, event?: Event): void => {
    const platformSelect = form.querySelector<HTMLSelectElement>('[name="platform"]');
    const operationDate = form.querySelector<HTMLInputElement>('[name="date"]');
    if (session !== null && event?.target === operationDate && operationDate !== null) {
      const catalog = buildOperationCatalog(session.getDocument(), operationDate.value);
      const fxByPlatform = new Map(catalog.platforms.map((platform) => [platform.id, platform]));
      form.dataset.globalFxRate = catalog.globalFxRate ?? '';
      form.dataset.globalFxDate = catalog.globalFxDate ?? '';
      for (const option of platformSelect?.options ?? []) {
        const fx = fxByPlatform.get(option.value);
        option.dataset.latestFx = fx?.latestFxRate ?? '';
        option.dataset.latestFxSource = fx?.latestFxSource ?? '';
        option.dataset.latestFxDate = fx?.latestFxDate ?? '';
      }
    }

    const newPlatform = form.querySelector<HTMLElement>('[data-new-platform]');
    if (platformSelect && newPlatform) {
      const isNew = platformSelect.value === '__new__';
      newPlatform.hidden = !isNew;
    }

    const instrumentSelect = form.querySelector<HTMLSelectElement>('[name="instrument"]');
    const newInstrument = form.querySelector<HTMLElement>('[data-new-instrument]');
    const currencySelect = form.querySelector<HTMLSelectElement>(
      '[name="instrumentCurrency"]',
    );
    let currency: Currency = 'ARS';
    let basis: QuoteBasis = 'per_unit';

    const tradePrice = form.querySelector<HTMLInputElement>('[name="price"]');
    const priceStatus = form.querySelector<HTMLElement>('[data-price-status]');
    if (event?.target === tradePrice && event?.isTrusted === true && tradePrice) {
      // The user owns the price once they type it.
      delete tradePrice.dataset.autoTicker;
    }
    if (event?.target === instrumentSelect && tradePrice?.dataset.autoTicker !== undefined) {
      tradePrice.value = '';
      delete tradePrice.dataset.autoTicker;
      if (priceStatus) priceStatus.textContent = 'Cotización actual de Data912.';
    }
    if (event?.target === operationDate && tradePrice?.dataset.autoTicker !== undefined && tradePrice.value.trim() !== '' && priceStatus) {
      priceStatus.textContent = `Precio de mercado cargado${pastDateNote(form) || '.'}`;
    }

    if (instrumentSelect) {
      const isNew = instrumentSelect.value === '__new__';
      if (newInstrument) newInstrument.hidden = !isNew;
      if (isNew) {
        const tickerInput = form.querySelector<HTMLInputElement>('[name="ticker"]');
        const panelInput = form.querySelector<HTMLInputElement>('[name="data912Panel"]');
        const typeSelect = form.querySelector<HTMLSelectElement>('[name="instrumentType"]');
        const quoteSelect = form.querySelector<HTMLSelectElement>('[name="quoteBasis"]');
        const detected = form.querySelector<HTMLElement>('[data-instrument-detected]');
        const meta = form.querySelector<HTMLDetailsElement>('[data-instrument-meta]');
        const tickerValue = (tickerInput?.value ?? '').trim().toUpperCase();
        // A picked result keeps its panel: AMZN can be the CEDEAR or the US share.
        const suggestion: DirectoryEntry | undefined =
          event?.target === tickerInput
            ? pickedInstrument?.symbol === tickerValue
              ? pickedInstrument
              : findInstrument(tickerValue)
            : undefined;
        if (event?.target === tickerInput && panelInput) {
          panelInput.value = suggestion?.panel ?? '';
        }
        const priceInput = form.querySelector<HTMLInputElement>('[name="price"]');
        const typedTarget = event?.target;
        if (
          event?.isTrusted &&
          typedTarget instanceof HTMLInputElement &&
          (typedTarget.name === 'ticker' || typedTarget.name === 'instrumentName')
        ) {
          delete typedTarget.dataset.auto;
        }
        if (event?.target === tickerInput && priceInput?.dataset.autoTicker !== undefined) {
          // A price fetched for a previous ticker must not stick to a new one.
          if (priceInput.dataset.autoTicker !== suggestion?.symbol) {
            priceInput.value = '';
            delete priceInput.dataset.autoTicker;
          }
        }
        if (event?.target === tickerInput && detected) {
          // Only a catalog match fills the metadata; otherwise the user decides.
          detected.hidden = suggestion === undefined;
          if (meta && suggestion === undefined && event.type === 'change') meta.open = true;
        }
        if (suggestion !== undefined) {
          const nameInput = form.querySelector<HTMLInputElement>(
            '[name="instrumentName"]',
          );
          if (typeSelect) typeSelect.value = suggestion.type;
          if (currencySelect) currencySelect.value = suggestion.currency;
          if (quoteSelect) quoteSelect.value = suggestion.quoteBasis;
          if (nameInput && (nameInput.value.trim() === '' || nameInput.dataset.auto !== undefined)) {
            nameInput.value = suggestion.name === '' ? suggestion.symbol : suggestion.name;
            nameInput.dataset.auto = '';
          }
          if (detected) {
            detected.textContent = `${suggestion.symbol}${
              suggestion.name === '' ? '' : ` · ${suggestion.name}`
            }: ${directoryKindLabel(suggestion)}, precio ${PRICE_UNIT_LABELS[suggestion.quoteBasis]}.`;
          }
          if (meta) meta.open = false;
          const priceButton = form.querySelector<HTMLButtonElement>(
            '[data-action="fetch-operation-price"]',
          );
          if (priceInput && priceInput.value.trim() === '' && priceButton && !priceButton.disabled) {
            priceInput.dataset.autoTicker = suggestion.symbol;
            void fetchOperationPrice(priceButton);
          }
        }
        if (event?.target === typeSelect && typeSelect) {
          const defaults = TYPE_DEFAULTS[typeSelect.value as InstrumentType];
          if (defaults) {
            if (currencySelect) currencySelect.value = defaults.currency;
            if (quoteSelect) quoteSelect.value = defaults.quoteBasis;
          }
        }
        updateFciFields(form, event);
        currency = currencySelect?.value === 'USD' ? 'USD' : 'ARS';
        if (isQuoteBasis(quoteSelect?.value)) basis = quoteSelect.value;
      } else {
        const option = instrumentSelect.selectedOptions[0];
        currency = option?.dataset.currency === 'USD' ? 'USD' : 'ARS';
        if (isQuoteBasis(option?.dataset.quoteBasis)) basis = option.dataset.quoteBasis;
      }
    }

    const fxField = form.querySelector<HTMLElement>('[data-real-fx-field]');
    if (fxField) fxField.hidden = currency !== 'ARS';
    const fxInput = form.querySelector<HTMLInputElement>('[name="fx"]');
    if (fxInput) fxInput.disabled = currency !== 'ARS';
    if (
      fxInput &&
      event?.target === operationDate &&
      fieldValue(form, 'date') !== today &&
      fxInput.value !== '' &&
      fxInput.value === fxInput.dataset.autoMep
    ) {
      // Today's MEP was filled in; it is not the dollar of another day.
      fxInput.value = '';
    }
    const fxHint = form.querySelector<HTMLElement>('[data-operation-fx-hint]');
    const selectedOption = platformSelect?.selectedOptions[0];
    // A typed FX value explains itself; a programmatic fill (MEP) keeps its note.
    if (fxHint && fxInput && event?.target === fxInput) {
      if (event.isTrusted && fxInput.value.trim() !== '') {
        fxHint.textContent = 'Se guarda como dólar de esta operación.';
      }
    }
    // The "blank uses…" explanation only applies while the field is blank.
    if (fxInput && selectedOption && fxHint && fxInput.value.trim() === '') {
      const isNewPlatform = selectedOption.value === '__new__';
      const rate =
        selectedOption.dataset.latestFx ??
        (isNewPlatform ? (form.dataset.globalFxRate ?? '') : '');
      const source =
        selectedOption.dataset.latestFxSource ??
        (isNewPlatform && rate !== '' ? 'global' : '');
      const rateDate =
        selectedOption.dataset.latestFxDate ??
        (isNewPlatform ? (form.dataset.globalFxDate ?? '') : '');
      fxInput.placeholder = currency === 'ARS' ? toInputNumber(rate) : '';
      const detail = [rate ? formatArs(rate) : '', rateDate ? formatDate(rateDate) : '']
        .filter((part) => part !== '')
        .join(', ');
      const suffix = detail === '' ? '' : ` (${detail})`;
      if (source === 'platform') {
        fxHint.textContent = `Vacío usa el dólar de ${selectedOption.textContent?.trim() ?? 'la plataforma'}${suffix}.`;
      } else if (source === 'global') {
        fxHint.textContent = `Vacío usa el dólar global${suffix}.`;
      } else {
        fxHint.textContent =
          fieldValue(form, 'date') === today
            ? 'No hay dólar cargado para esa fecha. Ingresalo o usá el MEP.'
            : PAYOUT_FX_MISSING;
      }
    }
    // The online MEP is today's: useless for an operation of another day.
    const mepButton = form.querySelector<HTMLElement>('[data-action="fetch-operation-fx"]');
    if (mepButton) mepButton.hidden = fieldValue(form, 'date') !== today;

    const priceUnit = form.querySelector<HTMLElement>('[data-price-unit]');
    if (priceUnit) priceUnit.textContent = PRICE_UNIT_LABELS[basis];
    syncOperationCash(form);
    updateRealOperationPreview(form, currency, basis);
  };

  const syncOperationCash = (form: HTMLFormElement): void => {
    const box = form.querySelector<HTMLInputElement>('[name="movesCash"]');
    if (box === null) return;
    const sell = fieldValue(form, 'side') === 'sell';
    const date = fieldValue(form, 'date');
    const cashUsd = form.dataset.cashUsd ?? '0';
    const cashAsOf = form.dataset.cashAsOf ?? '';
    const label = form.querySelector<HTMLElement>('[data-cash-label]');
    if (label) label.textContent = sell ? 'Sumar al efectivo' : 'Descontar del efectivo';
    const hint = form.querySelector<HTMLElement>('[data-cash-hint]');
    if (hint) hint.textContent = cashHintText(cashUsd, cashAsOf, date);
    if (state.operationEditLotId === null && !operationCashTouched) {
      box.checked = defaultMovesCash({ date, cashAsOf, cashUsd, direction: sell ? 'in' : 'out' });
    }
  };

  const updatePayoutForm = (form: HTMLFormElement, event?: Event): void => {
    if (session === null) return;
    const target = event?.target;
    const name = target instanceof Element ? target.getAttribute('name') : null;
    if (name === 'kind') payoutTouched.kind = true;
    if (name === 'currency') payoutTouched.currency = true;
    if (name === 'movesCash') payoutTouched.cash = true;

    const option = form.querySelector<HTMLSelectElement>('[name="holding"]')?.selectedOptions[0];
    const currencySelect = form.querySelector<HTMLSelectElement>('[name="currency"]');
    if (name === 'holding' && option && state.payoutEditId === null) {
      const defaults = payoutDefaults(
        option.dataset.type as InstrumentType,
        option.dataset.currency === 'USD' ? 'USD' : 'ARS',
      );
      if (!payoutTouched.kind) {
        const radio = form.querySelector<HTMLInputElement>(`[name="kind"][value="${defaults.kind}"]`);
        if (radio) radio.checked = true;
      }
      if (!payoutTouched.currency && currencySelect) currencySelect.value = defaults.currency;
    }

    const kindText = form.querySelector<HTMLElement>('[data-kind-hint]');
    if (kindText) kindText.textContent = kindHint(fieldValue(form, 'kind') as PayoutKind);

    const date = fieldValue(form, 'date');
    const isArs = currencySelect?.value === 'ARS';
    const fxField = form.querySelector<HTMLElement>('[data-payout-fx-field]');
    if (fxField) fxField.hidden = !isArs;
    const fxInput = form.querySelector<HTMLInputElement>('[name="fx"]');
    const platform = buildOperationCatalog(session.getDocument(), date).platforms.find(
      (item) => item.id === option?.dataset.platform,
    );
    if (fxInput) {
      fxInput.disabled = !isArs;
      fxInput.placeholder = toInputNumber(platform?.latestFxRate ?? '');
    }
    const fxHint = form.querySelector<HTMLElement>('[data-payout-fx-hint]');
    if (fxHint) {
      fxHint.textContent = fxInput?.value.trim()
        ? 'Se guarda como dólar de este cobro.'
        : fxHintText(
            platform?.latestFxSource ?? '',
            platform?.name ?? 'la plataforma',
            platform?.latestFxRate ?? '',
            platform?.latestFxDate ?? '',
            PAYOUT_FX_MISSING,
          );
    }

    const cashUsd = form.dataset.cashUsd ?? '0';
    const cashAsOf = form.dataset.cashAsOf ?? '';
    const hint = form.querySelector<HTMLElement>('[data-cash-hint]');
    if (hint) hint.textContent = cashHintText(cashUsd, cashAsOf, date);
    const box = form.querySelector<HTMLInputElement>('[name="movesCash"]');
    if (box && state.payoutEditId === null && !payoutTouched.cash) {
      box.checked = defaultMovesCash({ date, cashAsOf, cashUsd, direction: 'in' });
    }

    const preview = form.querySelector<HTMLElement>('[data-payout-preview]');
    if (!preview) return;
    const amount = parseDecimalInput(fieldValue(form, 'amount'));
    if (amount === null || amount.lte(0)) {
      preview.innerHTML = previewMessage('Completá el importe para ver el total.');
      return;
    }
    const rate = isArs
      ? parseDecimalInput(fxInput?.value.trim() || fxInput?.placeholder || '')
      : null;
    const amountUsd = !isArs ? amount : rate && rate.gt(0) ? amount.div(rate) : null;
    preview.innerHTML = `<dl class="preview-grid">
      <div><dt>Equivale a</dt> <dd${amountUsd === null ? ' class="preview-missing"' : ''}>${
        amountUsd === null ? 'Falta el dólar' : formatUsd(amountUsd)
      }</dd></div>
      ${cashAfterRow(form, amountUsd)}
    </dl>`;
  };

  const readPayoutInput = (form: HTMLFormElement): PayoutInput => {
    const option = form.querySelector<HTMLSelectElement>('[name="holding"]')?.selectedOptions[0];
    const currency: Currency = fieldValue(form, 'currency') === 'USD' ? 'USD' : 'ARS';
    const notes = fieldValue(form, 'notes').trim();

    return {
      kind: fieldValue(form, 'kind') as PayoutKind,
      instrumentId: option?.dataset.instrument ?? '',
      platformId: option?.dataset.platform ?? '',
      date: fieldValue(form, 'date').trim(),
      amount: fieldValue(form, 'amount'),
      currency,
      ...(currency === 'ARS' ? { fxRate: fieldValue(form, 'fx').trim() } : {}),
      movesCash: form.querySelector<HTMLInputElement>('[name="movesCash"]')?.checked === true,
      ...(notes === '' ? {} : { notes }),
    };
  };

  const showPayoutError = (form: HTMLFormElement, field: PayoutField, message: string): void => {
    if (field === 'payout') {
      showToast(message);
      return;
    }
    const slotName = field === 'instrument' || field === 'platform' ? 'holding' : field;
    const slot = form.querySelector<HTMLElement>(`[data-payout-error="${slotName}"]`);
    if (slot) slot.textContent = message;
    const controlName =
      slotName === 'fxRate' ? 'fx' : slotName === 'cash' ? 'movesCash' : slotName;
    const control = form.querySelector<HTMLElement>(`[name="${controlName}"]`);
    control?.setAttribute('aria-invalid', 'true');
    control?.focus();
  };

  const submitPayout = (form: HTMLFormElement): void => {
    if (session === null) {
      showToast('Primero creá o abrí una cartera.');
      return;
    }

    form.querySelectorAll<HTMLElement>('[data-payout-error]').forEach((slot) => {
      slot.textContent = '';
    });
    form.querySelectorAll<HTMLElement>('[aria-invalid="true"]').forEach((control) => {
      control.setAttribute('aria-invalid', 'false');
    });
    const editId = state.payoutEditId;

    try {
      const input = readPayoutInput(form);
      if (input.instrumentId === '') {
        showPayoutError(form, 'instrument', 'Elegí la tenencia.');
        return;
      }
      state.dashboard =
        editId === null
          ? session.recordPayout(input, { today })
          : session.updatePayout(editId, input, { today });
      state.selectedFileName = session.getFileName();
      state.market = createMarketState();
      state.valuationDraft = null;
      syncBeforeUnload();
      closeDrawer();
      showToast(
        editId === null
          ? 'Cobro registrado. Guardá el archivo para conservarlo.'
          : 'Cobro actualizado. Guardá el archivo para conservarlo.',
      );
    } catch (error) {
      if (error instanceof PayoutInputError) {
        showPayoutError(form, error.field, error.message);
        return;
      }
      if (isCarteraError(error)) {
        showToast(CARTERA_ERROR_MESSAGES[error.code]);
        return;
      }
      showToast(editId === null ? 'No se pudo registrar el cobro.' : 'No se pudo actualizar el cobro.');
    }
  };

  const resetPayoutState = (): void => {
    state.payoutCatalog = null;
    state.payoutLedger = null;
    state.payoutDraft = null;
    state.payoutEditId = null;
  };

  /** Quotes are always today's; an operation of another day needs its own price. */
  const pastDateNote = (form: HTMLFormElement): string => {
    const date = fieldValue(form, 'date');
    return date === '' || date === today
      ? ''
      : `. Es el precio de hoy: ajustalo al del ${formatDate(date)}.`;
  };

  /** A price typed while the quote was loading wins over the quote. */
  const typedMeanwhile = (input: HTMLInputElement, before: string): boolean =>
    input.value !== before && input.value.trim() !== '';

  /** Fills the operation FX with today's Data912 MEP reference. */
  const fetchOperationFx = async (button: HTMLButtonElement): Promise<void> => {
    const form = button.closest<HTMLFormElement>('#real-operation-form');
    const fxInput = form?.querySelector<HTMLInputElement>('[name="fx"]');
    const hint = form?.querySelector<HTMLElement>('[data-operation-fx-hint]');
    if (!form || !fxInput || fxInput.disabled) return;
    if (fieldValue(form, 'date') !== today) {
      if (hint) hint.textContent = 'El MEP online es de hoy. Para otra fecha, ingresá el dólar de ese día.';
      return;
    }
    button.disabled = true;
    if (hint) hint.textContent = 'Consultando MEP en Data912…';
    try {
      const reference = mepReference(await new Data912Client().fetchMep());
      if (!form.isConnected) return;
      if (fieldValue(form, 'date') !== today) {
        if (hint) hint.textContent = PAYOUT_FX_MISSING;
        return;
      }
      fxInput.value = toInputNumber(reference.arsPerUsd);
      fxInput.dataset.autoMep = fxInput.value;
      fxInput.dispatchEvent(new Event('input', { bubbles: true }));
      if (hint) {
        hint.textContent = `MEP ${formatArs(reference.arsPerUsd)} · consultado ${formatDateTime(reference.timestamp)}.`;
      }
    } catch (error) {
      if (hint) hint.textContent = data912ErrorMessage(error);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };

  /**
   * Fills the operation price input with the live Data912 quote for the
   * selected instrument, and the blank FX field with the MEP reference. Both
   * stay suggestions: the user explicitly clicked and can still edit them.
   */
  const fillFciDatalist = (form: HTMLFormElement | null): void => {
    const datalist = form?.querySelector<HTMLDataListElement>('#real-op-fci-options');
    if (!datalist || datalist.options.length === state.fciCatalog.length) return;
    datalist.replaceChildren(
      ...state.fciCatalog.map((quote) => {
        const option = document.createElement('option');
        option.value = quote.fund;
        option.textContent = fciOptionLabel(quote);
        return option;
      }),
    );
  };

  /** Loads the ArgentinaDatos fund list once per session. */
  const ensureFciCatalog = async (): Promise<FciFundQuote[]> => {
    if (state.fciCatalog.length === 0) state.fciCatalog = await fetchFciCatalog();
    return state.fciCatalog;
  };

  const loadFciCatalog = async (button: HTMLButtonElement): Promise<void> => {
    const form = button.closest<HTMLFormElement>('#real-operation-form');
    const status = form?.querySelector<HTMLElement>('[data-fci-status]');
    button.disabled = true;
    if (status) status.textContent = 'Consultando ArgentinaDatos…';
    try {
      state.fciCatalog = [];
      const catalog = await ensureFciCatalog();
      if (!form?.isConnected) return;
      fillFciDatalist(form);
      if (status) status.textContent = `${catalog.length} fondos con valor reciente. Elegí uno de la lista.`;
      button.textContent = 'Recargar lista';
      form.querySelector<HTMLInputElement>('[name="fciFund"]')?.dispatchEvent(
        new Event('input', { bubbles: true }),
      );
    } catch (error) {
      if (status) status.textContent = data912ErrorMessage(error);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };

  /** Fills the price with a fund's latest cuotaparte value from ArgentinaDatos. */
  const fetchFciPrice = async (form: HTMLFormElement, fundText: string): Promise<void> => {
    const status = form.querySelector<HTMLElement>('[data-price-status]');
    const priceInput = form.querySelector<HTMLInputElement>('[name="price"]');
    if (!priceInput) return;
    if (status) status.textContent = 'Consultando ArgentinaDatos…';
    const instrumentValue = fieldValue(form, 'instrument');
    const priceBefore = priceInput.value;
    try {
      const fund = findFund(await ensureFciCatalog(), fundText);
      if (!form.isConnected) return;
      if (fieldValue(form, 'instrument') !== instrumentValue) {
        if (status) status.textContent = 'Cotización actual de Data912.';
        return;
      }
      if (fund === undefined) {
        if (status) status.textContent = 'Elegí un fondo de la lista para traer su valor.';
        return;
      }
      if (typedMeanwhile(priceInput, priceBefore)) {
        if (status) status.textContent = 'Quedó el precio que escribiste.';
        return;
      }
      priceInput.value = toInputNumber(fund.price);
      priceInput.dataset.autoTicker = `fci:${fund.fund}`;
      priceInput.dispatchEvent(new Event('input', { bubbles: true }));
      if (status) {
        status.textContent = `Cuotaparte ${formatUnitPrice(fund.currency, fund.price)} · publicada ${formatDate(fund.date)} (ArgentinaDatos)${pastDateNote(form)}`;
      }
      // Same as stocks: an ARS fund bought today gets today's MEP as a suggestion.
      const fxInput = form.querySelector<HTMLInputElement>('[name="fx"]');
      const fxButton = form.querySelector<HTMLButtonElement>('[data-action="fetch-operation-fx"]');
      if (
        fund.currency === 'ARS' &&
        fxInput !== null &&
        !fxInput.disabled &&
        fxInput.value.trim() === '' &&
        fieldValue(form, 'date') === today &&
        fxButton !== null &&
        !fxButton.disabled
      ) {
        void fetchOperationFx(fxButton);
      }
    } catch (error) {
      if (status) status.textContent = data912ErrorMessage(error);
    }
  };

  const fetchOperationPrice = async (button: HTMLButtonElement): Promise<void> => {
    const form = button.closest<HTMLFormElement>('#real-operation-form');
    if (form === null) return;
    const status = form.querySelector<HTMLElement>('[data-price-status]');
    const priceInput = form.querySelector<HTMLInputElement>('[name="price"]');
    const fxInput = form.querySelector<HTMLInputElement>('[name="fx"]');
    if (session === null || state.view !== 'real' || priceInput === null) {
      showToast('Primero creá o abrí una cartera.');
      return;
    }

    const instrumentValue = fieldValue(form, 'instrument');
    const existingFci = session
      .getDocument()
      .instruments.find((item) => item.id === instrumentValue && item.fciFund !== undefined);
    if (isFciMode(form) || existingFci !== undefined) {
      button.disabled = true;
      try {
        await fetchFciPrice(form, existingFci?.fciFund ?? fieldValue(form, 'fciFund'));
      } finally {
        if (button.isConnected) button.disabled = false;
      }
      return;
    }
    let target: Data912QuoteTarget;
    if (instrumentValue === '__new__') {
      const ticker = fieldValue(form, 'ticker').trim();
      if (ticker === '') {
        if (status) status.textContent = 'Ingresá el ticker primero.';
        form.querySelector<HTMLInputElement>('[name="ticker"]')?.focus();
        return;
      }
      const panel = fieldValue(form, 'data912Panel');
      target = {
        id: '__operation-draft__',
        ticker: ticker.toUpperCase(),
        currency: fieldValue(form, 'instrumentCurrency') === 'USD' ? 'USD' : 'ARS',
        type: fieldValue(form, 'instrumentType') as InstrumentType,
        ...(panel !== '' ? { data912Panel: panel as NonNullable<Instrument['data912Panel']> } : {}),
      };
    } else {
      const found = session
        .getDocument()
        .instruments.find((instrument) => instrument.id === instrumentValue);
      if (found === undefined) {
        showToast('No se encontró el instrumento seleccionado.');
        return;
      }
      target = found;
    }

    if (data912PanelFor(target) === null) {
      if (status) status.textContent = 'El instrumento no cotiza en Data912.';
      return;
    }

    button.disabled = true;
    if (status) status.textContent = 'Consultando Data912...';
    const priceBefore = priceInput.value;

    const client = new Data912Client();
    const [quotesResult, mepResult] = await Promise.allSettled([
      fetchInstrumentQuotes(client, [target], { date: today }),
      target.currency === 'ARS' ? client.fetchMep() : Promise.resolve(null),
    ]);

    if (!form.isConnected) return;
    if (fieldValue(form, 'instrument') !== instrumentValue) {
      // Another instrument was chosen while we waited: this price is not its price.
      button.disabled = false;
      if (status) status.textContent = 'Cotización actual de Data912.';
      return;
    }
    if (
      instrumentValue === '__new__' &&
      fieldValue(form, 'ticker').trim().toUpperCase() !== target.ticker
    ) {
      // The ticker changed while we waited: drop this answer and look up the new one.
      button.disabled = false;
      if (status) status.textContent = 'Cotización actual de Data912.';
      form.querySelector<HTMLInputElement>('[name="ticker"]')?.dispatchEvent(
        new Event('input', { bubbles: true }),
      );
      return;
    }

    try {
      if (quotesResult.status === 'rejected') throw quotesResult.reason;
      const quote = quotesResult.value.quotes[0];
      if (quote === undefined) {
        if (status) status.textContent = `Sin cotización para ${target.ticker}.`;
        return;
      }

      if (typedMeanwhile(priceInput, priceBefore)) {
        if (status) status.textContent = 'Quedó el precio que escribiste.';
        return;
      }
      priceInput.value = toInputNumber(quote.price);
      // Fetched, not typed: another instrument must not inherit it.
      priceInput.dataset.autoTicker = target.ticker;
      priceInput.dispatchEvent(new Event('input', { bubbles: true }));
      let fxNote = '';
      if (
        target.currency === 'ARS' &&
        mepResult.status === 'fulfilled' &&
        mepResult.value !== null &&
        fxInput !== null &&
        !fxInput.disabled &&
        fieldValue(form, 'date') === today &&
        fxInput.value.trim() === ''
      ) {
        const mepPayload = mepResult.value;
        const mep = safeReference(() => mepReference(mepPayload).arsPerUsd);
        if (mep !== null) {
          fxInput.value = toInputNumber(mep);
          fxInput.dataset.autoMep = fxInput.value;
          fxInput.dispatchEvent(new Event('input', { bubbles: true }));
          fxNote = ` · FX MEP ${formatArs(mep)}`;
          const fxHint = form.querySelector<HTMLElement>('[data-operation-fx-hint]');
          if (fxHint) fxHint.textContent = `MEP ${formatArs(mep)} de hoy (Data912). Podés editarlo.`;
        }
      }
      if (status) {
        status.textContent = `${formatNativePrice(quote.currency, quote.price)} · consulta Data912 ${formatDateTime(
          quote.timestamp,
        )}${fxNote}${pastDateNote(form)}`;
      }
    } catch (error) {
      const message = data912ErrorMessage(error);
      if (status) status.textContent = message;
      showToast(message);
    } finally {
      button.disabled = false;
    }
  };

  const fetchValuationFx = async (button: HTMLButtonElement): Promise<void> => {
    const form = button.closest<HTMLFormElement>('#valuation-form');
    const source = button.dataset.fxSource;
    if (session === null || state.view !== 'real' || form === null) {
      showToast('Primero creá o abrí una cartera.');
      return;
    }
    if (source !== 'mep' && source !== 'ccl') {
      showToast('La referencia de tipo de cambio no es válida.');
      return;
    }
    if (fieldValue(form, 'date') !== today) {
      const message =
        'La referencia online es de hoy. Para una valuación histórica, ingresá el FX de esa fecha.';
      const status = form.querySelector<HTMLElement>('[data-valuation-fx-status]');
      if (status) status.textContent = message;
      return;
    }

    button.disabled = true;
    const status = form.querySelector<HTMLElement>('[data-valuation-fx-status]');
    if (status) status.textContent = `Consultando ${source.toUpperCase()} en Data912...`;

    try {
      const client = new Data912Client();
      const reference =
        source === 'mep'
          ? mepReference(await client.fetchMep())
          : cclReference(await client.fetchCcl());
      if (!form.isConnected) return;
      const input = form.querySelector<HTMLInputElement>('[name="globalFx"]');
      if (input === null) {
        throw new Error('Invariant violated: valuation form has no global FX input.');
      }
      input.value = toInputNumber(reference.arsPerUsd);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      form.dataset.globalFxSource = source;
      if (status) {
        status.textContent = `${source.toUpperCase()} ${formatArs(
          reference.arsPerUsd,
        )} · consultado ${formatDateTime(reference.timestamp)}. Revisá y guardá la valuación.`;
      }
    } catch (error) {
      const message = data912ErrorMessage(error);
      if (status) status.textContent = message;
      showToast(message);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };

  const refreshMarket = async (): Promise<void> => {
    if (session === null || state.view !== 'real') {
      showToast('Primero creá o abrí una cartera.');
      return;
    }
    if (state.market.status === 'loading') return;

    const askedFromButton =
      window.document.activeElement?.matches('[data-action="refresh-market"]') ?? false;
    /** Keeps an open form intact, and the caret in the filter if the user is typing there. */
    const repaint = (): void => {
      if (state.drawer !== null) {
        paintBehindDrawer();
        return;
      }
      const filter = window.document.activeElement;
      const caret =
        filter instanceof HTMLInputElement && filter.matches('[data-operations-filter]')
          ? filter.selectionStart
          : undefined;
      paint();
      if (caret === undefined) return;
      const next = root.querySelector<HTMLInputElement>('[data-operations-filter]');
      next?.focus({ preventScroll: true });
      next?.setSelectionRange(caret, caret);
    };
    const focusRefresh = (): void => {
      const active = window.document.activeElement;
      if (askedFromButton && state.drawer === null && (active === null || active === window.document.body)) {
        root
          .querySelector<HTMLElement>('[data-action="refresh-market"]:not([disabled])')
          ?.focus({ preventScroll: true });
      }
    };

    const active = session;
    const document = active.getDocument();
    const candidates = refreshableInstruments(document);
    if (candidates.length === 0) {
      showToast('No hay tenencias con cotización automática.');
      return;
    }
    if (today < document.valuationAsOf) {
      showToast('La cartera ya está valuada en una fecha posterior.');
      return;
    }

    const epoch = sessionEpoch;
    state.market = { ...state.market, status: 'loading', message: null };
    repaint();

    const client = new Data912Client();
    const data912Targets = data912Instruments(document);
    const fciTargets = fciInstruments(document);
    const [quotesResult, mepResult, cclResult, fciResult] = await Promise.allSettled([
      data912Targets.length > 0
        ? fetchInstrumentQuotes(client, data912Targets, { date: today }).then((r) => r.quotes)
        : Promise.resolve([]),
      client.fetchMep(),
      client.fetchCcl(),
      fciTargets.length > 0
        ? fetchFciCatalog(new ArgentinaDatosClient(), { maxAgeDays: Number.POSITIVE_INFINITY })
        : Promise.resolve([]),
    ]);

    if (epoch !== sessionEpoch) return;

    const mep =
      mepResult.status === 'fulfilled'
        ? safeReference(() => mepReference(mepResult.value).arsPerUsd)
        : null;
    const ccl =
      cclResult.status === 'fulfilled'
        ? safeReference(() => cclReference(cclResult.value).arsPerUsd)
        : null;

    try {
      const refreshedAt = new Date().toISOString();
      const fetchedQuotes = [
        ...(quotesResult.status === 'fulfilled' ? quotesResult.value : []),
        ...(fciResult.status === 'fulfilled'
          ? fciQuotesFor(fciTargets, fciResult.value, { asOf: today, timestamp: refreshedAt }).quotes
          : []),
      ];
      if (fetchedQuotes.length === 0) {
        if (quotesResult.status === 'rejected') throw quotesResult.reason;
        if (fciResult.status === 'rejected') throw fciResult.reason;
        throw new MarketRefreshError('NO_QUOTES', 'El mercado no devolvió cotizaciones para la cartera.');
      }

      const result = active.refreshMarket(fetchedQuotes, {
        date: today,
        now: new Date().toISOString(),
        mep,
      });
      const missing = result.missingInstrumentIds.length;
      const tickerById = new Map(
        document.instruments.map((instrument) => [instrument.id, instrument.ticker] as const),
      );
      const quoteRows = fetchedQuotes
        .flatMap((quote) => {
          const ticker = tickerById.get(quote.instrumentId);
          return ticker === undefined
            ? []
            : [{ ticker, price: quote.price, currency: quote.currency }];
        })
        .sort((left, right) => left.ticker.localeCompare(right.ticker));

      state.dashboard = result.dashboard;
      state.selectedFileName = active.getFileName();
      state.market = {
        status: 'success',
        asOf: result.snapshot.date,
        updatedCount: result.updatedInstrumentIds.length,
        missingCount: missing,
        mep,
        ccl,
        message: missing > 0 ? `${missing} sin cotización` : null,
        quotes: quoteRows,
      };
      syncBeforeUnload();
      repaint();
      syncOpenDrawer();
      focusRefresh();
      const updated = result.globalFxUpdated ? 'Precios y dólar MEP' : 'Precios';
      showToast(
        missing > 0
          ? `${updated} actualizados. ${missing} ${
              missing === 1 ? 'tenencia conserva' : 'tenencias conservan'
            } un precio anterior.`
          : fciTargets.length > 0
            ? `${updated} actualizados desde Data912 y ArgentinaDatos.`
            : `${updated} actualizados desde Data912.`,
      );
    } catch (error) {
      state.market = {
        ...state.market,
        status: 'error',
        mep,
        ccl,
        message: data912ErrorMessage(error),
      };
      repaint();
      focusRefresh();
      showToast(data912ErrorMessage(error));
    }
  };

  const readOperationInput = (form: HTMLFormElement): OperationInput => {
    const platformValue = fieldValue(form, 'platform');
    const platform: PlatformSelection =
      platformValue === '__new__'
        ? { kind: 'new', name: fieldValue(form, 'platformName') }
        : { kind: 'existing', id: platformValue };

    const instrumentValue = fieldValue(form, 'instrument');
    const isNewInstrument = instrumentValue === '__new__';
    const currency: Currency =
      fieldValue(form, 'instrumentCurrency') === 'USD' ? 'USD' : 'ARS';
    const data912Panel = fieldValue(form, 'data912Panel') as
      | Instrument['data912Panel']
      | '';
    const ticker = fieldValue(form, 'ticker').trim().toUpperCase();
    const fciMode = isNewInstrument && isFciMode(form);
    // A fund must come from the ArgentinaDatos list; '' makes the domain ask for one.
    const fciFund = fciMode ? (findFund(state.fciCatalog, fieldValue(form, 'fciFund'))?.fund ?? '') : '';
    const instrument: InstrumentSelection = isNewInstrument
      ? {
          kind: 'new',
          ticker,
          name: fieldValue(form, 'instrumentName'),
          type: fieldValue(form, 'instrumentType') as InstrumentType,
          currency,
          quoteBasis: fieldValue(form, 'quoteBasis') as QuoteBasis,
          ...(fciMode
            ? { fciFund }
            : data912Panel === ''
              ? {}
              : { data912Panel, data912Ticker: ticker }),
        }
      : { kind: 'existing', id: instrumentValue };

    const selectedInstrument = form.querySelector<HTMLSelectElement>(
      '[name="instrument"]',
    )?.selectedOptions[0];
    const effectiveCurrency: Currency = isNewInstrument
      ? currency
      : selectedInstrument?.dataset.currency === 'USD'
        ? 'USD'
        : 'ARS';
    const fees = fieldValue(form, 'fees').trim();
    const markPrice = fieldValue(form, 'markPrice').trim();
    const notes = fieldValue(form, 'notes').trim();

    return {
      kind: fieldValue(form, 'side') === 'sell' ? 'sell' : 'buy',
      platform,
      instrument,
      date: fieldValue(form, 'date').trim(),
      quantity: fieldValue(form, 'quantity'),
      price: fieldValue(form, 'price'),
      ...(fees === '' ? {} : { fees }),
      ...(effectiveCurrency === 'ARS'
        ? { fxRate: fieldValue(form, 'fx').trim() }
        : {}),
      ...(markPrice === '' ? {} : { markPrice }),
      ...(notes === '' ? {} : { notes }),
      movesCash: form.querySelector<HTMLInputElement>('[name="movesCash"]')?.checked === true,
    };
  };

  const submitRealOperation = (form: HTMLFormElement): void => {
    if (session === null) {
      showToast('Primero creá o abrí una cartera.');
      return;
    }

    clearOperationErrors(form);
    const input = readOperationInput(form);
    const editLotId = state.operationEditLotId;

    try {
      const dashboard =
        editLotId === null
          ? session.recordOperation(input, { today })
          : session.updateOperation(editLotId, input, { today });
      state.dashboard = dashboard;
      state.selectedFileName = session.getFileName();
      state.market = createMarketState();
      state.operationCatalog = null;
      state.operationLedger = null;
      state.operationDraft = null;
      state.operationEditLotId = null;
      resetPayoutState();
      state.valuationDraft = null;
      syncBeforeUnload();
      closeDrawer();
      showToast(
        editLotId === null
          ? 'Operación agregada. Guardá el archivo para conservarla.'
          : 'Operación actualizada. Guardá el archivo para conservarla.',
      );
    } catch (error) {
      if (error instanceof OperationInputError) {
        showOperationError(form, error.field, error.message);
        return;
      }
      if (isCarteraError(error)) {
        showToast(CARTERA_ERROR_MESSAGES[error.code]);
        return;
      }
      showToast(
        editLotId === null
          ? 'No se pudo agregar la operación.'
          : 'No se pudo actualizar la operación.',
      );
    }
  };

  const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!session?.isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  };

  /**
   * Registers the unload guard only while the open session has unsaved
   * changes. The same function reference makes add/remove idempotent.
   */
  const syncBeforeUnload = (): void => {
    if (session?.isDirty() === true) {
      window.addEventListener('beforeunload', handleBeforeUnload);
    } else {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    }
  };

  /**
   * Drops the in-memory session and pending encrypted text, and invalidates
   * any in-flight read or open so a stale resolve cannot revive them.
   */
  const resetLedgerView = (): void => {
    state.ledgerTab = 'holdings';
    state.performanceRange = 'all';
    state.operationsFilter = '';
  };

  const resetActiveSession = (): void => {
    resetLedgerView();
    sessionEpoch += 1;
    fileEpoch += 1;
    session = null;
    pendingFileText = null;
    pendingFileHandle = null;
    fileHandle = null;
    state.market = createMarketState();
    state.sessionProtected = true;
    state.protectionPending = null;
    state.plainOnDisk = false;
    state.removePassphraseArmed = false;
    state.protectError = null;
    syncBeforeUnload();
  };

  const syncProtectionState = (active: CarteraSession): void => {
    state.sessionProtected = active.isProtected();
    state.protectionPending = active.pendingProtectionChange();
    state.plainOnDisk = active.isPlainOnDisk();
  };

  /**
   * Keeps keyboard focus usable after a busy paint. The whole shell is
   * re-rendered, so the previously focused control no longer exists.
   */
  const focusBusyTarget = (): void => {
    if (state.drawer === 'unlock') {
      const passphrase = root.querySelector<HTMLInputElement>('[name="passphrase"]');
      if (passphrase && !passphrase.disabled) {
        passphrase.focus();
      } else {
        root.querySelector<HTMLElement>('[role="dialog"]')?.focus();
      }
      return;
    }

    const saveButton = root.querySelector<HTMLButtonElement>(
      '[data-action="save-file"]:not([disabled])',
    );
    if (saveButton) {
      saveButton.focus();
      return;
    }

    const openButton = root.querySelector<HTMLButtonElement>(
      '[data-action="open-file"]:not([disabled])',
    );
    if (openButton) {
      openButton.focus();
      return;
    }

    root.querySelector<HTMLElement>('.app')?.focus();
  };

  const focusSaveButton = (): void => {
    root.querySelector<HTMLButtonElement>('[data-action="save-file"]')?.focus();
  };

  const focusOpenFileControl = (): void => {
    const openButton = root.querySelector<HTMLButtonElement>('[data-action="open-file"]');
    if (openButton) {
      openButton.focus();
      return;
    }
    root.querySelector<HTMLElement>('.app')?.focus();
  };

  const openDrawer = (drawer: Exclude<Drawer, null>, triggerAction: string): void => {
    restoreAction = triggerAction;
    drawerTouched = false;
    state.drawer = drawer;
    if (drawer === 'unlock') state.unlockError = null;
    if (drawer === 'create') {
      state.createError = null;
      state.createProtect = true;
    }
    if (drawer === 'settings') {
      state.removePassphraseArmed = false;
      state.protectError = null;
    }
    if (drawer === 'operation') {
      pickedInstrument = null;
      operationCashTouched = false;
    }
    if (drawer === 'payout') {
      payoutTouched = { kind: false, currency: false, cash: false };
    }
    if (drawer === 'operation' && state.operationEditLotId === null) {
      state.operationDraft = null;
    }
    if (drawer === 'valuation') {
      state.valuationDraft =
        session === null ? null : buildValuationDraft(session.getDocument());
    }
    document.body.style.overflow = 'hidden';
    paint();
    if (drawer === 'unlock') {
      focusPassphrase();
      return;
    }
    if (drawer === 'create') {
      focusCreateField('fileName');
      return;
    }
    if (drawer === 'valuation') {
      const first =
        root.querySelector<HTMLElement>('[data-valuation-price]') ??
        root.querySelector<HTMLElement>('[data-valuation-fx]') ??
        root.querySelector<HTMLElement>('[name="globalFx"]') ??
        root.querySelector<HTMLElement>('[name="date"]');
      first?.focus();
      return;
    }
    focusDialog();
  };

  /** Closing by hand (X, Escape, backdrop) asks before dropping a filled form. */
  const dismissDrawer = (): void => {
    if (state.busy) return;
    if (drawerTouched && !window.confirm('Hay datos sin guardar en el formulario. ¿Descartarlos?')) {
      return;
    }
    closeDrawer();
  };

  const closeDrawer = (): void => {
    if (state.busy) return;
    drawerTouched = false;

    const wasUnlock = state.drawer === 'unlock';
    const wasCreate = state.drawer === 'create';
    state.removePassphraseArmed = false;
    state.protectError = null;
    state.drawer = null;
    state.operationCatalog = null;
    state.operationLedger = null;
    state.operationDraft = null;
    state.operationEditLotId = null;
    resetPayoutState();
    state.valuationDraft = null;
    if (wasUnlock) {
      state.pendingFileName = null;
      state.unlockError = null;
      state.busy = false;
      pendingFileText = null;
      pendingFileHandle = null;
      fileEpoch += 1;
      sessionEpoch += 1;
    }
    if (wasCreate) {
      state.createError = null;
      state.createProtect = true;
      state.createFileName = DEFAULT_CREATE_FILE_NAME;
    }
    document.body.style.overflow = '';
    stopDictation();
    assistantAlternatives = [];
    paint();
    if (!wasUnlock && restoreAction) {
      root.querySelector<HTMLElement>(`[data-action="${restoreAction}"]`)?.focus();
    }
    restoreAction = null;
  };

  const clearToEmpty = (message?: string): void => {
    resetActiveSession();
    state.view = 'empty';
    state.drawer = null;
    state.selectedFileName = null;
    state.dashboard = null;
    state.operationCatalog = null;
    state.operationLedger = null;
    state.operationDraft = null;
    state.operationEditLotId = null;
    resetPayoutState();
    state.valuationDraft = null;
    state.busy = false;
    state.unlockError = null;
    state.pendingFileName = null;
    state.createFileName = DEFAULT_CREATE_FILE_NAME;
    state.createError = null;
    restoreAction = null;
    document.body.style.overflow = '';
    stopDictation();
    paint();
    const input = root.querySelector<HTMLInputElement>('[data-file-input]');
    if (input) input.value = '';
    if (message) showToast(message);
  };

  /**
   * Navigation between empty and demo must never let a stale real session
   * survive behind the new view, so it resets the same state as a close.
   */
  const showView = (view: 'demo' | 'empty'): void => {
    if (state.busy) return;

    resetActiveSession();
    restoreAction = null;
    state.drawer = null;
    state.selectedFileName = null;
    state.dashboard = view === 'demo' ? demoDashboard : null;
    state.operationCatalog = null;
    state.operationLedger = null;
    state.operationDraft = null;
    state.operationEditLotId = null;
    resetPayoutState();
    state.valuationDraft = null;
    state.busy = false;
    state.unlockError = null;
    state.pendingFileName = null;
    state.createFileName = DEFAULT_CREATE_FILE_NAME;
    state.createError = null;
    state.view = view;
    document.body.style.overflow = '';
    stopDictation();
    paint();
    const input = root.querySelector<HTMLInputElement>('[data-file-input]');
    if (input) input.value = '';
  };

  const handleFileSelection = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    input.value = '';
    if (file) await openFile(file, null);
  };

  const openWithPicker = async (): Promise<void> => {
    if (pickingFile) return;
    pickingFile = true;
    const epoch = fileEpoch;
    try {
      const handle = await pickOpenHandle();
      if (handle === null) return;
      const file = await handle.getFile();
      if (epoch === fileEpoch) await openFile(file, handle);
    } catch {
      showToast('No se pudo leer el archivo.');
    } finally {
      pickingFile = false;
    }
  };

  const openFile = async (file: File, handle: CarteraFileHandle | null): Promise<void> => {
    if (file.size > MAX_FILE_BYTES) {
      showToast('El archivo supera el límite de 50 MB.');
      return;
    }

    const epoch = ++fileEpoch;
    state.busy = true;
    paint();
    focusBusyTarget();

    let text: string;
    try {
      text = await file.text();
    } catch {
      if (epoch !== fileEpoch) return;
      state.busy = false;
      paint();
      showToast('No se pudo leer el archivo.');
      focusOpenFileControl();
      return;
    }

    if (epoch !== fileEpoch) return;

    let protection: 'encrypted' | 'none';
    try {
      protection = carteraProtection(text);
    } catch (error) {
      state.busy = false;
      paint();
      showToast(carteraErrorMessage(error));
      focusOpenFileControl();
      return;
    }

    pendingFileText = text;
    pendingFileHandle = handle;
    state.busy = false;
    state.pendingFileName = file.name;
    state.unlockError = null;
    if (protection === 'none') {
      await openPending(undefined);
      return;
    }
    openDrawer('unlock', 'open-file');
  };

  const submitUnlock = async (form: HTMLFormElement): Promise<void> => {
    const passphrase = fieldValue(form, 'passphrase');

    if (!passphrase.trim()) {
      state.unlockError = 'Ingresá la passphrase.';
      paint();
      focusPassphrase();
      return;
    }

    await openPending(passphrase);
  };

  /**
   * Opens the file held in `pendingFileText`. `passphrase` is undefined for
   * unencrypted files, which have no unlock drawer: errors surface as toasts.
   */
  const openPending = async (passphrase: string | undefined): Promise<void> => {
    const viaDrawer = passphrase !== undefined;
    const fileText = pendingFileText;
    const fileName = state.pendingFileName;
    if (fileText === null || fileName === null) {
      state.unlockError = 'Volvé a seleccionar el archivo.';
      paint();
      focusPassphrase();
      return;
    }

    if (
      session?.isDirty() === true &&
      !window.confirm('Hay cambios sin guardar. ¿Abrir otra cartera igual?')
    ) {
      state.drawer = null;
      state.busy = false;
      state.pendingFileName = null;
      state.unlockError = null;
      pendingFileText = null;
      pendingFileHandle = null;
      restoreAction = null;
      document.body.style.overflow = '';
      paint();
      focusSaveButton();
      showToast('Abrir cancelado.');
      return;
    }

    const epoch = ++sessionEpoch;
    state.busy = true;
    state.unlockError = null;
    paint();
    focusBusyTarget();

    try {
      const opened = await CarteraSession.open({ fileName, fileText, passphrase });
      if (epoch !== sessionEpoch) return;

      session = opened;
      fileHandle = pendingFileHandle;
      pendingFileHandle = null;
      resetLedgerView();
      syncProtectionState(opened);
      state.removePassphraseArmed = false;
      state.protectError = null;
      state.view = 'real';
      state.dashboard = opened.getDashboard();
      state.selectedFileName = opened.getFileName();
      state.market = createMarketState();
      state.busy = false;
      state.drawer = null;
      state.operationCatalog = null;
      state.operationLedger = null;
      state.operationDraft = null;
      state.operationEditLotId = null;
      resetPayoutState();
      state.pendingFileName = null;
      state.unlockError = null;
      pendingFileText = null;
      restoreAction = null;
      syncBeforeUnload();
      document.body.style.overflow = '';
      paint();
      focusSaveButton();
      showToast(
        opened.isProtected()
          ? 'Cartera abierta.'
          : 'Abriste un archivo sin passphrase: cualquiera que lo tenga puede leerlo. Podés protegerlo en Ajustes.',
      );
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      state.busy = false;
      if (viaDrawer) {
        state.unlockError = carteraErrorMessage(error);
        paint();
        focusPassphrase();
        return;
      }
      state.pendingFileName = null;
      pendingFileText = null;
      pendingFileHandle = null;
      paint();
      showToast(carteraErrorMessage(error));
      focusOpenFileControl();
    }
  };

  /** Marks the field in place: repainting would wipe the passphrases already typed. */
  const showPassphraseFormError = (form: HTMLFormElement, error: CreateError): void => {
    form.querySelectorAll<HTMLInputElement>('.input').forEach((input) => {
      const failed = input.name === error.field;
      input.setAttribute('aria-invalid', String(failed));
      const slot = form.querySelector<HTMLElement>(`#${input.id}-error`);
      if (slot) slot.textContent = failed ? error.message : '';
      if (failed) input.focus();
    });
  };

  const submitCreate = (form: HTMLFormElement): void => {
    const fileName = fieldValue(form, 'fileName').trim();
    const protect = form.querySelector<HTMLInputElement>('[name="protect"]')?.checked ?? true;
    const passphrase = protect ? fieldValue(form, 'passphrase') : '';
    const confirmation = protect ? fieldValue(form, 'passphraseConfirm') : '';
    const error = validateCreateFields(fileName, passphrase, confirmation, protect);

    if (error !== null) {
      state.createError = error;
      state.createFileName = fileName;
      state.createProtect = protect;
      showPassphraseFormError(form, error);
      return;
    }

    const created = CarteraSession.create({ fileName, passphrase: protect ? passphrase : null });
    session = created;
    fileHandle = null;
    resetLedgerView();
    syncProtectionState(created);
    state.removePassphraseArmed = false;
    state.protectError = null;
    state.createProtect = true;
    state.view = 'real';
    state.dashboard = created.getDashboard();
    state.selectedFileName = created.getFileName();
    state.market = createMarketState();
    state.busy = false;
    state.drawer = null;
    state.operationCatalog = null;
    state.operationLedger = null;
    state.operationDraft = null;
    state.operationEditLotId = null;
    resetPayoutState();
    state.unlockError = null;
    state.pendingFileName = null;
    state.createFileName = DEFAULT_CREATE_FILE_NAME;
    state.createError = null;
    restoreAction = null;
    syncBeforeUnload();
    document.body.style.overflow = '';
    paint();
    focusSaveButton();
    showToast(
      supportsFilePickers()
        ? 'Cartera creada. Guardá para elegir dónde queda el archivo.'
        : 'Cartera creada. Guardá el archivo para descargarla.',
    );
  };

  const submitProtect = (form: HTMLFormElement): void => {
    if (session === null || state.view !== 'real' || state.busy) return;

    const passphrase = fieldValue(form, 'passphrase');
    const confirmation = fieldValue(form, 'passphraseConfirm');
    const error = validatePassphraseFields(passphrase, confirmation);
    if (error !== null) {
      state.protectError = error;
      showPassphraseFormError(form, error);
      return;
    }

    try {
      session.setPassphrase(passphrase);
    } catch (caught) {
      state.protectError = { field: 'passphrase', message: carteraErrorMessage(caught) };
      paint();
      return;
    }
    syncProtectionState(session);
    state.protectError = null;
    state.dashboard = session.getDashboard();
    syncBeforeUnload();
    paint();
    showToast('Guardá el archivo para aplicar el cambio.');
  };

  const saveSession = async (): Promise<void> => {
    if (session === null) {
      showToast('Primero abrí o creá una cartera.');
      return;
    }
    if (state.busy) return;

    const active = session;
    const epoch = sessionEpoch;
    state.busy = true;
    paint();
    focusBusyTarget();

    let handle = fileHandle;
    const remembered = handle !== null;
    let fellBack = false;
    let writing = false;
    try {
      // The picker goes first: it needs the click that asked to save.
      if (handle === null && supportsFilePickers()) {
        try {
          handle = await pickSaveHandle(withCarteraExtension(active.getFileName()));
          if (handle === null) {
            if (epoch !== sessionEpoch || session !== active) return;
            state.busy = false;
            paint();
            focusSaveButton();
            return;
          }
        } catch {
          fellBack = true;
        }
        if (epoch !== sessionEpoch || session !== active) return;
      }

      const prepared = await active.prepareSave(handle?.name);
      if (epoch !== sessionEpoch || session !== active) return;

      // Deliver the file before committing the save. If that fails, the
      // session stays dirty and the beforeunload guard remains active.
      // A download is the last resort, so that saving is always possible.
      if (handle !== null) {
        writing = true;
        try {
          await writeCarteraFile(handle, prepared.text);
        } catch (error) {
          if (remembered) throw error;
          handle = null;
          fellBack = true;
        }
        writing = false;
      }
      if (epoch !== sessionEpoch || session !== active) return;
      if (handle === null) downloadCartera(prepared.fileName, prepared.text);
      if (epoch !== sessionEpoch || session !== active) return;
      fileHandle = handle;
      active.commitSave(prepared);
      syncProtectionState(active);
      state.dashboard = active.getDashboard();
      state.selectedFileName = active.getFileName();
      syncBeforeUnload();
      state.busy = false;
      paint();
      focusSaveButton();
      showToast(
        fellBack
          ? 'No se pudo escribir el archivo, así que se descargó una copia.'
          : 'Cartera guardada.',
      );
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      // Whatever made the write fail may persist: ask where to save next time.
      if (writing) fileHandle = null;
      state.busy = false;
      paint();
      focusSaveButton();
      showToast(
        isCarteraError(error)
          ? CARTERA_ERROR_MESSAGES[error.code]
          : writing
            ? 'No se pudo guardar en el archivo. Tocá Guardar de nuevo para elegir dónde.'
            : 'No se pudo guardar la cartera.',
      );
    }
  };

  const requestClose = (): void => {
    if (state.busy) return;

    if (state.view === 'real' && session !== null) {
      if (
        session.isDirty() &&
        !window.confirm('Hay cambios sin guardar. ¿Cerrar la cartera igual?')
      ) {
        return;
      }
      clearToEmpty('Cartera cerrada.');
      return;
    }

    if (state.view === 'demo') {
      clearToEmpty();
      return;
    }

    showToast('No hay una cartera abierta.');
  };

  const updateThemeControls = (): void => {
    const label = THEME_LABELS[state.theme];
    const toggle = root.querySelector<HTMLButtonElement>('[data-theme-toggle]');
    if (toggle) {
      toggle.innerHTML = themeIcon(state.theme);
      toggle.setAttribute('aria-label', `Cambiar tema. Actual: ${label}`);
      toggle.title = `Tema: ${label}`;
    }

    root.querySelectorAll<HTMLElement>('[data-theme-option]').forEach((button) => {
      button.setAttribute('aria-checked', String(button.dataset.themeOption === state.theme));
    });
  };

  const setTheme = (theme: Theme): void => {
    state.theme = theme;
    persistTheme(theme);
    applyTheme(theme, media);
    updateThemeControls();
  };

  // ---- Ledger tabs and performance chart -----------------------------------

  /** Repaints only the panels, so the tabs keep focus and nothing re-animates. */
  const updateLedgerPanels = (): void => {
    for (const tab of ['holdings', 'performance'] as const) {
      const active = tab === state.ledgerTab;
      const button = root.querySelector<HTMLElement>(`#ledger-tab-${tab}`);
      button?.setAttribute('aria-selected', String(active));
      if (button) button.tabIndex = active ? 0 : -1;
      const panel = root.querySelector<HTMLElement>(`#ledger-panel-${tab}`);
      if (!panel) continue;
      panel.hidden = !active;
      panel.innerHTML = active ? renderLedgerPanel(state, tab, today) : '';
    }
    const title = root.querySelector<HTMLElement>('#ledger-title');
    if (title) title.textContent = state.ledgerTab === 'holdings' ? 'Tenencias' : 'Rendimiento';
  };

  const selectLedgerTab = (tab: LedgerTab): void => {
    if (tab !== state.ledgerTab) {
      state.ledgerTab = tab;
      updateLedgerPanels();
    }
    root.querySelector<HTMLElement>(`#ledger-tab-${tab}`)?.focus();
  };

  const selectPerformanceRange = (value: string): void => {
    const range = PERFORMANCE_RANGES.find((item) => item.value === value)?.value;
    if (range === undefined) return;
    const dataOpen = root.querySelector<HTMLDetailsElement>('.perf-data')?.open === true;
    state.performanceRange = range;
    updateLedgerPanels();
    const data = root.querySelector<HTMLDetailsElement>('.perf-data');
    if (data) data.open = dataOpen;
    root.querySelector<HTMLInputElement>(`[name="performance-range"][value="${range}"]`)?.focus();
  };

  /** Repaints only the ledger panel; `focus` names the control that asked. */
  const applyHoldingsSort = (sort: UiState['holdingsSort'], focus: string): void => {
    state.holdingsSort = sort;
    updateLedgerPanels();
    root.querySelector<HTMLElement>(focus)?.focus();
  };

  /** Same column flips; a new one starts A–Z for names and largest first for numbers. */
  const toggleHoldingsSort = (value: string | undefined): void => {
    const key = HOLDINGS_SORT_KEYS.find((item) => item === value);
    if (key === undefined) return;
    const current = state.holdingsSort;
    const first = key === 'instrument' ? 'asc' : 'desc';
    const dir = current?.key !== key ? first : current.dir === 'asc' ? 'desc' : 'asc';
    applyHoldingsSort({ key, dir }, `[data-sort="${key}"]`);
  };

  const selectHoldingsSort = (value: string): void => {
    const [key, dir] = value.split(':');
    const sort =
      HOLDINGS_SORT_KEYS.includes(key as HoldingsSortKey) && (dir === 'asc' || dir === 'desc')
        ? { key: key as HoldingsSortKey, dir: dir as 'asc' | 'desc' }
        : null;
    applyHoldingsSort(sort, '[data-holdings-sort]');
  };

  const selectCompositionGroup = (value: string): void => {
    if (value !== 'instrument' && value !== 'type' && value !== 'platform' && value !== 'currency') return;
    state.compositionGroup = value;
    const section = root.querySelector<HTMLElement>('[data-composition]');
    if (section) section.outerHTML = renderComposition(state.dashboard ?? demoDashboard, value);
    root.querySelector<HTMLInputElement>(`[name="composition-group"][value="${value}"]`)?.focus();
  };

  const exportCsv = (): void => {
    if (session === null || state.view !== 'real' || state.busy) return;
    const document_ = session.getDocument();
    if (document_.lots.length === 0 && document_.payouts.length === 0) {
      showToast('Todavía no hay operaciones ni cobros para exportar.');
      return;
    }
    const name = session.getFileName().replace(/\.cartera$/i, '');
    try {
      downloadCsv(`${name}-movimientos.csv`, buildMovementsCsv(document_));
    } catch {
      showToast('No se pudo exportar el CSV.');
      return;
    }
    showToast('CSV exportado. No está cifrado: guardalo en un lugar seguro.');
  };

  /** Chart points of the plot on screen, built on first interaction. */
  const chartSamples = new WeakMap<Element, ChartSample[]>();

  const samplesFor = (chart: Element): ChartSample[] => {
    let samples = chartSamples.get(chart);
    if (samples === undefined) {
      const dashboard = state.dashboard ?? demoDashboard;
      samples = buildChartGeometry(
        buildPerformanceView(dashboard, state.performanceRange).points,
      ).samples;
      chartSamples.set(chart, samples);
    }
    return samples;
  };

  const setChartCursorHidden = (chart: Element, hidden: boolean): void => {
    chart
      .querySelectorAll<HTMLElement>(
        '[data-perf-tooltip], [data-perf-crosshair], [data-perf-marker]',
      )
      .forEach((element) => {
        element.hidden = hidden;
      });
  };

  /** Moves the crosshair and fills the tooltip in place: no repaint. */
  const showChartPoint = (chart: HTMLElement, index: number): void => {
    const samples = samplesFor(chart);
    const clamped = Math.min(Math.max(index, 0), samples.length - 1);
    const sample = samples[clamped];
    const tooltip = chart.querySelector<HTMLElement>('[data-perf-tooltip]');
    const crosshair = chart.querySelector<HTMLElement>('[data-perf-crosshair]');
    const marker = chart.querySelector<HTMLElement>('[data-perf-marker]');
    if (!sample || !tooltip || !crosshair || !marker) return;

    chart.setAttribute('aria-valuenow', String(clamped));
    chart.setAttribute('aria-valuetext', chartValueText(sample));
    for (const key of ['date', 'value', 'invested', 'result', 'change'] as const) {
      const slot = tooltip.querySelector<HTMLElement>(`[data-tip="${key}"]`);
      if (slot) slot.textContent = sample[key];
    }
    const left = `${(sample.x * 100).toFixed(3)}%`;
    crosshair.style.left = left;
    marker.style.left = left;
    marker.style.top = `${(sample.valueY * 100).toFixed(3)}%`;
    // Anchoring the tooltip by the same ratio keeps it inside the plot.
    tooltip.style.left = left;
    tooltip.style.transform = `translateX(-${left})`;
    tooltip.classList.toggle('perf-tooltip--bottom', sample.valueY < 0.5);
    setChartCursorHidden(chart, false);
  };

  const chartOf = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>('[data-perf-chart]') : null;

  const handleChartPointer = (event: PointerEvent): void => {
    const chart = chartOf(event.target);
    if (!chart) return;
    const bounds = chart.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const x = (event.clientX - bounds.left) / bounds.width;
    const samples = samplesFor(chart);
    // Samples are ordered by date: find the first one past the pointer.
    let low = 0;
    let high = samples.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((samples[middle]?.x ?? 0) < x) low = middle + 1;
      else high = middle;
    }
    const before = samples[low - 1];
    const after = samples[low];
    showChartPoint(chart, before && after && x - before.x < after.x - x ? low - 1 : low);
  };

  /** A lifted finger keeps the tooltip; a leaving mouse hides it. */
  const handleChartPointerOut = (event: PointerEvent): void => {
    const chart = chartOf(event.target);
    if (!chart || (event.type === 'pointerout' && event.pointerType !== 'mouse')) return;
    if (event.relatedTarget instanceof Node && chart.contains(event.relatedTarget)) return;
    setChartCursorHidden(chart, true);
  };

  const handleLedgerKeyDown = (event: KeyboardEvent): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || event.altKey || event.ctrlKey || event.metaKey) return;

    if (target.matches('[data-ledger-tab]')) {
      const other: LedgerTab = target.dataset.ledgerTab === 'holdings' ? 'performance' : 'holdings';
      const next: LedgerTab | null =
        event.key === 'ArrowLeft' || event.key === 'ArrowRight'
          ? other
          : event.key === 'Home'
            ? 'holdings'
            : event.key === 'End'
              ? 'performance'
              : null;
      if (next === null) return;
      event.preventDefault();
      selectLedgerTab(next);
      return;
    }

    if (!target.matches('[data-perf-chart]')) return;
    if (event.key === 'Escape') {
      setChartCursorHidden(target, true);
      return;
    }
    const current = Number(target.getAttribute('aria-valuenow'));
    const index =
      event.key === 'ArrowLeft' || event.key === 'ArrowDown'
        ? current - 1
        : event.key === 'ArrowRight' || event.key === 'ArrowUp'
          ? current + 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? Number(target.getAttribute('aria-valuemax'))
              : null;
    if (index === null) return;
    event.preventDefault();
    showChartPoint(target, index);
  };

  /** The FCI list loads itself the first time the fund field is focused. */
  const handleFocusIn = (event: FocusEvent): void => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.name === 'fciFund') {
      const button = target
        .closest<HTMLFormElement>('#real-operation-form')
        ?.querySelector<HTMLButtonElement>('[data-action="load-fci-catalog"]');
      if (state.fciCatalog.length === 0 && button && !button.disabled) void loadFciCatalog(button);
      else if (state.fciCatalog.length > 0) fillFciDatalist(target.form);
      return;
    }
  };

  const handleClick = (event: MouseEvent): void => {
    syncToday();
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.matches('[data-drawer-backdrop]')) {
      dismissDrawer();
      return;
    }

    const comboOption = target.closest<HTMLElement>('[data-combo-list] [role="option"]');
    if (comboOption) {
      const input = comboOption
        .closest('[data-combo]')
        ?.querySelector<HTMLInputElement>('[role="combobox"]');
      const index = Number(comboOption.id.split('-').pop());
      if (input) pickComboResult(input, index);
      return;
    }

    const tab = target.closest<HTMLElement>('[data-ledger-tab]');
    if (tab) {
      selectLedgerTab(tab.dataset.ledgerTab === 'performance' ? 'performance' : 'holdings');
      return;
    }

    const actionElement = target.closest<HTMLElement>('[data-action]');
    if (!actionElement || !root.contains(actionElement)) return;

    switch (actionElement.dataset.action) {
      case 'show-demo':
        showView('demo');
        break;
      case 'show-empty':
        showView('empty');
        break;
      case 'open-operation':
        if (state.view === 'empty') {
          showToast('Primero creá o abrí una cartera.');
          return;
        }
        if (state.view === 'real') {
          if (session === null) {
            showToast('Primero creá o abrí una cartera.');
            return;
          }
          state.operationCatalog = buildOperationCatalog(session.getDocument(), today);
          openDrawer('operation', 'open-operation');
          root
            .querySelector<HTMLSelectElement>(
              '#real-operation-form [name="platform"]',
            )
            ?.focus();
          return;
        }
        openDrawer('operation', 'open-operation');
        break;
      case 'edit-operation': {
        if (session === null) return;
        const lotId = actionElement.dataset.lot ?? '';
        const draft = buildOperationDraft(session.getDocument(), lotId);
        if (draft === null) {
          showToast('No se encontró la operación seleccionada.');
          return;
        }
        state.operationCatalog = buildOperationCatalog(session.getDocument(), draft.date);
        state.operationDraft = draft;
        state.operationEditLotId = lotId;
        openDrawer('operation', 'edit-operation');
        const editForm = root.querySelector<HTMLFormElement>('#real-operation-form');
        if (editForm) updateRealOperationForm(editForm);
        return;
      }
      case 'delete-operation': {
        if (session === null) return;
        const lotId = actionElement.dataset.lot ?? '';
        const row = state.operationLedger?.find((item) => item.id === lotId);
        const what =
          row === undefined
            ? 'esta operación'
            : `la ${row.side === 'buy' ? 'compra' : 'venta'} de ${formatQuantity(row.quantity)} ${row.ticker} del ${formatDate(row.date)}`;
        if (!window.confirm(`¿Eliminar ${what}?`)) return;
        try {
          state.dashboard = session.deleteOperation(lotId, { today });
          state.selectedFileName = session.getFileName();
          state.market = createMarketState();
          state.operationLedger = buildOperationLedger(session.getDocument());
          syncBeforeUnload();
          paint();
          showToast('Operación eliminada. Guardá el archivo para conservarla.');
        } catch (error) {
          showToast(
            error instanceof OperationInputError
              ? error.message
              : 'No se pudo eliminar la operación.',
          );
        }
        return;
      }
      case 'open-payout':
      case 'edit-payout': {
        if (session === null || state.view !== 'real') return;
        const action = actionElement.dataset.action;
        const id = actionElement.dataset.payout ?? '';
        const draft =
          action === 'edit-payout' ? buildPayoutDraft(session.getDocument(), id) : null;
        if (action === 'edit-payout' && draft === null) {
          showToast('No se encontró el cobro seleccionado.');
          return;
        }
        state.operationCatalog = buildOperationCatalog(session.getDocument(), draft?.date ?? today);
        state.payoutDraft = draft;
        state.payoutEditId = draft === null ? null : id;
        openDrawer('payout', action);
        const form = root.querySelector<HTMLFormElement>('#real-payout-form');
        if (form) updatePayoutForm(form);
        form?.querySelector<HTMLElement>('[name="holding"]')?.focus();
        return;
      }
      case 'delete-payout': {
        if (session === null) return;
        const id = actionElement.dataset.payout ?? '';
        const row = state.payoutLedger?.find((item) => item.id === id);
        const what =
          row === undefined
            ? 'este cobro'
            : `el cobro de ${formatNativePrice(row.currency, row.amount)} de ${row.ticker} del ${formatDate(row.date)}`;
        if (!window.confirm(`¿Eliminar ${what}?`)) return;
        try {
          state.dashboard = session.deletePayout(id, { today });
          state.selectedFileName = session.getFileName();
          state.market = createMarketState();
          syncBeforeUnload();
          paint();
          showToast('Cobro eliminado. Guardá el archivo para conservarlo.');
        } catch (error) {
          showToast(
            error instanceof PayoutInputError ? error.message : 'No se pudo eliminar el cobro.',
          );
        }
        return;
      }
      case 'toggle-passphrase': {
        const form = actionElement.closest('form');
        const show = form?.querySelector<HTMLInputElement>('[name="passphrase"]')?.type === 'password';
        const verb = show ? 'Ocultar' : 'Mostrar';
        actionElement.textContent = verb;
        actionElement.setAttribute('aria-label', `${verb} la passphrase`);
        form
          ?.querySelectorAll<HTMLInputElement>('[name="passphrase"], [name="passphraseConfirm"]')
          .forEach((input) => {
            input.type = show ? 'text' : 'password';
          });
        break;
      }
      case 'sort-holdings':
        toggleHoldingsSort(actionElement.dataset.sort);
        break;
      case 'export-csv':
        exportCsv();
        break;
      case 'open-settings':
        openDrawer('settings', 'open-settings');
        break;
      case 'close-drawer':
        dismissDrawer();
        break;
      case 'create-file':
        if (state.busy) return;
        openDrawer('create', 'create-file');
        break;
      case 'open-file':
        if (state.busy) return;
        if (supportsFilePickers()) void openWithPicker();
        else root.querySelector<HTMLInputElement>('[data-file-input]')?.click();
        break;
      case 'save-file':
        void saveSession();
        break;
      case 'remove-passphrase':
        if (session === null || state.view !== 'real' || state.busy) return;
        if (!state.removePassphraseArmed) {
          state.removePassphraseArmed = true;
          paint();
          root.querySelector<HTMLElement>('[data-action="remove-passphrase"]')?.focus();
          return;
        }
        session.removePassphrase();
        state.removePassphraseArmed = false;
        syncProtectionState(session);
        state.dashboard = session.getDashboard();
        syncBeforeUnload();
        paint();
        showToast('Guardá el archivo para aplicar el cambio.');
        break;
      case 'refresh-market':
        if (!(actionElement instanceof HTMLButtonElement) || actionElement.disabled) {
          return;
        }
        void refreshMarket();
        break;
      case 'load-fci-catalog':
        if (actionElement instanceof HTMLButtonElement && !actionElement.disabled) {
          void loadFciCatalog(actionElement);
        }
        break;
      case 'fetch-operation-fx':
        if (actionElement instanceof HTMLButtonElement && !actionElement.disabled) {
          void fetchOperationFx(actionElement);
        }
        break;
      case 'fetch-operation-price':
        if (actionElement instanceof HTMLButtonElement) {
          void fetchOperationPrice(actionElement);
        }
        break;
      case 'fetch-valuation-fx':
        if (actionElement instanceof HTMLButtonElement && !actionElement.disabled) {
          void fetchValuationFx(actionElement);
        }
        break;
      case 'assistant-dictate':
        toggleDictation();
        break;
      case 'assistant-alternative':
        applyAssistantAlternative(actionElement);
        break;
      case 'open-valuation':
        if (state.view !== 'real' || session === null) {
          showToast('Primero creá o abrí una cartera.');
          return;
        }
        openDrawer('valuation', 'open-valuation');
        return;
      case 'close-file':
        requestClose();
        break;
      case 'start-tour':
        openTour();
        break;
      case 'cycle-theme': {
        const index = THEME_ORDER.indexOf(state.theme);
        setTheme(THEME_ORDER[(index + 1) % THEME_ORDER.length] ?? 'system');
        break;
      }
      case 'set-theme': {
        const theme = actionElement.dataset.themeOption;
        if (theme === 'light' || theme === 'dark' || theme === 'system') setTheme(theme);
        break;
      }
      default:
        break;
    }
  };

  const handleFieldEvent = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target instanceof HTMLInputElement && target.matches('[data-file-input]')) {
      void handleFileSelection(target);
      return;
    }

    if (event.type === 'input' && target instanceof HTMLInputElement && target.getAttribute('role') === 'combobox') {
      if (event.isTrusted && pickedInstrument !== null && pickedInstrument.symbol !== target.value.trim().toUpperCase()) {
        pickedInstrument = null;
      }
      updateCombo(target);
    }

    if (
      event.type === 'change' &&
      target instanceof HTMLInputElement &&
      target.matches('#create-form [name="protect"]')
    ) {
      // Update in place: repainting would replay the drawer animation and wipe typed passphrases.
      const form = target.form;
      state.createProtect = target.checked;
      state.createError = null;
      form?.querySelectorAll<HTMLElement>('[data-protect-field]').forEach((element) => {
        element.hidden = !target.checked;
      });
      form
        ?.querySelectorAll<HTMLInputElement>('[name="passphrase"], [name="passphraseConfirm"]')
        .forEach((input) => {
          input.disabled = !target.checked;
          input.setAttribute('aria-invalid', 'false');
        });
      form?.querySelectorAll<HTMLElement>('[data-protect-field] .field-error').forEach((element) => {
        element.textContent = '';
      });
      const hint = root.querySelector<HTMLElement>('#create-protect-hint');
      if (hint) {
        hint.textContent = target.checked ? CREATE_PROTECT_HINT : CREATE_PLAIN_HINT;
        hint.classList.toggle('field-hint--warning', !target.checked);
      }
      return;
    }

    if (target instanceof HTMLSelectElement && target.matches('[data-holdings-sort]')) {
      if (event.type === 'change') selectHoldingsSort(target.value);
      return;
    }

    if (target instanceof HTMLInputElement && target.name === 'composition-group') {
      if (event.type === 'change') selectCompositionGroup(target.value);
      return;
    }

    if (target instanceof HTMLInputElement && target.name === 'performance-range') {
      if (event.type === 'change') selectPerformanceRange(target.value);
      return;
    }

    if (
      event.type === 'change' &&
      target instanceof HTMLInputElement &&
      target.matches('[data-setting-stale]')
    ) {
      if (session === null || state.view !== 'real') {
        target.value = String(state.dashboard?.stalePriceDays ?? 7);
        return;
      }

      const days = Number(target.value);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        target.value = String(session.getDocument().settings.stalePriceDays);
        showToast('Elegí un número entero entre 1 y 365 días.');
        return;
      }

      state.dashboard = session.setStalePriceDays(days);
      state.selectedFileName = session.getFileName();
      syncBeforeUnload();
      paint();
      showToast('Umbral de precios vencidos actualizado.');
      return;
    }

    if (target.closest('#real-operation-form, #real-payout-form, #valuation-form')) {
      drawerTouched = true;
    }

    if (target instanceof HTMLInputElement && target.matches('[data-operations-filter]')) {
      // `change` fires on blur: rebuilding the rows then would swallow the click that caused it.
      if (event.type !== 'input') return;
      state.operationsFilter = target.value;
      const body = root.querySelector<HTMLElement>('[data-operations-body]');
      if (body) body.innerHTML = renderOperationRows(state);
      const count = root.querySelector<HTMLElement>('[data-operations-count]');
      if (count) count.textContent = operationsCountText(state);
      return;
    }

    if (event.type === 'input' && target.closest('#create-form, #protect-form')) {
      const slot = root.querySelector<HTMLElement>(`#${target.id}-error`);
      if (slot) slot.textContent = '';
      target.setAttribute('aria-invalid', 'false');
    }

    const form = target.closest<HTMLFormElement>('#operation-form');
    if (form) updateOperationPreview(form);

    const realForm = target.closest<HTMLFormElement>('#real-operation-form');
    if (realForm) {
      const name = target.getAttribute('name');
      if (name === 'movesCash') {
        operationCashTouched = true;
        const error = realForm.querySelector<HTMLElement>('[data-operation-error="cash"]');
        if (error) error.textContent = '';
        target.setAttribute('aria-invalid', 'false');
      }
      // Editing a field the assistant filled takes the mark off.
      if (!applyingAssistant) {
        target.closest('[data-assistant-filled]')?.removeAttribute('data-assistant-filled');
      }
      updateRealOperationForm(realForm, event);
      const field = target.closest<HTMLElement>('[name]')?.getAttribute('name');
      if (field !== null && field !== undefined) {
        const error = realForm.querySelector<HTMLElement>(
          `[data-operation-error="${field}"]`,
        );
        if (error) error.textContent = '';
        target.setAttribute('aria-invalid', 'false');
      }
    }

    const payoutForm = target.closest<HTMLFormElement>('#real-payout-form');
    if (payoutForm) {
      updatePayoutForm(payoutForm, event);
      const name = target.getAttribute('name');
      const slot = name === 'fx' ? 'fxRate' : name === 'movesCash' ? 'cash' : name;
      const error = payoutForm.querySelector<HTMLElement>(`[data-payout-error="${slot}"]`);
      if (error) error.textContent = '';
      target.setAttribute('aria-invalid', 'false');
    }

    const valuationForm = target.closest<HTMLFormElement>('#valuation-form');
    if (valuationForm) {
      if (target instanceof HTMLInputElement && target.name === 'globalFx') {
        valuationForm.dataset.globalFxSource = 'manual';
        const fxStatus = valuationForm.querySelector<HTMLElement>(
          '[data-valuation-fx-status]',
        );
        if (fxStatus) fxStatus.textContent = 'Se guardará como tipo de cambio manual.';
      }
      if (
        target instanceof HTMLInputElement &&
        target.name === 'date' &&
        target.value !== today &&
        (valuationForm.dataset.globalFxSource === 'mep' ||
          valuationForm.dataset.globalFxSource === 'ccl')
      ) {
        const globalFxInput =
          valuationForm.querySelector<HTMLInputElement>('[name="globalFx"]');
        if (globalFxInput) {
          globalFxInput.value = '';
          globalFxInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        valuationForm.dataset.globalFxSource = 'manual';
        const fxStatus = valuationForm.querySelector<HTMLElement>(
          '[data-valuation-fx-status]',
        );
        if (fxStatus) {
          fxStatus.textContent =
            'Se quitó la referencia de hoy porque la fecha elegida es histórica.';
        }
      }
      const field = valuationFieldOf(target as HTMLElement);
      if (field !== null) {
        valuationForm.querySelectorAll<HTMLElement>('[data-valuation-error]').forEach(
          (slot) => {
            if (slot.dataset.valuationError === field) slot.textContent = '';
          },
        );
        target.setAttribute('aria-invalid', 'false');
      }
    }
  };

  const handleSubmit = (event: Event): void => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;

    if (form.id === 'unlock-form') {
      event.preventDefault();
      void submitUnlock(form);
      return;
    }

    if (form.id === 'create-form') {
      event.preventDefault();
      submitCreate(form);
      return;
    }

    if (form.id === 'protect-form') {
      event.preventDefault();
      submitProtect(form);
      return;
    }

    if (form.id === 'assistant-form') {
      event.preventDefault();
      applyAssistantPhrase();
      return;
    }

    if (form.id === 'real-operation-form') {
      event.preventDefault();
      submitRealOperation(form);
      return;
    }

    if (form.id === 'real-payout-form') {
      event.preventDefault();
      submitPayout(form);
      return;
    }

    if (form.id === 'valuation-form') {
      event.preventDefault();
      submitValuation(form);
      return;
    }

    if (form.id !== 'operation-form') return;

    // The form is a prototype; an implicit Enter submit must not reload the app.
    event.preventDefault();
    showToast('La demo no guarda operaciones. Creá tu cartera para cargar las tuyas.');
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 's' &&
      state.view === 'real' &&
      session !== null
    ) {
      event.preventDefault();
      // The tour owns the screen (and may be borrowing it) until it closes.
      if (tour?.isActive()) return;
      // Saving repaints the shell, which would drop what is typed in a drawer.
      if (state.drawer !== null) showToast('Cerrá el panel para guardar.');
      else if (!event.repeat) void saveSession();
      return;
    }
    if (!state.drawer) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      dismissDrawer();
      return;
    }

    if (event.key !== 'Tab') return;

    const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) return;

    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter((element) => element.closest('[hidden]') === null);

    const first = focusables[0];
    const last = focusables[focusables.length - 1];

    if (!first || !last) {
      event.preventDefault();
      dialog.focus();
      return;
    }

    const active = document.activeElement;
    if (!active || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
      return;
    }

    if (event.shiftKey && (active === first || active === dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const comboParts = (
    input: HTMLInputElement,
  ): { list: HTMLUListElement; status: HTMLElement | null } | null => {
    const list = input.closest('[data-combo]')?.querySelector<HTMLUListElement>('[data-combo-list]');
    return list ? { list, status: input.form?.querySelector<HTMLElement>('[data-catalog-status]') ?? null } : null;
  };

  const closeCombo = (input: HTMLInputElement): void => {
    const parts = comboParts(input);
    comboResults = [];
    comboActive = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (parts) {
      parts.list.hidden = true;
      parts.list.replaceChildren();
    }
  };

  const setComboActive = (input: HTMLInputElement, index: number): void => {
    const parts = comboParts(input);
    if (!parts || comboResults.length === 0) return;
    comboActive = (index + comboResults.length) % comboResults.length;
    parts.list.querySelectorAll<HTMLElement>('[role="option"]').forEach((option, position) => {
      const active = position === comboActive;
      option.setAttribute('aria-selected', String(active));
      if (active) {
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const updateCombo = (input: HTMLInputElement): void => {
    const parts = comboParts(input);
    if (!parts) return;
    const query = input.value.trim();
    if (query === '' || (pickedInstrument !== null && pickedInstrument.symbol === query.toUpperCase())) {
      closeCombo(input);
      return;
    }
    comboResults = searchInstruments(query, 12);
    comboActive = -1;
    input.removeAttribute('aria-activedescendant');
    if (comboResults.length === 0) {
      closeCombo(input);
      if (parts.status) parts.status.textContent = 'Sin coincidencias en el directorio. Podés cargar el ticker a mano.';
      return;
    }
    parts.list.innerHTML = renderComboOptions(comboResults);
    parts.list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (parts.status) {
      parts.status.textContent = `${comboResults.length} resultado${comboResults.length === 1 ? '' : 's'}. Usá las flechas y Enter para elegir.`;
    }
  };

  /** Applies a directory entry to the ticker combobox (shared by picking and the assistant). */
  const applyDirectoryEntry = (input: HTMLInputElement, entry: DirectoryEntry): void => {
    pickedInstrument = entry;
    closeCombo(input);
    input.value = entry.symbol;
    const panelInput = input.form?.querySelector<HTMLInputElement>('[name="data912Panel"]');
    if (panelInput) panelInput.value = entry.panel;
    const status = input.form?.querySelector<HTMLElement>('[data-catalog-status]');
    if (status) status.textContent = 'Elegiste un instrumento del directorio. Podés cambiar el nombre si querés.';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const pickComboResult = (input: HTMLInputElement, index: number): void => {
    const entry = comboResults[index];
    if (!entry) return;
    applyDirectoryEntry(input, entry);
  };

  // ---- Assistant: "Cargar con una frase" ----------------------------------

  const assistantStatus = (message: string): void => {
    const status = root.querySelector<HTMLElement>('[data-assistant-status]');
    if (status) status.textContent = message;
  };

  const renderAssistantAlternatives = (entries: DirectoryEntry[]): void => {
    assistantAlternatives = entries.slice(0, 3);
    const box = root.querySelector<HTMLElement>('[data-assistant-alternatives]');
    if (!box) return;
    box.hidden = assistantAlternatives.length === 0;
    box.innerHTML = assistantAlternatives
      .map(
        (entry) =>
          `<button type="button" class="link-btn" data-action="assistant-alternative" data-symbol="${escapeHtml(
            entry.symbol,
          )}" data-panel="${escapeHtml(entry.panel)}">¿Era ${escapeHtml(entry.symbol)} · ${escapeHtml(
            directoryKindLabel(entry),
          )}?</button>`,
      )
      .join('');
  };

  /** Fields the parser may add to ParsedOperation; read defensively. */
  type AssistantExtras = {
    priceConflict?: { stated: 'ARS' | 'USD'; instrument: 'ARS' | 'USD' } | null;
    fciHint?: boolean;
    total?: string | null;
  };

  const assistantSummary = (
    parsed: ParsedOperation,
    platformName: string | null,
    options: { instrument: ParsedOperation['instrument']; showPrice: boolean; notes: string[] },
  ): string => {
    const parts: string[] = [];
    if (parsed.side !== null) parts.push(parsed.side === 'buy' ? 'Compra' : 'Venta');
    const ticker =
      options.instrument === null
        ? ''
        : options.instrument.kind === 'existing'
          ? options.instrument.ticker
          : options.instrument.entry.symbol;
    const quantityText = parsed.quantityAll
      ? parsed.quantity !== null
        ? `todo (${formatQuantity(parsed.quantity)})`
        : 'todo'
      : parsed.quantity !== null
        ? formatQuantity(parsed.quantity)
        : '';
    const quantityAndTicker = [quantityText, ticker]
      .filter((part) => part !== '')
      .join(' ');
    if (quantityAndTicker !== '') parts.push(quantityAndTicker);
    if (platformName !== null) parts.push(platformName);
    if (parsed.date !== null) parts.push(formatDate(parsed.date));
    if (parsed.price !== null && options.showPrice) {
      const currency =
        parsed.priceCurrency ??
        (options.instrument?.kind === 'directory' ? options.instrument.entry.currency : null);
      parts.push(
        currency === null ? formatQuantity(parsed.price) : formatNativePrice(currency, parsed.price),
      );
    }
    const missing = parsed.missing.filter(
      // An instrument with a blank price fetches its own quote.
      (field) => !(field === 'price' && options.instrument !== null),
    );
    const extraNotes = [...options.notes];
    if (parsed.quantityAll && parsed.quantity === null) {
      extraNotes.push('Elegí la plataforma para vender todo.');
    }
    const notes = extraNotes.map((note) => `${note} `).join('');
    return `Entendí: ${parts.join(' · ')}. ${
      missing.length > 0
        ? `Falta: ${missing.map((field) => ASSISTANT_MISSING_LABELS[field]).join(', ')}. `
        : ''
    }${notes}Revisá y guardá.`;
  };

  /** Puts a field back to its rendered default and drops the assistant mark. */
  const resetAssistantField = (element: Element): void => {
    element.removeAttribute('data-assistant-filled');
    if (element.classList.contains('segmented')) {
      const radios = Array.from(element.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
      const initial = radios.find((radio) => radio.hasAttribute('checked')) ?? radios[0];
      if (initial) {
        initial.checked = true;
        initial.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else if (element instanceof HTMLSelectElement) {
      const options = Array.from(element.options);
      const initial = options.find((option) => option.hasAttribute('selected')) ?? options[0];
      if (initial) element.value = initial.value;
      element.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (element instanceof HTMLInputElement) {
      element.value = '';
      delete element.dataset.autoTicker;
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };

  /** Phrase context from the catalog plus the session's holdings and latest platform. */
  const buildPhraseContext = (catalog: OperationCatalog): PhraseContext => {
    const doc = session?.getDocument() ?? null;
    const holdings = new Map<string, { platformId: string; quantity: string }[]>();
    let recentPlatformId: string | null = null;
    if (doc !== null) {
      const positionsById = new Map(doc.positions.map((position) => [position.id, position]));
      const open = new Map<string, Decimal>();
      let recentDate = '';
      for (const lot of doc.lots) {
        const position = positionsById.get(lot.positionId);
        if (!position) continue;
        const quantity = new Decimal(lot.quantity);
        open.set(
          position.id,
          (open.get(position.id) ?? new Decimal(0))[lot.side === 'buy' ? 'plus' : 'minus'](
            quantity,
          ),
        );
        // Later array entries win ties: they were created later.
        if (lot.date >= recentDate) {
          recentDate = lot.date;
          recentPlatformId = position.platformId;
        }
      }
      for (const position of doc.positions) {
        const quantity = open.get(position.id);
        if (!quantity || !quantity.gt(0)) continue;
        const list = holdings.get(position.instrumentId) ?? [];
        list.push({ platformId: position.platformId, quantity: quantity.toFixed() });
        holdings.set(position.instrumentId, list);
      }
    }
    return {
      today,
      platforms: catalog.platforms.map((platform) => ({ id: platform.id, name: platform.name })),
      instruments: catalog.instruments.map((instrument) => ({
        id: instrument.id,
        ticker: instrument.ticker,
        name: instrument.name,
        currency: instrument.currency,
        holdings: holdings.get(instrument.id) ?? [],
      })),
      recentPlatformId,
    };
  };

  /**
   * Opens the payout form filled from the sentence. It never submits it, and it
   * only offers holdings that exist: with none named it stays and says so.
   */
  const openPayoutFromPhrase = (phrase: string, catalog: OperationCatalog): void => {
    if (session === null) return;
    const holdings = buildPayoutCatalog(session.getDocument());
    if (holdings.length === 0) {
      assistantStatus('Todavía no tenés tenencias para registrar cobros.');
      return;
    }
    const context = buildPhraseContext(catalog);
    const parsed = parsePayoutPhrase(phrase, {
      ...context,
      instruments: context.instruments.flatMap((instrument) => {
        const held = holdings.filter((item) => item.instrumentId === instrument.id);
        if (held.length === 0) return [];
        return [{ ...instrument, holdings: held.map((item) => ({ platformId: item.platformId, quantity: '1' })) }];
      }),
    });
    const first = parsed.holding ?? parsed.candidates[0];
    const selected = holdings.find(
      (item) => item.instrumentId === first?.instrumentId && item.platformId === first.platformId,
    );
    if (selected === undefined) {
      assistantStatus(
        parsed.unheldTicker !== null
          ? `No tenés ${parsed.unheldTicker} en la cartera: los cobros se cargan sobre tus tenencias.`
          : 'Falta: el instrumento. Nombrá una de tus tenencias.',
      );
      return;
    }

    openDrawer('payout', 'open-operation');
    drawerTouched = true;
    const form = root.querySelector<HTMLFormElement>('#real-payout-form');
    const holdingSelect = form?.querySelector<HTMLSelectElement>('[name="holding"]');
    if (!form || !holdingSelect) return;
    const field = <T extends HTMLElement = HTMLInputElement>(selector: string): T | null =>
      form.querySelector<T>(selector);

    const defaults = payoutDefaults(selected.type, selected.currency);
    holdingSelect.value = `${selected.instrumentId}|${selected.platformId}`;
    if (parsed.holding === null) {
      // Several platforms (or a wrong one): the user picks, nothing is guessed.
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Elegí la tenencia';
      placeholder.disabled = true;
      holdingSelect.prepend(placeholder);
      placeholder.selected = true;
    }
    const kind = field(`[name="kind"][value="${parsed.kind ?? defaults.kind}"]`);
    if (kind) kind.checked = true;
    const currency = field<HTMLSelectElement>('[name="currency"]');
    if (currency) currency.value = parsed.currency ?? defaults.currency;
    const date = field('[name="date"]');
    if (date) date.value = parsed.date ?? '';
    const amount = field('[name="amount"]');
    if (amount) amount.value = parsed.amount === null ? '' : toInputNumber(parsed.amount);
    // What was said stays when the user picks another holding.
    payoutTouched.kind = parsed.kind !== null;
    payoutTouched.currency = parsed.currency !== null;
    updatePayoutForm(form);

    const notes: string[] = [];
    if (parsed.missing.length > 0) {
      notes.push(`Falta: ${parsed.missing.map((item) => PAYOUT_MISSING_LABELS[item]).join(', ')}.`);
    }
    if (parsed.unheldPlatform !== null) {
      notes.push(`No tenés ${selected.ticker} en ${parsed.unheldPlatform}.`);
    }
    if (parsed.mixedKinds) notes.push('Cargá la renta y la amortización por separado.');
    if (parsed.kind === null || parsed.currency === null) {
      notes.push('Lo que no dijiste se completó según el instrumento.');
    }
    const status = field<HTMLElement>('[data-payout-phrase-status]');
    if (status) status.textContent = `Completé el cobro con tu frase. ${notes.join(' ')} Revisá y guardá.`.replace(/\s+/g, ' ');
    const firstMissing = parsed.missing[0];
    const control = firstMissing === undefined || firstMissing === 'platform' || firstMissing === 'instrument'
      ? holdingSelect
      : field(`[name="${firstMissing}"]`);
    control?.focus();
  };

  /** Parses the phrase and pre-fills the operation form. It never submits it. */
  const applyAssistantPhrase = (): void => {
    const opForm = root.querySelector<HTMLFormElement>('#real-operation-form');
    const phraseInput = root.querySelector<HTMLInputElement>('#assistant-phrase');
    const catalog = state.operationCatalog;
    if (!opForm || !phraseInput || catalog === null || state.operationDraft !== null) return;

    const parsed = parseOperationPhrase(phraseInput.value, buildPhraseContext(catalog));
    if (parsed.side === null && isPayoutPhrase(phraseInput.value)) {
      renderAssistantAlternatives([]);
      openPayoutFromPhrase(phraseInput.value, catalog);
      return;
    }
    const extras = parsed as ParsedOperation & AssistantExtras;
    const fciHint = extras.fciHint === true;
    const total = extras.total ?? null;
    // A fund phrase is not an instrument the assistant can fill yet.
    const instrument = fciHint ? null : parsed.instrument;

    const understood =
      parsed.side !== null ||
      parsed.quantity !== null ||
      parsed.price !== null ||
      parsed.fees !== null ||
      parsed.platformSource === 'said' ||
      instrument !== null ||
      fciHint ||
      total !== null;
    if (!understood) {
      renderAssistantAlternatives([]);
      assistantStatus('No entendí la operación. Probá con: compré 10 GGAL a 6.500 en IOL.');
      return;
    }

    let instrumentCurrency: 'ARS' | 'USD' | null = null;
    if (instrument?.kind === 'existing') {
      const existingId = instrument.id;
      instrumentCurrency =
        catalog.instruments.find((item) => item.id === existingId)?.currency ?? null;
    } else if (instrument?.kind === 'directory') {
      instrumentCurrency = instrument.entry.currency;
    }
    let conflict = extras.priceConflict ?? null;
    if (
      conflict === null &&
      parsed.price !== null &&
      parsed.priceCurrency !== null &&
      instrumentCurrency !== null &&
      parsed.priceCurrency !== instrumentCurrency
    ) {
      conflict = { stated: parsed.priceCurrency, instrument: instrumentCurrency };
    }
    const fillPrice = parsed.price !== null && conflict === null;

    // Clear what an earlier phrase filled and this one does not set again.
    const willSet = new Set<string>();
    if (parsed.side !== null) willSet.add('side');
    if (parsed.platform !== null) {
      willSet.add('platform');
      if (parsed.platform.kind === 'new') willSet.add('platformName');
    }
    if (instrument !== null) willSet.add('instrument');
    if (instrument?.kind === 'directory') willSet.add('ticker');
    if (parsed.date !== null) willSet.add('date');
    if (parsed.quantity !== null) willSet.add('quantity');
    if (fillPrice) willSet.add('price');
    if (parsed.fees !== null) willSet.add('fees');
    const stale = Array.from(opForm.querySelectorAll('[data-assistant-filled]')).filter(
      (element) =>
        !willSet.has(
          element.getAttribute('name') ?? (element.classList.contains('segmented') ? 'side' : ''),
        ),
    );
    // Inputs first, so selects and radios settle the final visibility.
    stale.sort(
      (a, b) =>
        Number(a instanceof HTMLSelectElement || a.classList.contains('segmented')) -
        Number(b instanceof HTMLSelectElement || b.classList.contains('segmented')),
    );
    applyingAssistant = true;
    try {
      for (const element of stale) resetAssistantField(element);
    } finally {
      applyingAssistant = false;
    }

    assistantQuantityAll = parsed.quantityAll && parsed.quantity === null;

    // A price fetched (or filled) for the previous instrument must not stick to a new one.
    if (instrument !== null && !fillPrice) {
      const priceInput = opForm.querySelector<HTMLInputElement>('[name="price"]');
      const selectedInstrument = opForm.querySelector<HTMLSelectElement>('[name="instrument"]');
      const tickerValue = (
        opForm.querySelector<HTMLInputElement>('[name="ticker"]')?.value ?? ''
      )
        .trim()
        .toUpperCase();
      const changed =
        instrument.kind === 'existing'
          ? selectedInstrument?.value !== instrument.id
          : selectedInstrument?.value !== '__new__' || tickerValue !== instrument.entry.symbol;
      if (
        changed &&
        priceInput &&
        priceInput.value.trim() !== '' &&
        (priceInput.dataset.autoTicker !== undefined ||
          priceInput.hasAttribute('data-assistant-filled'))
      ) {
        priceInput.value = '';
        delete priceInput.dataset.autoTicker;
        priceInput.removeAttribute('data-assistant-filled');
      }
    }

    const previousFocus = document.activeElement;
    const marked: Element[] = [];
    const field = (name: string): HTMLInputElement | HTMLSelectElement | null =>
      opForm.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
    const setValue = (
      name: string,
      value: string,
      eventName: 'input' | 'change',
    ): void => {
      const element = field(name);
      if (!element) return;
      element.value = value;
      if (element.value !== value) return;
      element.dispatchEvent(new Event(eventName, { bubbles: true }));
      marked.push(element);
    };

    let platformName: string | null = null;
    applyingAssistant = true;
    try {
      if (parsed.side !== null) {
        const radio = opForm.querySelector<HTMLInputElement>(
          `[name="side"][value="${parsed.side}"]`,
        );
        if (radio) {
          radio.checked = true;
          radio.dispatchEvent(new Event('change', { bubbles: true }));
          const group = radio.closest('.segmented');
          if (group) marked.push(group);
        }
      }

      if (parsed.platform !== null) {
        if (parsed.platform.kind === 'existing') {
          setValue('platform', parsed.platform.id, 'change');
          const platformId = parsed.platform.id;
          platformName = catalog.platforms.find((item) => item.id === platformId)?.name ?? null;
          if (platformName !== null && parsed.platformSource !== 'said' && parsed.platformSource !== null) {
            platformName = `${platformName} (${PLATFORM_SOURCE_LABELS[parsed.platformSource]})`;
          }
        } else {
          setValue('platform', '__new__', 'change');
          setValue('platformName', parsed.platform.name, 'input');
          platformName = parsed.platform.name;
        }
      }

      if (instrument?.kind === 'existing') {
        setValue('instrument', instrument.id, 'change');
      } else if (instrument?.kind === 'directory') {
        setValue('instrument', '__new__', 'change');
        const market = opForm.querySelector<HTMLInputElement>(
          '[name="instrumentSource"][value="market"]',
        );
        if (market && !market.checked) {
          market.checked = true;
          market.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }

      if (parsed.date !== null) setValue('date', parsed.date, 'input');
      if (parsed.quantity !== null) setValue('quantity', toInputNumber(parsed.quantity), 'input');
      if (fillPrice && parsed.price !== null) {
        const priceInput = field('price');
        // The price is the user's now: the ticker change must not wipe or refetch it.
        if (priceInput) delete priceInput.dataset.autoTicker;
        setValue('price', toInputNumber(parsed.price), 'input');
      }
      if (parsed.fees !== null) setValue('fees', toInputNumber(parsed.fees), 'input');

      if (instrument?.kind === 'directory') {
        const tickerInput = field('ticker');
        if (tickerInput instanceof HTMLInputElement) {
          applyDirectoryEntry(tickerInput, instrument.entry);
          marked.push(tickerInput);
        }
      }
    } finally {
      applyingAssistant = false;
    }

    for (const element of marked) element.setAttribute('data-assistant-filled', '');
    assistantPriceCurrency = fillPrice ? (parsed.priceCurrency ?? instrumentCurrency) : null;

    // An existing instrument without a stated price gets today's quote, like a new one.
    if (instrument?.kind === 'existing') {
      const priceInput = field('price');
      const priceButton = opForm.querySelector<HTMLButtonElement>(
        '[data-action="fetch-operation-price"]',
      );
      if (priceInput && priceInput.value.trim() === '' && priceButton && !priceButton.disabled) {
        // Mark the quote as automatic so a later phrase for another instrument clears it.
        priceInput.dataset.autoTicker = instrument.ticker;
        void fetchOperationPrice(priceButton);
      }
    }

    // A stated ARS price skips the quote fetch, which is what normally brings
    // today's MEP: suggest it here too, as the "Usar dólar MEP" button would.
    const fxInput = field('fx');
    const fxButton = opForm.querySelector<HTMLButtonElement>('[data-action="fetch-operation-fx"]');
    if (
      fillPrice &&
      fxInput !== null &&
      !fxInput.disabled &&
      fxInput.value.trim() === '' &&
      fieldValue(opForm, 'date') === today &&
      fxButton !== null &&
      !fxButton.disabled
    ) {
      void fetchOperationFx(fxButton);
    }

    // Selecting the market source can move focus; the assistant never steals it.
    if (previousFocus instanceof HTMLElement && previousFocus !== document.activeElement) {
      previousFocus.focus();
    }
    renderAssistantAlternatives(instrument?.kind === 'directory' ? parsed.alternatives : []);

    const notes: string[] = [];
    if (conflict !== null) {
      const label =
        instrument === null
          ? 'el instrumento'
          : instrument.kind === 'existing'
            ? instrument.ticker
            : instrument.entry.symbol;
      notes.push(
        `El precio dicho está en ${conflict.stated} pero ${label} cotiza en ${conflict.instrument}: revisalo.`,
      );
    }
    if (fciHint) {
      notes.push('Por ahora los fondos (FCI) se cargan a mano: elegí «Fondo común (FCI)».');
    }
    if (total !== null) {
      const totalCurrency = parsed.priceCurrency ?? instrumentCurrency ?? 'ARS';
      notes.push(
        `Monto total ${formatNativePrice(totalCurrency, total)}: completá cantidad o precio.`,
      );
    }
    assistantStatus(
      assistantSummary(parsed, platformName, { instrument, showPrice: fillPrice, notes }),
    );
  };

  const applyAssistantAlternative = (button: HTMLElement): void => {
    const opForm = root.querySelector<HTMLFormElement>('#real-operation-form');
    const tickerInput = opForm?.querySelector<HTMLInputElement>('[name="ticker"]');
    const entry = assistantAlternatives.find(
      (item) => item.symbol === button.dataset.symbol && item.panel === button.dataset.panel,
    );
    if (!opForm || !tickerInput || !entry) return;

    // A price stated (or fetched) for another listing must not carry over: blank it so
    // the ticker change fetches the quote of this one.
    let clearedPrice = false;
    const priceInput = opForm.querySelector<HTMLInputElement>('[name="price"]');
    if (
      priceInput &&
      priceInput.value.trim() !== '' &&
      (priceInput.dataset.autoTicker !== undefined ||
        (assistantPriceCurrency !== null && assistantPriceCurrency !== entry.currency))
    ) {
      priceInput.value = '';
      delete priceInput.dataset.autoTicker;
      priceInput.removeAttribute('data-assistant-filled');
      clearedPrice = true;
    }
    if (clearedPrice || priceInput?.value.trim() === '') assistantPriceCurrency = null;

    applyingAssistant = true;
    try {
      applyDirectoryEntry(tickerInput, entry);
    } finally {
      applyingAssistant = false;
    }
    tickerInput.setAttribute('data-assistant-filled', '');

    // "Sell everything" was computed for the first reading: recompute it for this one.
    let quantityNote = '';
    if (assistantQuantityAll) {
      const quantityInput = opForm.querySelector<HTMLInputElement>('[name="quantity"]');
      const platformId = opForm.querySelector<HTMLSelectElement>('[name="platform"]')?.value ?? '';
      const catalog = state.operationCatalog;
      const symbol = entry.symbol.toUpperCase();
      const heldInstrument = catalog
        ? buildPhraseContext(catalog).instruments.find(
            (item) => item.ticker.toUpperCase() === symbol,
          )
        : undefined;
      const held = heldInstrument?.holdings?.find((holding) => holding.platformId === platformId);
      if (quantityInput) {
        applyingAssistant = true;
        try {
          quantityInput.value = held === undefined ? '' : toInputNumber(held.quantity);
          quantityInput.dispatchEvent(new Event('input', { bubbles: true }));
        } finally {
          applyingAssistant = false;
        }
        if (held === undefined) {
          quantityInput.removeAttribute('data-assistant-filled');
          quantityNote = ' Completá la cantidad: no encontré tenencia de este instrumento en la plataforma.';
        } else {
          quantityInput.setAttribute('data-assistant-filled', '');
          quantityNote = ' Recalculé la cantidad con tu tenencia.';
        }
      }
    }
    renderAssistantAlternatives([]);
    // The button just left the DOM: keep focus somewhere meaningful.
    root.querySelector<HTMLInputElement>('#assistant-phrase')?.focus();
    assistantStatus(
      `Listo, cambié el instrumento a ${entry.symbol} · ${directoryKindLabel(entry)}.${
        clearedPrice ? ' Borré el precio dicho: traigo el de este instrumento.' : ''
      }${quantityNote} Revisá y guardá.`,
    );
  };

  // ---- Assistant: dictation ------------------------------------------------

  const setListening = (listening: boolean): void => {
    const mic = root.querySelector<HTMLElement>('[data-action="assistant-dictate"]');
    mic?.setAttribute('aria-pressed', String(listening));
  };

  function stopDictation(): void {
    dictationEpoch += 1;
    dictationPending = false;
    const active = recognition;
    recognition = null;
    if (active) {
      active.onresult = null;
      active.onerror = null;
      active.onend = null;
      try {
        active.abort();
      } catch {
        // Already stopped.
      }
    }
    setListening(false);
  }

  const startDictation = (Ctor: SpeechRecognitionCtor, withPhrases = true): void => {
    let instance: SpeechRecognitionLike;
    let phrasesSet = false;
    try {
      instance = new Ctor();
      instance.lang = 'es-AR';
      instance.interimResults = true;
      instance.continuous = false;
      instance.maxAlternatives = 1;
      // On-device only (D23): the audio never leaves the device.
      instance.processLocally = true;
      if (instance.processLocally !== true) {
        assistantStatus(DICTATION_UNAVAILABLE);
        return;
      }
      // Contextual biasing: the user's own tickers and platforms. Best effort.
      const PhraseCtor = (window as unknown as {
        SpeechRecognitionPhrase?: new (phrase: string, boost: number) => unknown;
      }).SpeechRecognitionPhrase;
      const catalog = state.operationCatalog;
      if (withPhrases && typeof PhraseCtor === 'function' && 'phrases' in instance && catalog) {
        try {
          instance.phrases = speechPhrases(buildPhraseContext(catalog)).map(
            (item) => new PhraseCtor(item.phrase, item.boost),
          );
          phrasesSet = true;
        } catch {
          // Biasing is optional: dictate without it.
        }
      }
    } catch {
      assistantStatus(DICTATION_UNAVAILABLE);
      return;
    }
    instance.onresult = (event) => {
      let transcript = '';
      let final = false;
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result) {
          transcript += result[0].transcript;
          final = result.isFinal;
        }
      }
      const input = root.querySelector<HTMLInputElement>('#assistant-phrase');
      if (input) input.value = transcript.trim();
      if (final) {
        stopDictation();
        applyAssistantPhrase();
      }
    };
    instance.onerror = (event) => {
      const code = event.error ?? '';
      stopDictation();
      if (code === 'aborted') return;
      if (code === 'phrases-not-supported' && phrasesSet) {
        // Retry once on-device without biasing; never fall back to the cloud.
        startDictation(Ctor, false);
        return;
      }
      assistantStatus(
        code === 'not-allowed'
          ? 'Permití el micrófono para dictar.'
          : code === 'no-speech'
            ? 'No escuché nada. Probá de nuevo.'
            : DICTATION_UNAVAILABLE,
      );
    };
    instance.onend = () => {
      if (recognition === instance) recognition = null;
      setListening(false);
    };
    recognition = instance;
    try {
      instance.start();
      setListening(true);
      assistantStatus('Escuchando… hablá ahora.');
    } catch {
      recognition = null;
      assistantStatus(DICTATION_UNAVAILABLE);
    }
  };

  const toggleDictation = (): void => {
    if (recognition !== null) {
      recognition.stop();
      return;
    }
    if (dictationPending) return;
    const Ctor = speechRecognitionCtor();
    if (Ctor === null || root.querySelector('#assistant-phrase') === null) {
      assistantStatus(DICTATION_UNAVAILABLE);
      return;
    }
    if (typeof Ctor.available !== 'function') {
      startDictation(Ctor);
      return;
    }
    const epoch = dictationEpoch;
    dictationPending = true;
    void (async () => {
      try {
        let availability = await Ctor.available?.(DICTATION_OPTIONS);
        if (
          (availability === 'downloadable' || availability === 'downloading') &&
          typeof Ctor.install === 'function'
        ) {
          if (epoch !== dictationEpoch) return;
          assistantStatus('Descargando el idioma para dictar sin conexión…');
          await Ctor.install(DICTATION_OPTIONS);
          availability = await Ctor.available?.(DICTATION_OPTIONS);
        }
        if (epoch !== dictationEpoch) return;
        if (availability !== 'available') {
          assistantStatus(DICTATION_UNAVAILABLE);
          return;
        }
        dictationPending = false;
        startDictation(Ctor);
      } catch {
        if (epoch === dictationEpoch) assistantStatus(DICTATION_UNAVAILABLE);
      } finally {
        if (epoch === dictationEpoch) dictationPending = false;
      }
    })();
  };

  const handleComboKeyDown = (event: KeyboardEvent): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.getAttribute('role') !== 'combobox') return;
    const open = input.getAttribute('aria-expanded') === 'true';
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!open) updateCombo(input);
      if (comboResults.length === 0) return;
      event.preventDefault();
      setComboActive(input, event.key === 'ArrowDown' ? comboActive + 1 : comboActive - 1);
    } else if (event.key === 'Enter' && open) {
      // Enter picks a result instead of submitting the form.
      event.preventDefault();
      pickComboResult(input, comboActive >= 0 ? comboActive : 0);
    } else if (event.key === 'Escape' && open) {
      // Close the list, not the drawer.
      event.preventDefault();
      event.stopPropagation();
      closeCombo(input);
    }
  };

  const handleComboPointerDown = (event: Event): void => {
    // Keep focus in the input so the click below can still pick the option.
    if (event.target instanceof Element && event.target.closest('[data-combo-list]')) event.preventDefault();
  };

  const handleFocusOut = (event: FocusEvent): void => {
    const input = event.target;
    if (input instanceof Element && input.matches('[data-perf-chart]')) setChartCursorHidden(input, true);
    if (input instanceof HTMLInputElement && input.getAttribute('role') === 'combobox') closeCombo(input);
  };

  /**
   * The tour explains a populated portfolio. From the start screen it borrows
   * the demo, then returns to the start screen for the last step and on close.
   */
  const openTour = (): void => {
    if (state.busy || tour?.isActive()) return;
    if (state.drawer !== null) closeDrawer();

    const fromEmpty = state.view === 'empty';
    if (fromEmpty) showView('demo');

    // The tour highlights the holdings table, which lives in the first tab.
    if (state.ledgerTab !== 'holdings') {
      state.ledgerTab = 'holdings';
      updateLedgerPanels();
    }

    const steps = fromEmpty ? [...TOUR_STEPS] : availableSteps(root);
    tour = startTour({
      root,
      steps,
      beforeStep: (step) => {
        if (!fromEmpty) return;
        const wanted = step.target === 'start' ? 'empty' : 'demo';
        if (state.view !== wanted) showView(wanted);
      },
      onClose: () => {
        tour = null;
        markTourSeen();
        if (fromEmpty && state.view === 'demo') showView('empty');
        // driver.js restores its own saved focus after this hook; land last.
        window.requestAnimationFrame(() => {
          root.querySelector<HTMLElement>('[data-action="start-tour"]')?.focus();
        });
      },
    });
  };

  const onMediaChange = (): void => {
    if (state.theme === 'system') applyTheme(state.theme, media);
  };

  root.addEventListener('click', handleClick);
  root.addEventListener('focusin', handleFocusIn);
  root.addEventListener('focusout', handleFocusOut);
  root.addEventListener('keydown', handleComboKeyDown);
  root.addEventListener('mousedown', handleComboPointerDown);
  root.addEventListener('input', handleFieldEvent);
  root.addEventListener('change', handleFieldEvent);
  root.addEventListener('submit', handleSubmit);
  root.addEventListener('keydown', handleLedgerKeyDown);
  root.addEventListener('pointerdown', handleChartPointer);
  root.addEventListener('pointermove', handleChartPointer);
  root.addEventListener('pointerout', handleChartPointerOut);
  root.addEventListener('pointercancel', handleChartPointerOut);
  document.addEventListener('keydown', handleKeyDown);
  media?.addEventListener('change', onMediaChange);

  paint();

  if (options.autoTour === true && state.view === 'empty' && !hasSeenTour()) {
    window.requestAnimationFrame(() => {
      if (root.isConnected && state.view === 'empty' && state.drawer === null) openTour();
    });
  }

  return {
    destroy: () => {
      stopDictation();
      tour?.destroy();
      tour = null;
      sessionEpoch += 1;
      fileEpoch += 1;
      session = null;
      pendingFileText = null;
      pendingFileHandle = null;
      fileHandle = null;
      root.removeEventListener('click', handleClick);
      root.removeEventListener('focusin', handleFocusIn);
      root.removeEventListener('focusout', handleFocusOut);
      root.removeEventListener('keydown', handleComboKeyDown);
      root.removeEventListener('mousedown', handleComboPointerDown);
      root.removeEventListener('input', handleFieldEvent);
      root.removeEventListener('change', handleFieldEvent);
      root.removeEventListener('submit', handleSubmit);
      root.removeEventListener('keydown', handleLedgerKeyDown);
      root.removeEventListener('pointerdown', handleChartPointer);
      root.removeEventListener('pointermove', handleChartPointer);
      root.removeEventListener('pointerout', handleChartPointerOut);
      root.removeEventListener('pointercancel', handleChartPointerOut);
      document.removeEventListener('keydown', handleKeyDown);
      syncBeforeUnload();
      media?.removeEventListener('change', onMediaChange);
      if (toastTimer !== undefined) window.clearTimeout(toastTimer);
      document.body.style.overflow = '';
      root.innerHTML = '';
    },
    getState: () => ({ ...state }),
  };
}
