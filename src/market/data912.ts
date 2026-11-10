/**
 * Data912 market-data adapter: live quotes, historical closes, MEP/CCL.
 * Normalizes wire shapes into decimal-string domain values. No caching,
 * retries, or rate-limit backoff in this slice. No default export.
 */
import Decimal from 'decimal.js';
import { isIsoDate } from '../engine/dates';
import type {
  Currency,
  Instrument,
  InstrumentType,
  PriceQuote,
  QuoteBasis,
} from '../engine/types';
export type Data912LivePanel =
  | 'arg_stocks' | 'arg_cedears' | 'arg_bonds' | 'arg_notes'
  | 'arg_corp' | 'arg_options' | 'usa_adrs' | 'usa_stocks';
export type Data912HistoricalPanel = 'stocks' | 'cedears' | 'bonds';
export interface Data912LiveQuote {
  symbol: string; price: string; bid?: string; ask?: string;
  volume?: string; changePct?: string; panel: Data912LivePanel;
}
export interface Data912HistoricalBar {
  date: string; open: string; high: string; low: string; close: string; volume: string;
}
export interface Data912MepRate {
  ticker: string; bid?: string; ask?: string; close?: string; mark?: string; panel?: string;
}
export interface Data912CclRate {
  tickerUsa: string; tickerAr: string; bid?: string; ask?: string; close?: string; mark?: string;
}
export interface Data912LiveResult {
  panel: Data912LivePanel; fetchedAt: string; quotes: Data912LiveQuote[];
}
export interface Data912CatalogEntry {
  symbol: string;
  panel: Data912LivePanel;
  type: InstrumentType;
  currency: Currency;
  quoteBasis: QuoteBasis;
}
export interface Data912HistoricalResult {
  panel: Data912HistoricalPanel; ticker: string; fetchedAt: string;
  bars: Data912HistoricalBar[];
}
export interface Data912MepResult {
  fetchedAt: string; rates: Data912MepRate[];
}
export interface Data912CclResult {
  fetchedAt: string; rates: Data912CclRate[];
}
export interface Data912FxReference {
  /** ARS per 1 USD. */
  arsPerUsd: string; source: 'mep' | 'ccl'; sampleSize: number; timestamp: string;
}

export type Data912ErrorCode =
  | 'NETWORK_ERROR' | 'HTTP_ERROR' | 'RATE_LIMITED' | 'TIMEOUT'
  | 'INVALID_RESPONSE' | 'INVALID_ARGUMENT' | 'NO_DATA';
export class Data912Error extends Error {
  readonly code: Data912ErrorCode;
  readonly status?: number;
  readonly details?: Readonly<Record<string, string>>;

