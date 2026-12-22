import { describe, expect, it } from 'vitest';
import {
  ArgentinaDatosClient,
  ArgentinaDatosError,
  fciQuotesFor,
  fetchFciCatalog,
  fundKey,
  guessFundCurrency,
  type ArgentinaDatosFetch,
} from '../src/infrastructure/market';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function routedFetch(routes: Record<string, unknown>): { fetchImpl: ArgentinaDatosFetch; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetchImpl: async (url) => {
      urls.push(url);
      const category = /fci\/([A-Za-z]+)\/ultimo$/.exec(url)?.[1] ?? '';
      const body = routes[category];
      if (body === undefined) return jsonResponse({ error: 'not found' }, 404);
      return jsonResponse(body);
    },
  };
}

const MONEY_MARKET = [
  { fondo: 'Mercado Fondo - Clase A', horizonte: 'corto', fecha: '2026-12-11', vcp: 26804.019, ccp: 1, patrimonio: 1 },
  { fondo: 'Fima Premium Dólares - Clase A', horizonte: 'corto', fecha: '2026-12-11', vcp: 1016.384, ccp: 1, patrimonio: 1 },
  { fondo: 'Galileo Ahorro - Clase C', horizonte: 'corto', fecha: '2021-06-09', vcp: 52.114, ccp: 0, patrimonio: 0 },
  { fondo: 'Cerrado - Clase B', horizonte: 'medio', fecha: '2026-12-11', vcp: 0, ccp: 0, patrimonio: 0 },
  { fondo: '', fecha: '2026-12-11', vcp: 10 },
  'garbage',
];

describe('ArgentinaDatosClient', () => {
  it('returns the price of one cuotaparte (vcp is per 1,000)', async () => {
    const { fetchImpl, urls } = routedFetch({ mercadoDinero: MONEY_MARKET });
    const client = new ArgentinaDatosClient({ fetchImpl });

    const quotes = await client.fetchLatest('mercadoDinero');

    expect(urls[0]).toBe('https://api.argentinadatos.com/v1/finanzas/fci/mercadoDinero/ultimo');
    expect(quotes.map((quote) => quote.fund)).toEqual([
      'Mercado Fondo - Clase A',
      'Fima Premium Dólares - Clase A',
      'Galileo Ahorro - Clase C',
    ]);
    expect(quotes[0]).toEqual({
      fund: 'Mercado Fondo - Clase A',
      category: 'mercadoDinero',
      date: '2026-12-11',
      price: '26.804019',
      currency: 'ARS',
      horizon: 'corto',
    });
    expect(quotes[1]?.currency).toBe('USD');
    expect(quotes[1]?.price).toBe('1.016384');
  });

  it('maps HTTP failures to typed errors', async () => {
    const client = new ArgentinaDatosClient({ fetchImpl: async () => jsonResponse({}, 429) });
    await expect(client.fetchLatest('rentaFija')).rejects.toMatchObject({ code: 'RATE_LIMITED' });

    const broken = new ArgentinaDatosClient({ fetchImpl: async () => jsonResponse({ not: 'array' }) });
    await expect(broken.fetchLatest('rentaFija')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });

    const offline = new ArgentinaDatosClient({
      fetchImpl: async () => {
        throw new TypeError('offline');
      },
    });
    await expect(offline.fetchLatest('rentaFija')).rejects.toBeInstanceOf(ArgentinaDatosError);
  });
});

describe('fetchFciCatalog', () => {
  it('merges categories, keeps the latest date per fund, and drops long-dead classes', async () => {
    const { fetchImpl } = routedFetch({
      mercadoDinero: MONEY_MARKET,
      rentaFija: [
        { fondo: 'Mercado  Fondo - Clase A', fecha: '2026-12-10', vcp: 26000 },
        { fondo: 'Balanz Capital Ahorro - Clase A', fecha: '2026-12-11', vcp: 261986.163 },
      ],
    });

    const catalog = await fetchFciCatalog(new ArgentinaDatosClient({ fetchImpl }));

    expect(catalog.map((quote) => quote.fund)).toEqual([
      'Balanz Capital Ahorro - Clase A',
      'Fima Premium Dólares - Clase A',
      'Mercado Fondo - Clase A',
    ]);
    expect(catalog.find((quote) => quote.fund.startsWith('Mercado'))?.price).toBe('26.804019');
  });

  it('keeps every class when maxAgeDays is infinite', async () => {
    const { fetchImpl } = routedFetch({ mercadoDinero: MONEY_MARKET });
    const catalog = await fetchFciCatalog(new ArgentinaDatosClient({ fetchImpl }), {
      maxAgeDays: Number.POSITIVE_INFINITY,
    });
    expect(catalog).toHaveLength(3);
  });

  it('throws only when every category fails', async () => {
    const client = new ArgentinaDatosClient({ fetchImpl: async () => jsonResponse({}, 500) });
    await expect(fetchFciCatalog(client)).rejects.toMatchObject({ code: 'HTTP_ERROR' });
  });
});

describe('fciQuotesFor', () => {
  const catalog = [
    { fund: 'Mercado Fondo - Clase A', category: 'mercadoDinero' as const, date: '2026-12-11', price: '26.804019', currency: 'ARS' as const },
  ];

  it('builds argentinadatos quotes dated with the fund publication date', () => {
    const result = fciQuotesFor(
      [
        { id: 'a', currency: 'ARS', fciFund: 'mercado fondo - clase a' },
        { id: 'b', currency: 'ARS', fciFund: 'No existe' },
        { id: 'c', currency: 'ARS' },
      ],
      catalog,
      { asOf: '2026-12-14', timestamp: '2026-12-14T12:00:00.000Z' },
    );

    expect(result.quotes).toEqual([
      {
        instrumentId: 'a',
        date: '2026-12-11',
        price: '26.804019',
        currency: 'ARS',
        source: 'argentinadatos',
        timestamp: '2026-12-14T12:00:00.000Z',
      },
    ]);
    expect(result.missing).toEqual(['b']);
  });

  it('never uses a value published after the valuation date', () => {
    const result = fciQuotesFor([{ id: 'a', currency: 'ARS', fciFund: 'Mercado Fondo - Clase A' }], catalog, {
      asOf: '2026-12-10',
      timestamp: '2026-12-10T12:00:00.000Z',
    });
    expect(result.quotes).toEqual([]);
    expect(result.missing).toEqual(['a']);
  });
});

describe('helpers', () => {
  it('guesses USD from common dollar spellings', () => {
    expect(guessFundCurrency('Fima Premium Dólares - Clase A')).toBe('USD');
    expect(guessFundCurrency('Balanz Ahorro en Dolares')).toBe('USD');
    expect(guessFundCurrency('SBS Renta USD - Clase A')).toBe('USD');
    expect(guessFundCurrency('Mercado Fondo - Clase A')).toBe('ARS');
  });

  it('normalizes accents, case and spacing in fund keys', () => {
    expect(fundKey('  Fima Premium  DÓLARES ')).toBe('fima premium dolares');
  });
});
