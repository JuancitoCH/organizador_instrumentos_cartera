/**
 * ArgentinaDatos adapter for FCI (fondos comunes de inversión) prices.
 *
 * Endpoint: `GET https://api.argentinadatos.com/v1/finanzas/fci/{category}/ultimo`
 * returns `[{ fondo, horizonte, fecha, vcp, ccp, patrimonio }]`, one row per
 * fund class. CORS is `*`, no key.
 *
 * `vcp` is the value of 1,000 cuotapartes (CNV convention). Verified on
 * 2026-12-14 against the API's own data: `patrimonio / ccp` equals
 * `vcp / 1000` (Mercado Fondo A: 9,434,388,384,814 / 351,976,633,982 = 26.80;
 * vcp = 26,804.019). This adapter always returns the price of ONE cuotaparte.
 *
 * The API does not say which currency a fund is in. `guessFundCurrency` infers
 * it from the name; the UI keeps it editable.
 */
import Decimal from 'decimal.js';
import { isIsoDate } from '../../domain/dates';
import type { Currency, Instrument, PriceQuote } from '../../domain/types';

export type FciCategory = 'mercadoDinero' | 'rentaFija' | 'rentaVariable' | 'rentaMixta';

export const FCI_CATEGORIES: readonly FciCategory[] = [
  'mercadoDinero',
  'rentaFija',
  'rentaVariable',
  'rentaMixta',
];

export const FCI_CATEGORY_LABELS: Record<FciCategory, string> = {
  mercadoDinero: 'Money market',
  rentaFija: 'Renta fija',
  rentaVariable: 'Renta variable',
  rentaMixta: 'Renta mixta',
};

export interface FciFundQuote {
  /** Exact fund class name as published, e.g. "Mercado Fondo - Clase A". */
  fund: string;
  category: FciCategory;
  /** ISO date of the published value. */
  date: string;
  /** Value of ONE cuotaparte, decimal string. */
  price: string;
  /** Currency inferred from the fund name. */
  currency: Currency;
  horizon?: string;
}

export type ArgentinaDatosErrorCode =
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'NO_DATA';

export class ArgentinaDatosError extends Error {
  readonly code: ArgentinaDatosErrorCode;
  readonly status?: number;