  constructor(
    code: Data912ErrorCode,
    message: string,
    options: { status?: number; details?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = 'Data912Error';
    this.code = code;
    if (options.status !== undefined) this.status = options.status;
    if (options.details !== undefined) this.details = options.details;
  }
}
export type Data912Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export interface Data912ClientOptions {
  baseUrl?: string; fetchImpl?: Data912Fetch; timeoutMs?: number; now?: () => Date | string;
}
const DEFAULT_BASE_URL = 'https://data912.com';
const DEFAULT_TIMEOUT_MS = 15_000;
const DECIMAL_PATTERN = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
export class Data912Client {
  private readonly baseUrl: string;
  private readonly fetchImpl: Data912Fetch | undefined;
  private readonly timeoutMs: number;
  private readonly now: () => Date | string;
  constructor(options: Data912ClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ??
      (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new Data912Error('INVALID_ARGUMENT', 'timeoutMs must be a positive number.');
    }
  }
  async fetchLive(panel: Data912LivePanel): Promise<Data912LiveResult> {
    const rows = await this.fetchRows(`/live/${panel}`);
    const quotes: Data912LiveQuote[] = [];

    rows.forEach((row, index) => {
      if (!isRecord(row)) throw invalidRow(index, 'Data912 live row is not an object.');
      const symbol = stringValue(row.symbol);
      if (symbol === undefined) throw invalidRow(index, 'Data912 live row is missing a symbol.');
      const price = livePrice(row);
      if (price === undefined) return;

      const quote: Data912LiveQuote = { symbol, price, panel };
      const bid = decimalString(row.px_bid); if (bid !== undefined) quote.bid = bid;
      const ask = decimalString(row.px_ask); if (ask !== undefined) quote.ask = ask;
      const volume = decimalString(row.v); if (volume !== undefined) quote.volume = volume;
      const changePct = decimalString(row.pct_change);
      if (changePct !== undefined) quote.changePct = changePct;
      quotes.push(quote);
    });

    return { panel, fetchedAt: this.timestamp(), quotes };
  }
  async fetchHistorical(
    panel: Data912HistoricalPanel,
    ticker: string,
  ): Promise<Data912HistoricalResult> {
    const normalizedTicker = normalizeTicker(ticker);
    if (normalizedTicker === undefined) {
      throw new Data912Error('INVALID_ARGUMENT', 'ticker must be a non-empty string.');
    }

    const path = `/historical/${panel}/${encodeURIComponent(normalizedTicker)}`;
    const rows = await this.fetchRows(path);
    const byDate = new Map<string, Data912HistoricalBar>();

    for (const row of rows) {
      if (!isRecord(row)) continue;
      const date = stringValue(row.date);
      const close = positiveDecimal(row.c);
      if (date === undefined || !isIsoDate(date) || close === undefined) continue;
      byDate.set(date, {
        date, open: positiveDecimal(row.o) ?? close, high: positiveDecimal(row.h) ?? close,
        low: positiveDecimal(row.l) ?? close, close, volume: nonNegativeDecimal(row.v) ?? '0',
      });
    }

    if (byDate.size === 0) {
      throw new Data912Error('NO_DATA', `Data912 returned no historical bars for ${normalizedTicker}.`);
    }

    const bars = [...byDate.values()].sort((left, right) =>
      left.date < right.date ? -1 : left.date > right.date ? 1 : 0,
    );
    return { panel, ticker: normalizedTicker, fetchedAt: this.timestamp(), bars };
  }
  async fetchMep(): Promise<Data912MepResult> {
    const rows = await this.fetchRows('/live/mep');
    const rates: Data912MepRate[] = [];

    for (const row of rows) {
      if (!isRecord(row)) continue;
      const ticker = stringValue(row.ticker);
      if (ticker === undefined) continue;

      const rate: Data912MepRate = { ticker };
      setDecimal(rate, 'bid', row.bid);
      setDecimal(rate, 'ask', row.ask);
      setDecimal(rate, 'close', row.close);
      setDecimal(rate, 'mark', row.mark);
      const panel = stringValue(row.panel);
      if (panel !== undefined) rate.panel = panel;
      if (mepRowRate(rate) !== undefined) rates.push(rate);
    }

    return { fetchedAt: this.timestamp(), rates };
  }
  async fetchCcl(): Promise<Data912CclResult> {
    const rows = await this.fetchRows('/live/ccl');
    const rates: Data912CclRate[] = [];

    for (const row of rows) {
      if (!isRecord(row)) continue;
      const tickerUsa = stringValue(row.ticker_usa);
      const tickerAr = stringValue(row.ticker_ar);
      if (tickerUsa === undefined || tickerAr === undefined) continue;

      const rate: Data912CclRate = { tickerUsa, tickerAr };
      setDecimal(rate, 'bid', row.CCL_bid);
      setDecimal(rate, 'ask', row.CCL_ask);
      setDecimal(rate, 'close', row.CCL_close);
      setDecimal(rate, 'mark', row.CCL_mark);
      if (cclRowRate(rate) !== undefined) rates.push(rate);
    }

    return { fetchedAt: this.timestamp(), rates };
  }
  private timestamp(): string {
    const value = this.now();
    return typeof value === 'string' ? value : value.toISOString();
  }
  private async fetchRows(path: string): Promise<readonly unknown[]> {
    const payload = await this.requestJson(path);
    if (!Array.isArray(payload)) {
      throw new Data912Error('INVALID_RESPONSE', `Data912 ${path} response is not an array.`);
    }
    return payload;
  }
  private async requestJson(path: string): Promise<unknown> {
    const fetchImpl = this.fetchImpl;
    if (fetchImpl === undefined) {
      throw new Data912Error('NETWORK_ERROR', 'No fetch implementation is available.');
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeoutMs);
    const timeoutError = (): Data912Error =>
      new Data912Error('TIMEOUT', `Data912 request timed out after ${this.timeoutMs} ms.`);

    try {
      let response: Response;
      try {
        response = await fetchImpl(`${this.baseUrl}${path}`, {
          method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal,
        });
      } catch (error) {
        throw timedOut
          ? timeoutError()
          : new Data912Error('NETWORK_ERROR', 'Data912 request failed.', {
              details: { reason: errorMessage(error) },
            });
      }

      if (response.status === 429) {
        throw new Data912Error('RATE_LIMITED', 'Data912 rate limit reached.', { status: 429 });
      }
      if (!response.ok) {
        throw new Data912Error('HTTP_ERROR', `Data912 responded with HTTP ${response.status}.`, {
          status: response.status,
        });
      }

      try {
        return await response.json();
      } catch (error) {
        throw timedOut
          ? timeoutError()
          : new Data912Error('INVALID_RESPONSE', 'Data912 returned invalid JSON.', {
              details: { reason: errorMessage(error) },
            });
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
/** Median MEP rate for the result, as ARS per USD. */
export function mepReference(result: Data912MepResult): Data912FxReference {
  const values = result.rates
    .map((rate) => mepRowRate(rate))
    .filter((rate): rate is string => rate !== undefined);
  return fxReference(values, 'mep', result.fetchedAt);
}

/** Median CCL rate for the result, as ARS per USD. */
export function cclReference(result: Data912CclResult): Data912FxReference {
  const values = result.rates
    .map((rate) => cclRowRate(rate))
    .filter((rate): rate is string => rate !== undefined);
  return fxReference(values, 'ccl', result.fetchedAt);
}

export function toPriceQuote(
  instrument: Pick<Instrument, 'id' | 'currency'>,
  quote: Data912LiveQuote,
  options: { date: string; timestamp: string },
): PriceQuote {
  return {
    instrumentId: instrument.id, date: options.date, price: quote.price,
    currency: instrument.currency, source: 'data912', timestamp: options.timestamp,
  };
}

export function resolvePriceQuotes(
  instruments: readonly Data912QuoteTarget[],
  liveQuotes: readonly Data912LiveQuote[],
  options: { date: string; timestamp: string; manual?: ReadonlyMap<string, PriceQuote> },
): Map<string, PriceQuote> {
  const liveBySymbol = new Map<string, Data912LiveQuote>();
  for (const quote of liveQuotes) liveBySymbol.set(quote.symbol.toUpperCase(), quote);

  const resolved = new Map<string, PriceQuote>();
  for (const instrument of instruments) {
    const manual = options.manual?.get(instrument.id);
    if (manual !== undefined) {
      resolved.set(instrument.id, manual);
      continue;
    }
    const symbol = (instrument.data912Ticker ?? instrument.ticker).toUpperCase();
    const quote = liveBySymbol.get(symbol);
    if (quote !== undefined) resolved.set(instrument.id, toPriceQuote(instrument, quote, options));
  }
  return resolved;
}

export interface Data912InstrumentQuotesResult {
  quotes: PriceQuote[];
  panels: Data912LivePanel[];
  failedPanels: Data912LivePanel[];
}

/**
 * Minimal shape needed to resolve a Data912 quote. Full `Instrument` objects
 * satisfy it, and the operation form can build one for a ticker that has not
 * been saved yet.
 */
export interface Data912QuoteTarget {
  id: string;
  ticker: string;
  currency: Currency;
  type: InstrumentType;
  data912Panel?: NonNullable<Instrument['data912Panel']>;
  data912Ticker?: string;
}

/** Panel used to refresh an instrument, either stored or inferred from its type. */
export function data912PanelFor(
  instrument: Pick<Instrument, 'type' | 'data912Panel'>,
): NonNullable<Instrument['data912Panel']> | null {
  if (instrument.data912Panel !== undefined) return instrument.data912Panel;

  switch (instrument.type) {
    case 'cedear': return 'arg_cedears';
    case 'stock_ar': return 'arg_stocks';
    case 'bond': return 'arg_bonds';
    case 'note': return 'arg_notes';
    default: return null;
  }
}

/**
 * Fetches live quotes for Data912-backed instruments, one panel at a time.
 *
 * Partial panel failures are returned as `failedPanels`; only a total failure
 * throws. Instruments with a known panel are fetched even when they still say
 * `dataSource: 'manual'`; instruments without a panel never trigger network
 * work.
 */
export async function fetchInstrumentQuotes(
  client: Pick<Data912Client, 'fetchLive'>,
  instruments: readonly Data912QuoteTarget[],
  options: { date: string },
): Promise<Data912InstrumentQuotesResult> {
  const groups = new Map<Data912LivePanel, Data912QuoteTarget[]>();

  for (const instrument of instruments) {
    const panel = data912PanelFor(instrument);
    if (panel === null) continue;
    const group = groups.get(panel);
    if (group === undefined) groups.set(panel, [instrument]);
    else group.push(instrument);
  }

  const panels = [...groups.keys()];
  if (panels.length === 0) return { quotes: [], panels, failedPanels: [] };

  const results = await Promise.allSettled(
    panels.map(async (panel) => ({
      panel,
      instruments: groups.get(panel) ?? [],
      live: await client.fetchLive(panel),
    })),
  );

  const quotes: PriceQuote[] = [];
  const failedPanels: Data912LivePanel[] = [];
  let firstError: unknown;

  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      const failed = panels[index];
      if (failed !== undefined) failedPanels.push(failed);
      firstError ??= result.reason;
      return;
    }

    const resolved = resolvePriceQuotes(result.value.instruments, result.value.live.quotes, {
      date: options.date,
      timestamp: result.value.live.fetchedAt,
    });
    quotes.push(...resolved.values());
  });

  if (failedPanels.length === panels.length) {
    throw firstError instanceof Error
      ? firstError
      : new Data912Error('NETWORK_ERROR', 'Data912 quote refresh failed.');
  }

  return { quotes, panels, failedPanels };
}

export function historicalPanelFor(panel: Data912LivePanel): Data912HistoricalPanel | null {
  switch (panel) {
    case 'arg_stocks': return 'stocks';
    case 'arg_cedears': return 'cedears';
    case 'arg_bonds': return 'bonds';
    default: return null;
  }
}
function fxReference(
  values: readonly string[],
  source: 'mep' | 'ccl',
  timestamp: string,
): Data912FxReference {
  if (values.length === 0) {
    throw new Data912Error('NO_DATA', `Data912 returned no ${source.toUpperCase()} rates.`);
  }
  const sorted = values.map((value) => new Decimal(value)).sort((left, right) => left.cmp(right));
  const lower = sorted[Math.floor((sorted.length - 1) / 2)] as Decimal;
  const upper = sorted[Math.floor(sorted.length / 2)] as Decimal;
  return {
    arsPerUsd: lower.plus(upper).div(2).toString(),
    source, sampleSize: sorted.length, timestamp,
  };
}
const CATALOG_PANELS: readonly Data912LivePanel[] = [
  'arg_cedears',
  'arg_stocks',
  'arg_bonds',
  'arg_notes',
  'usa_adrs',
  'usa_stocks',
];
const CATALOG_METADATA: Record<
  Data912LivePanel,
  { type: InstrumentType; currency: Currency; quoteBasis: QuoteBasis }
> = {
  arg_cedears: { type: 'cedear', currency: 'ARS', quoteBasis: 'per_unit' },
  arg_stocks: { type: 'stock_ar', currency: 'ARS', quoteBasis: 'per_unit' },
  arg_bonds: { type: 'bond', currency: 'ARS', quoteBasis: 'per_100_vn' },
  arg_notes: { type: 'note', currency: 'ARS', quoteBasis: 'percent_of_par' },
  arg_corp: { type: 'bond', currency: 'ARS', quoteBasis: 'per_100_vn' },
  arg_options: { type: 'other', currency: 'ARS', quoteBasis: 'per_unit' },
  usa_adrs: { type: 'stock_us', currency: 'USD', quoteBasis: 'per_unit' },
  usa_stocks: { type: 'stock_us', currency: 'USD', quoteBasis: 'per_unit' },
};

/**
 * Builds a ticker catalog from Data912 live panels.
 *
 * Data912 does not expose instrument names, so entries only carry ticker and
 * inferred instrument metadata. The name stays manual in the operation form.
 */
export async function fetchData912Catalog(
  client: Data912Client = new Data912Client(),
): Promise<Data912CatalogEntry[]> {
  const results = await Promise.allSettled(
    CATALOG_PANELS.map((panel) => client.fetchLive(panel)),
  );
  const bySymbol = new Map<string, Data912CatalogEntry>();

  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    const metadata = CATALOG_METADATA[result.value.panel];
    for (const quote of result.value.quotes) {
      const symbol = quote.symbol.trim().toUpperCase();
      if (symbol === '' || bySymbol.has(symbol)) continue;
      bySymbol.set(symbol, { symbol, panel: result.value.panel, ...metadata });
    }
  }

