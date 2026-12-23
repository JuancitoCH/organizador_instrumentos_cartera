import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Instrument, PriceQuote } from '../src/domain/types';
import {
  Data912Client,
  Data912Error,
  cclReference,
  fetchData912Catalog,
  fetchInstrumentQuotes,
  historicalPanelFor,
  mepReference,
  resolvePriceQuotes,
  toPriceQuote,
  type Data912CclResult,
  type Data912ErrorCode,
  type Data912Fetch,
  type Data912LiveQuote,
  type Data912MepResult,
} from '../src/infrastructure/market';
import { data912PanelFor } from '../src/domain/instrument-panel';

const FETCHED_AT = '2026-10-28T12:00:00.000Z';
const TRADE_DATE = '2026-10-28';

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

function createFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { fetchImpl: Data912Fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return handler(url, init);
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function expectData912Error(
  promise: Promise<unknown>,
  code: Data912ErrorCode,
): Promise<Data912Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Data912Error) {
      expect(error.code).toBe(code);
      return error;
    }
    throw error;
  }
  throw new Error('Expected a Data912Error.');
}

function makeClient(
  fetchImpl: Data912Fetch,
  options: { baseUrl?: string; timeoutMs?: number } = {},
): Data912Client {
  return new Data912Client({
    baseUrl: options.baseUrl ?? 'https://api.test',
    fetchImpl,
    now: () => FETCHED_AT,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
}

function makeInstrument(overrides: Partial<Instrument>): Instrument {
  return {
    id: 'instrument-1',
    ticker: 'AAPL',
    name: 'Apple CEDEAR',
    type: 'cedear',
    currency: 'USD',
    unitKind: 'unit',
    unitLabel: 'CEDEARs',
    quoteBasis: 'per_unit',
    dataSource: 'data912',
    ...overrides,
  };
}

function makeManualQuote(instrumentId: string, price: string): PriceQuote {
  return {
    instrumentId,
    date: TRADE_DATE,
    price,
    currency: 'USD',
    source: 'manual',
    timestamp: FETCHED_AT,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Data912Client.fetchLive', () => {
  it('normalizes numbers and strings, prefers close, and falls back to the midpoint', async () => {
    const { fetchImpl, calls } = createFetch(() =>
      jsonResponse([
        { symbol: 'AAPL', c: 28560, px_bid: 28500, px_ask: 28600, v: 120, pct_change: 1.5 },
        { symbol: 'GGAL', c: '123.45' },
        { symbol: 'AAL', c: '0', px_bid: '100', px_ask: '101' },
        { symbol: 'NOPRICE', c: 0, px_bid: 0, px_ask: 0 },
      ]),
    );
    const client = makeClient(fetchImpl, { baseUrl: 'https://api.test/' });

    const result = await client.fetchLive('arg_cedears');

    expect(calls[0]?.url).toBe('https://api.test/live/arg_cedears');
    expect(result).toEqual({
      panel: 'arg_cedears',
      fetchedAt: FETCHED_AT,
      quotes: [
        {
          symbol: 'AAPL',
          price: '28560',
          bid: '28500',
          ask: '28600',
          volume: '120',
          changePct: '1.5',
          panel: 'arg_cedears',
        },
        { symbol: 'GGAL', price: '123.45', panel: 'arg_cedears' },
        { symbol: 'AAL', price: '100.5', bid: '100', ask: '101', panel: 'arg_cedears' },
      ],
    });
  });

  it('rejects a row without a symbol with the row index', async () => {
    const { fetchImpl } = createFetch(() =>
      jsonResponse([
        { symbol: 'AAPL', c: 10 },
        { c: 20 },
      ]),
    );
    const client = makeClient(fetchImpl);

    const error = await expectData912Error(client.fetchLive('usa_stocks'), 'INVALID_RESPONSE');

    expect(error.details?.index).toBe('1');
  });

  it('rejects a non-array payload', async () => {
    const { fetchImpl } = createFetch(() => jsonResponse({ error: 'nope' }));
    const client = makeClient(fetchImpl);

    await expectData912Error(client.fetchLive('arg_bonds'), 'INVALID_RESPONSE');
  });
});

describe('fetchData912Catalog', () => {
  it('merges live panels, dedupes tickers, and infers instrument metadata', async () => {
    const rows: Record<string, unknown[]> = {
      arg_cedears: [{ symbol: 'AAPL', c: 100 }],
      arg_stocks: [{ symbol: 'GGAL', c: 200 }],
      arg_bonds: [{ symbol: 'AL30', c: 300 }],
      arg_notes: [{ symbol: 'S31', c: 400 }],
      usa_adrs: [{ symbol: 'AAPL', c: 500 }],
      usa_stocks: [{ symbol: 'MSFT', c: 600 }],
    };
    const { fetchImpl, calls } = createFetch((url) => {
      const panel = url.split('/').pop() ?? '';
      return jsonResponse(rows[panel] ?? []);
    });

    const entries = await fetchData912Catalog(makeClient(fetchImpl));

    expect(calls).toHaveLength(6);
    expect(entries.map((entry) => entry.symbol)).toEqual([
      'AAPL',
      'AL30',
      'GGAL',
      'MSFT',
      'S31',
    ]);
    expect(entries.find((entry) => entry.symbol === 'AAPL')).toMatchObject({
      panel: 'arg_cedears',
      type: 'cedear',
      currency: 'ARS',
      quoteBasis: 'per_unit',
    });
    expect(entries.find((entry) => entry.symbol === 'AL30')).toMatchObject({
      type: 'bond',
      quoteBasis: 'per_100_vn',
    });
  });
});

describe('Data912Client.fetchHistorical', () => {
  it('parses, sorts ascending, dedupes by date, and fills missing OHLCV', async () => {
    const { fetchImpl, calls } = createFetch(() =>
      jsonResponse([
        { date: '2026-10-02', o: 90, h: 110, l: 80, c: 100, v: 10 },
        { date: '2026-10-01', o: 50, h: 60, l: 40, c: 55, v: 5 },
        { date: '2026-10-02', o: 190, h: 210, l: 180, c: 200, v: 20 },
        { date: '2026-02-30', c: 10 },
        { date: '2026-10-03', c: 0 },
        { date: '2026-10-04' },
        { date: '2026-10-05', c: 70 },
      ]),
    );
    const client = makeClient(fetchImpl);

    const result = await client.fetchHistorical('cedears', ' aapl/ba ');

    expect(calls[0]?.url).toBe('https://api.test/historical/cedears/AAPL%2FBA');
    expect(result.panel).toBe('cedears');
    expect(result.ticker).toBe('AAPL/BA');
    expect(result.fetchedAt).toBe(FETCHED_AT);
    expect(result.bars).toEqual([
      { date: '2026-10-01', open: '50', high: '60', low: '40', close: '55', volume: '5' },
      { date: '2026-10-02', open: '190', high: '210', low: '180', close: '200', volume: '20' },
      { date: '2026-10-05', open: '70', high: '70', low: '70', close: '70', volume: '0' },
    ]);
  });

  it('throws NO_DATA when every row is invalid', async () => {
    const { fetchImpl } = createFetch(() =>
      jsonResponse([{ date: 'nope', c: 10 }, { date: '2026-10-01', c: 0 }]),
    );
    const client = makeClient(fetchImpl);

    await expectData912Error(client.fetchHistorical('stocks', 'GGAL'), 'NO_DATA');
  });

  it('rejects an empty ticker before making a request', async () => {
    const { fetchImpl, calls } = createFetch(() => jsonResponse([]));
    const client = makeClient(fetchImpl);

    await expectData912Error(client.fetchHistorical('bonds', '   '), 'INVALID_ARGUMENT');
    expect(calls).toHaveLength(0);
  });
});

describe('Data912Client.fetchMep / fetchCcl', () => {
  it('normalizes MEP rows and skips tickers without a valid rate', async () => {
    const { fetchImpl, calls } = createFetch(() =>
      jsonResponse([
        { ticker: 'MEP', close: 1570, bid: 1560, ask: 1580, mark: 1575, panel: 'mep' },
        { ticker: 'AL30', close: 0, mark: '1560' },
        { ticker: 'GD30', bid: '1500', ask: '1600' },
        { ticker: 'NOPE', close: 0, mark: -1, bid: 0, ask: 0 },
        { ticker: '', close: 100 },
      ]),
    );
    const client = makeClient(fetchImpl);

    const result = await client.fetchMep();

    expect(calls[0]?.url).toBe('https://api.test/live/mep');
    expect(result.rates).toEqual([
      { ticker: 'MEP', bid: '1560', ask: '1580', close: '1570', mark: '1575', panel: 'mep' },
      { ticker: 'AL30', close: '0', mark: '1560' },
      { ticker: 'GD30', bid: '1500', ask: '1600' },
    ]);
    expect(mepReference(result)).toEqual({
      arsPerUsd: '1560',
      source: 'mep',
      sampleSize: 3,
      timestamp: FETCHED_AT,
    });
  });

  it('normalizes CCL rows and computes the median', async () => {
    const { fetchImpl, calls } = createFetch(() =>
      jsonResponse([
        { ticker_usa: 'AAPL', ticker_ar: 'AAPLC', CCL_close: 1570, CCL_bid: 1560, CCL_ask: 1580 },
        { ticker_usa: 'MSFT', ticker_ar: 'MSFTC', CCL_close: 0, CCL_mark: '1560' },
        { ticker_usa: 'KO', ticker_ar: 'KOC', CCL_bid: '1500', CCL_ask: '1600' },
        { ticker_usa: '', ticker_ar: 'X', CCL_close: 100 },
        { ticker_usa: 'BAD', ticker_ar: 'BADC', CCL_close: 0, CCL_bid: 0, CCL_ask: 0 },
      ]),
    );
    const client = makeClient(fetchImpl);

    const result = await client.fetchCcl();

    expect(calls[0]?.url).toBe('https://api.test/live/ccl');
    expect(result.rates).toEqual([
      { tickerUsa: 'AAPL', tickerAr: 'AAPLC', bid: '1560', ask: '1580', close: '1570' },
      { tickerUsa: 'MSFT', tickerAr: 'MSFTC', close: '0', mark: '1560' },
      { tickerUsa: 'KO', tickerAr: 'KOC', bid: '1500', ask: '1600' },
    ]);
    expect(cclReference(result)).toEqual({
      arsPerUsd: '1560',
      source: 'ccl',
      sampleSize: 3,
      timestamp: FETCHED_AT,
    });
  });
});

describe('FX references', () => {
  it('prefers the current mark over the previous close', () => {
    expect(
      mepReference({
        fetchedAt: FETCHED_AT,
        rates: [{ ticker: 'AL30', close: '1500', mark: '1525', bid: '1510', ask: '1540' }],
      }).arsPerUsd,
    ).toBe('1525');
    expect(
      cclReference({
        fetchedAt: FETCHED_AT,
        rates: [{ tickerUsa: 'AAPL', tickerAr: 'AAPLC', close: '1600', bid: '1610', ask: '1630' }],
      }).arsPerUsd,
    ).toBe('1620');
  });

  it('averages the two middle values for an even sample', () => {
    const result: Data912MepResult = {
      fetchedAt: FETCHED_AT,
      rates: [
        { ticker: 'A', close: '400' },
        { ticker: 'B', close: '100' },
        { ticker: 'C', close: '300' },
        { ticker: 'D', close: '200' },
      ],
    };

    expect(mepReference(result)).toEqual({
      arsPerUsd: '250',
      source: 'mep',
      sampleSize: 4,
      timestamp: FETCHED_AT,
    });
  });

  it('uses mark and midpoint fallbacks per row', () => {
    const result: Data912CclResult = {
      fetchedAt: FETCHED_AT,
      rates: [
        { tickerUsa: 'A', tickerAr: 'AC', mark: '20' },
        { tickerUsa: 'B', tickerAr: 'BC', bid: '10', ask: '20' },
      ],
    };

    expect(cclReference(result)).toEqual({
      arsPerUsd: '17.5',
      source: 'ccl',
      sampleSize: 2,
      timestamp: FETCHED_AT,
    });
  });

  it('throws NO_DATA for an empty sample', () => {
    expect(() => mepReference({ fetchedAt: FETCHED_AT, rates: [] })).toThrow(Data912Error);
    expect(() => cclReference({ fetchedAt: FETCHED_AT, rates: [] })).toThrow(Data912Error);
  });
});

describe('Data912Client errors', () => {
  it('maps HTTP 429 to RATE_LIMITED', async () => {
    const { fetchImpl } = createFetch(() => jsonResponse({}, 429));
    const client = makeClient(fetchImpl);

    const error = await expectData912Error(client.fetchMep(), 'RATE_LIMITED');

    expect(error.status).toBe(429);
  });

  it('maps other non-2xx responses to HTTP_ERROR with the status', async () => {
    const { fetchImpl } = createFetch(() => jsonResponse({}, 500));
    const client = makeClient(fetchImpl);

    const error = await expectData912Error(client.fetchCcl(), 'HTTP_ERROR');

    expect(error.status).toBe(500);
  });

  it('maps a rejected fetch to NETWORK_ERROR', async () => {
    const { fetchImpl } = createFetch(() => {
      throw new Error('socket closed');
    });
    const client = makeClient(fetchImpl);

    const error = await expectData912Error(client.fetchLive('arg_stocks'), 'NETWORK_ERROR');

    expect(error.details?.reason).toBe('socket closed');
  });

  it('maps invalid JSON to INVALID_RESPONSE', async () => {
    const { fetchImpl } = createFetch(() => new Response('not-json', { status: 200 }));
    const client = makeClient(fetchImpl);

    await expectData912Error(client.fetchLive('arg_stocks'), 'INVALID_RESPONSE');
  });

  it('maps an aborted request to TIMEOUT', async () => {
    const { fetchImpl } = createFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const client = makeClient(fetchImpl, { timeoutMs: 5 });

    await expectData912Error(client.fetchLive('arg_stocks'), 'TIMEOUT');
  });

  it('maps a missing fetch implementation to NETWORK_ERROR', async () => {
    vi.stubGlobal('fetch', undefined);
    const client = new Data912Client({ baseUrl: 'https://api.test' });

    await expectData912Error(client.fetchLive('arg_stocks'), 'NETWORK_ERROR');
  });
});

describe('fetchInstrumentQuotes', () => {
  it('fetches only the panels needed by Data912-backed holdings', async () => {
    const { fetchImpl, calls } = createFetch((url) => {
      if (url.endsWith('/live/arg_cedears')) {
        return jsonResponse([{ symbol: 'AAPL', c: 28560 }]);
      }
      return jsonResponse([{ symbol: 'AL30', c: 100 }]);
    });
    const client = makeClient(fetchImpl);
    const cedear = makeInstrument({
      id: 'aapl',
      ticker: 'AAPL',
      type: 'cedear',
      currency: 'ARS',
    });
    const bond = makeInstrument({
      id: 'al30',
      ticker: 'AL30',
      type: 'bond',
      currency: 'ARS',
      data912Panel: 'arg_bonds',
      quoteBasis: 'per_100_vn',
    });
    const manual = makeInstrument({
      id: 'fci',
      ticker: 'FCI',
      dataSource: 'manual',
    });

    const result = await fetchInstrumentQuotes(
      client,
      [cedear, bond, manual],
      { date: TRADE_DATE },
    );

    expect(calls.map((call) => call.url).sort()).toEqual([
      'https://api.test/live/arg_bonds',
      'https://api.test/live/arg_cedears',
    ]);
    expect(result.panels.sort()).toEqual(['arg_bonds', 'arg_cedears']);
    expect(result.failedPanels).toEqual([]);
    expect(result.quotes.map((quote) => quote.instrumentId).sort()).toEqual([
      'aapl',
      'al30',
    ]);
    expect(result.quotes.every((quote) => quote.date === TRADE_DATE)).toBe(true);
  });

  it('includes legacy manual instruments with an inferable panel', async () => {
    const { fetchImpl } = createFetch(() => jsonResponse([{ symbol: 'AAPL', c: 1 }]));
    const client = makeClient(fetchImpl);
    const cedear = makeInstrument({
      id: 'aapl',
      ticker: 'AAPL',
      type: 'cedear',
      dataSource: 'manual',
    });

    const result = await fetchInstrumentQuotes(client, [cedear], { date: TRADE_DATE });

    expect(result.quotes.map((quote) => quote.instrumentId)).toEqual(['aapl']);
  });

  it('returns successful panels when another panel fails', async () => {
    const { fetchImpl } = createFetch((url) => {
      if (url.endsWith('/live/arg_cedears')) {
        return jsonResponse([{ symbol: 'AAPL', c: 1 }]);
      }
      return jsonResponse({ error: 'down' }, 500);
    });
    const client = makeClient(fetchImpl);
    const cedear = makeInstrument({
      id: 'aapl',
      type: 'cedear',
      currency: 'ARS',
    });
    const bond = makeInstrument({
      id: 'al30',
      type: 'bond',
      currency: 'ARS',
      data912Panel: 'arg_bonds',
    });

    const result = await fetchInstrumentQuotes(
      client,
      [cedear, bond],
      { date: TRADE_DATE },
    );

    expect(result.quotes.map((quote) => quote.instrumentId)).toEqual(['aapl']);
    expect(result.failedPanels).toEqual(['arg_bonds']);
  });

  it('throws only when every requested panel fails', async () => {
    const { fetchImpl } = createFetch(() => jsonResponse({ error: 'down' }, 500));
    const client = makeClient(fetchImpl);
    const cedear = makeInstrument({
      id: 'aapl',
      type: 'cedear',
      currency: 'ARS',
    });

    await expectData912Error(
      fetchInstrumentQuotes(client, [cedear], { date: TRADE_DATE }),
      'HTTP_ERROR',
    );
  });

  it('infers panels from common instrument types', () => {
    expect(data912PanelFor({ type: 'cedear' })).toBe('arg_cedears');
    expect(data912PanelFor({ type: 'stock_ar' })).toBe('arg_stocks');
    expect(data912PanelFor({ type: 'bond' })).toBe('arg_bonds');
    expect(data912PanelFor({ type: 'note' })).toBe('arg_notes');
    expect(data912PanelFor({ type: 'stock_us' })).toBeNull();
    expect(data912PanelFor({ type: 'etf', data912Panel: 'usa_stocks' })).toBe(
      'usa_stocks',
    );
  });
});

describe('pure helpers', () => {
  it('toPriceQuote uses the instrument currency and the data912 source', () => {
    const instrument = makeInstrument({ id: 'aapl', currency: 'USD' });
    const quote: Data912LiveQuote = {
      symbol: 'AAPL',
      price: '123.45',
      panel: 'usa_stocks',
    };

    expect(toPriceQuote(instrument, quote, { date: TRADE_DATE, timestamp: FETCHED_AT })).toEqual({
      instrumentId: 'aapl',
      date: TRADE_DATE,
      price: '123.45',
      currency: 'USD',
      source: 'data912',
      timestamp: FETCHED_AT,
    });
  });

  it('resolvePriceQuotes honors data912Ticker and the manual override', () => {
    const aapl = makeInstrument({
      id: 'aapl',
      ticker: 'aapl',
      data912Ticker: 'AAPL',
    });
    const ggal = makeInstrument({ id: 'ggal', ticker: 'GGAL' });
    const fci = makeInstrument({ id: 'fci', ticker: 'FCI', dataSource: 'manual' });
    const missing = makeInstrument({ id: 'missing', ticker: 'MISSING' });

    const liveQuotes: Data912LiveQuote[] = [
      { symbol: 'AAPL', price: '100', panel: 'usa_stocks' },
      { symbol: 'GGAL', price: '50', panel: 'arg_stocks' },
    ];
    const manual = new Map<string, PriceQuote>([
      ['aapl', makeManualQuote('aapl', '99')],
      ['fci', makeManualQuote('fci', '10')],
    ]);

    const resolved = resolvePriceQuotes([aapl, ggal, fci, missing], liveQuotes, {
      date: TRADE_DATE,
      timestamp: FETCHED_AT,
      manual,
    });

    expect([...resolved.keys()]).toEqual(['aapl', 'ggal', 'fci']);
    expect(resolved.get('aapl')?.price).toBe('99');
    expect(resolved.get('aapl')?.source).toBe('manual');
    expect(resolved.get('ggal')).toEqual({
      instrumentId: 'ggal',
      date: TRADE_DATE,
      price: '50',
      currency: 'USD',
      source: 'data912',
      timestamp: FETCHED_AT,
    });
    expect(resolved.get('fci')?.price).toBe('10');
  });

  it('resolvePriceQuotes omits instruments without a manual or live quote', () => {
    const aapl = makeInstrument({ id: 'aapl', ticker: 'AAPL' });
    const manualOnly = makeInstrument({ id: 'fci', ticker: 'FCI', dataSource: 'manual' });

    const resolved = resolvePriceQuotes([aapl, manualOnly], [], {
      date: TRADE_DATE,
      timestamp: FETCHED_AT,
    });

    expect(resolved.size).toBe(0);
  });

  it('historicalPanelFor maps only the supported live panels', () => {
    expect(historicalPanelFor('arg_stocks')).toBe('stocks');
    expect(historicalPanelFor('arg_cedears')).toBe('cedears');
    expect(historicalPanelFor('arg_bonds')).toBe('bonds');
    expect(historicalPanelFor('arg_notes')).toBeNull();
    expect(historicalPanelFor('arg_corp')).toBeNull();
    expect(historicalPanelFor('arg_options')).toBeNull();
    expect(historicalPanelFor('usa_adrs')).toBeNull();
    expect(historicalPanelFor('usa_stocks')).toBeNull();
  });
});