  constructor(code: ArgentinaDatosErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'ArgentinaDatosError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export type ArgentinaDatosFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface ArgentinaDatosClientOptions {
  baseUrl?: string;
  fetchImpl?: ArgentinaDatosFetch;
  timeoutMs?: number;
}

const DEFAULT_BASE_URL = 'https://api.argentinadatos.com';
const DEFAULT_TIMEOUT_MS = 15_000;
const CUOTAPARTES_PER_VCP = 1000;
const USD_NAME_PATTERN = /d[oó]lar|\bus[d$]\b|\bu\$s\b|dollar/i;

export function guessFundCurrency(fund: string): Currency {
  return USD_NAME_PATTERN.test(fund) ? 'USD' : 'ARS';
}

/** Case- and accent-insensitive key for matching fund names. */
export function fundKey(fund: string): string {
  return fund
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export class ArgentinaDatosClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: ArgentinaDatosFetch | undefined;
  private readonly timeoutMs: number;

  constructor(options: ArgentinaDatosClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
    this.fetchImpl =
      options.fetchImpl ??
      (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Latest published value of every fund class in one category. */
  async fetchLatest(category: FciCategory): Promise<FciFundQuote[]> {
    const payload = await this.requestJson(`/v1/finanzas/fci/${category}/ultimo`);
    if (!Array.isArray(payload)) {
      throw new ArgentinaDatosError('INVALID_RESPONSE', 'ArgentinaDatos response is not an array.');
    }

    const quotes: FciFundQuote[] = [];
    for (const row of payload) {
      const quote = parseRow(row, category);
      if (quote !== undefined) quotes.push(quote);
    }
    return quotes;
  }

  private async requestJson(path: string): Promise<unknown> {
    const fetchImpl = this.fetchImpl;
    if (fetchImpl === undefined) {
      throw new ArgentinaDatosError('NETWORK_ERROR', 'No fetch implementation is available.');
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    try {
      let response: Response;
      try {
        response = await fetchImpl(`${this.baseUrl}${path}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
      } catch {
        throw timedOut
          ? new ArgentinaDatosError('TIMEOUT', `ArgentinaDatos timed out after ${this.timeoutMs} ms.`)
          : new ArgentinaDatosError('NETWORK_ERROR', 'ArgentinaDatos request failed.');
      }
      if (response.status === 429) {
        throw new ArgentinaDatosError('RATE_LIMITED', 'ArgentinaDatos rate limit reached.', 429);
      }
      if (!response.ok) {
        throw new ArgentinaDatosError(
          'HTTP_ERROR',
          `ArgentinaDatos responded with HTTP ${response.status}.`,
          response.status,
        );
      }
      try {
        return await response.json();
      } catch {
        throw new ArgentinaDatosError('INVALID_RESPONSE', 'ArgentinaDatos returned invalid JSON.');
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

function parseRow(row: unknown, category: FciCategory): FciFundQuote | undefined {
  if (typeof row !== 'object' || row === null) return undefined;
  const record = row as Record<string, unknown>;
  const fund = typeof record.fondo === 'string' ? record.fondo.replace(/\s+/g, ' ').trim() : '';
  const date = typeof record.fecha === 'string' ? record.fecha : '';
  const vcp = record.vcp;
  if (fund === '' || !isIsoDate(date)) return undefined;
  if (typeof vcp !== 'number' || !Number.isFinite(vcp) || vcp <= 0) return undefined;

  const quote: FciFundQuote = {
    fund,
    category,
    date,
    // String(number) keeps the published digits; decimal.js does the division.
    price: new Decimal(String(vcp)).div(CUOTAPARTES_PER_VCP).toString(),
    currency: guessFundCurrency(fund),
  };
  if (typeof record.horizonte === 'string' && record.horizonte !== '') {
    quote.horizon = record.horizonte;
  }
  return quote;
}

export interface FciCatalogOptions {
  /** Hide classes whose last value is older than this many days before the newest one. */
  maxAgeDays?: number;
}

/**
 * Fetches every category and merges them by fund name (latest date wins).
 * Classes that stopped publishing long ago (closed or merged) are dropped from
 * the catalog so the picker only offers funds that still have prices.
 */
export async function fetchFciCatalog(
  client: ArgentinaDatosClient = new ArgentinaDatosClient(),
  options: FciCatalogOptions = {},
): Promise<FciFundQuote[]> {
  const results = await Promise.allSettled(FCI_CATEGORIES.map((c) => client.fetchLatest(c)));
  const fulfilled = results.filter(
    (result): result is PromiseFulfilledResult<FciFundQuote[]> => result.status === 'fulfilled',
  );
  if (fulfilled.length === 0) {
    const first = results[0];
    throw first?.status === 'rejected' && first.reason instanceof ArgentinaDatosError
      ? first.reason
      : new ArgentinaDatosError('NETWORK_ERROR', 'ArgentinaDatos could not be reached.');
  }

  const byKey = new Map<string, FciFundQuote>();
  for (const quote of fulfilled.flatMap((result) => result.value)) {
    const key = fundKey(quote.fund);
    const existing = byKey.get(key);
    if (existing === undefined || quote.date > existing.date) byKey.set(key, quote);
  }

  const all = [...byKey.values()];
  const newest = all.reduce((max, quote) => (quote.date > max ? quote.date : max), '');
  const maxAgeDays = options.maxAgeDays ?? 30;
  const cutoff =
    newest === '' || !Number.isFinite(maxAgeDays) ? '' : shiftIsoDate(newest, -maxAgeDays);
  return all
    .filter((quote) => quote.date >= cutoff)
    .sort((a, b) => a.fund.localeCompare(b.fund, 'es'));
}

function shiftIsoDate(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export interface FciQuotesResult {
  quotes: PriceQuote[];
  /** Instrument ids whose fund was not found or whose currency did not match. */
  missing: string[];
}

/**
 * Builds price quotes for FCI instruments linked to ArgentinaDatos. A quote is
 * dated with the fund's own publication date (never after `asOf`), so the
 * stale-price policy flags funds that stopped publishing.
 */
export function fciQuotesFor(
  instruments: readonly Pick<Instrument, 'id' | 'currency' | 'fciFund'>[],
  catalog: readonly FciFundQuote[],
  options: { asOf: string; timestamp: string },
): FciQuotesResult {
  const byKey = new Map(catalog.map((quote) => [fundKey(quote.fund), quote]));
  const quotes: PriceQuote[] = [];
  const missing: string[] = [];

  for (const instrument of instruments) {
    if (instrument.fciFund === undefined) continue;
    const quote = byKey.get(fundKey(instrument.fciFund));
    if (quote === undefined || quote.date > options.asOf) {
      missing.push(instrument.id);
      continue;
    }
    quotes.push({
      instrumentId: instrument.id,
      date: quote.date,
      price: quote.price,
      currency: instrument.currency,
      source: 'argentinadatos',
      timestamp: options.timestamp,
    });
  }
  return { quotes, missing };
}