  if (bySymbol.size === 0) {
    const failure = results.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected' && failure.reason instanceof Data912Error) {
      throw failure.reason;
    }
    throw new Data912Error('NO_DATA', 'Data912 returned no catalog symbols.');
  }

  return [...bySymbol.values()].sort((left, right) =>
    left.symbol.localeCompare(right.symbol),
  );
}

function mepRowRate(rate: Data912MepRate): string | undefined {
  return selectRate(rate.close, rate.mark, rate.bid, rate.ask);
}
function cclRowRate(rate: Data912CclRate): string | undefined {
  return selectRate(rate.close, rate.mark, rate.bid, rate.ask);
}
function selectRate(
  close: string | undefined,
  mark: string | undefined,
  bid: string | undefined,
  ask: string | undefined,
): string | undefined {
  const selectedClose = positiveDecimal(close);
  if (selectedClose !== undefined) return selectedClose;
  const selectedMark = positiveDecimal(mark);
  if (selectedMark !== undefined) return selectedMark;
  const selectedBid = positiveDecimal(bid);
  const selectedAsk = positiveDecimal(ask);
  return selectedBid !== undefined && selectedAsk !== undefined
    ? midpoint(selectedBid, selectedAsk)
    : undefined;
}
function livePrice(row: Record<string, unknown>): string | undefined {
  const close = positiveDecimal(row.c);
  if (close !== undefined) return close;
  const bid = positiveDecimal(row.px_bid);
  const ask = positiveDecimal(row.px_ask);
  return bid !== undefined && ask !== undefined ? midpoint(bid, ask) : undefined;
}
function midpoint(first: string, second: string): string {
  return new Decimal(first).plus(new Decimal(second)).div(2).toString();
}
function positiveDecimal(value: unknown): string | undefined {
  return boundedDecimal(value, false);
}
function nonNegativeDecimal(value: unknown): string | undefined {
  return boundedDecimal(value, true);
}
function boundedDecimal(value: unknown, allowZero: boolean): string | undefined {
  const text = decimalString(value);
  if (text === undefined) return undefined;
  const parsed = parseDecimal(text);
  if (parsed === undefined) return undefined;
  return allowZero ? (parsed.gte(0) ? text : undefined) : (parsed.gt(0) ? text : undefined);
}
function parseDecimal(value: string): Decimal | undefined {
  const parsed = new Decimal(value);
  return parsed.isFinite() ? parsed : undefined;
}
function decimalString(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return DECIMAL_PATTERN.test(trimmed) ? trimmed : undefined;
  }
  return undefined;
}
function normalizeTicker(value: string): string | undefined {
  const trimmed = value.trim().toUpperCase();
  return trimmed.length === 0 ? undefined : trimmed;
}
function stringValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function setDecimal(
  target: { bid?: string; ask?: string; close?: string; mark?: string },
  key: 'bid' | 'ask' | 'close' | 'mark',
  value: unknown,
): void {
  const text = decimalString(value);
  if (text !== undefined) target[key] = text;
}
function invalidRow(index: number, message: string): Data912Error {
  return new Data912Error('INVALID_RESPONSE', message, { details: { index: String(index) } });
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
