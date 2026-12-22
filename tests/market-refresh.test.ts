import { describe, expect, it } from 'vitest';
import type { PriceQuote } from '../src/domain/types';
import { createEmptyCartera, type CarteraDocument } from '../src/infrastructure/persistence/cartera-file';
import {
  applyMarketRefresh,
  MarketRefreshError,
  openInstruments,
  type MarketRefreshErrorCode,
} from '../src/application/use-cases/market-refresh';

const CREATED_AT = '2026-10-20T12:00:00.000Z';
const AS_OF = '2026-10-27';
const REFRESH_DATE = '2026-10-28';
const NOW = '2026-10-28T12:00:00.000Z';

function makeDocument(): CarteraDocument {
  const document = createEmptyCartera(CREATED_AT);
  document.valuationAsOf = AS_OF;
  document.cashUsd = '100';
  document.platforms.push({ id: 'iol', name: 'IOL' });
  document.instruments.push(
    {
      id: 'inst-aapl',
      ticker: 'AAPL',
      name: 'Apple CEDEAR',
      type: 'cedear',
      currency: 'ARS',
      unitKind: 'unit',
      unitLabel: 'CEDEARs',
      quoteBasis: 'per_unit',
      dataSource: 'data912',
      data912Panel: 'arg_cedears',
    },
    {
      id: 'inst-msft',
      ticker: 'MSFT',
      name: 'Microsoft',
      type: 'stock_us',
      currency: 'USD',
      unitKind: 'unit',
      unitLabel: 'acciones',
      quoteBasis: 'per_unit',
      dataSource: 'data912',
      data912Panel: 'usa_stocks',
    },
  );
  document.positions.push(
    { id: 'pos-aapl', instrumentId: 'inst-aapl', platformId: 'iol' },
    { id: 'pos-msft', instrumentId: 'inst-msft', platformId: 'iol' },
  );
  document.lots.push(
    {
      id: 'lot-aapl',
      positionId: 'pos-aapl',
      side: 'buy',
      date: '2026-10-20',
      quantity: '10',
      price: '2000',
      currency: 'ARS',
      fxRate: '1000',
    },
    {
      id: 'lot-msft',
      positionId: 'pos-msft',
      side: 'buy',
      date: '2026-10-20',
      quantity: '5',
      price: '100',
      currency: 'USD',
    },
  );
  document.prices.push(
    {
      instrumentId: 'inst-aapl',
      date: AS_OF,
      price: '2000',
      currency: 'ARS',
      source: 'data912',
      timestamp: '2026-10-27T12:00:00.000Z',
    },
    {
      instrumentId: 'inst-msft',
      date: AS_OF,
      price: '100',
      currency: 'USD',
      source: 'data912',
      timestamp: '2026-10-27T12:00:00.000Z',
    },
  );
  document.fxRates.push({
    date: REFRESH_DATE,
    platformId: 'iol',
    arsPerUsd: '1050',
    source: 'manual',
  });
  return document;
}

function quote(
  instrumentId: string,
  price: string,
  overrides: Partial<PriceQuote> = {},
): PriceQuote {
  return {
    instrumentId,
    date: REFRESH_DATE,
    price,
    currency: instrumentId === 'inst-msft' ? 'USD' : 'ARS',
    source: 'data912',
    timestamp: NOW,
    ...overrides,
  };
}

function expectRefreshError(
  action: () => unknown,
  code: MarketRefreshErrorCode,
): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(MarketRefreshError);
    expect((error as MarketRefreshError).code).toBe(code);
    return;
  }
  throw new Error('Expected a MarketRefreshError.');
}

describe('openInstruments', () => {
  it('returns only instruments with a positive net quantity', () => {
    const document = makeDocument();
    document.lots.push({
      id: 'lot-msft-sell',
      positionId: 'pos-msft',
      side: 'sell',
      date: '2026-10-21',
      quantity: '5',
      price: '110',
      currency: 'USD',
    });

    expect(openInstruments(document).map((instrument) => instrument.id)).toEqual([
      'inst-aapl',
    ]);
  });
});

describe('applyMarketRefresh', () => {
  it('replaces quotes, advances the valuation, and records one snapshot', () => {
    const result = applyMarketRefresh(makeDocument(), [quote('inst-aapl', '2200')], {
      date: REFRESH_DATE,
      now: NOW,
    });

    expect(result.document.valuationAsOf).toBe(REFRESH_DATE);
    expect(result.document.updatedAt).toBe(NOW);
    expect(
      result.document.prices.find((entry) => entry.instrumentId === 'inst-aapl')
        ?.price,
    ).toBe('2200');
    expect(result.document.snapshots).toHaveLength(1);
    expect(result.document.snapshots[0]?.date).toBe(REFRESH_DATE);
    expect(result.snapshot.positions[0]?.priceNative).toBe('2200');
    expect(result.updatedInstrumentIds).toEqual(['inst-aapl']);
    expect(result.missingInstrumentIds).toEqual(['inst-msft']);
  });

  it('keeps the previous quote and flags it stale when a symbol is missing', () => {
    const result = applyMarketRefresh(makeDocument(), [quote('inst-aapl', '2200')], {
      date: REFRESH_DATE,
      now: NOW,
    });
    const msft = result.snapshot.positions.find(
      (position) => position.instrumentId === 'inst-msft',
    );

    expect(
      result.document.prices.find((entry) => entry.instrumentId === 'inst-msft')
        ?.price,
    ).toBe('100');
    expect(msft?.priceNative).toBe('100');
    expect(msft?.priceStale).toBe(true);
  });

  it('links legacy manual exchange-traded instruments on a successful refresh', () => {
    const document = makeDocument();
    const aapl = document.instruments.find((instrument) => instrument.id === 'inst-aapl');
    if (aapl !== undefined) {
      aapl.dataSource = 'manual';
      delete aapl.data912Panel;
    }

    const result = applyMarketRefresh(
      document,
      [quote('inst-aapl', '2200')],
      { date: REFRESH_DATE, now: NOW },
    );

    expect(
      result.document.instruments.find((instrument) => instrument.id === 'inst-aapl'),
    ).toMatchObject({ dataSource: 'data912', data912Panel: 'arg_cedears' });
    expect(result.updatedInstrumentIds).toEqual(['inst-aapl']);
  });

  it('ignores quotes for closed, manual, or unknown instruments', () => {
    const document = makeDocument();
    document.lots = document.lots.filter((lot) => lot.positionId !== 'pos-msft');
    document.instruments.push({
      id: 'inst-fci',
      ticker: 'FCI',
      name: 'Fondo',
      type: 'fci',
      currency: 'ARS',
      unitKind: 'cuotaparte',
      unitLabel: 'cuotapartes',
      quoteBasis: 'per_cuotaparte',
      dataSource: 'manual',
    });

    const result = applyMarketRefresh(
      document,
      [
        quote('inst-aapl', '2200'),
        quote('inst-msft', '110'),
        quote('inst-fci', '10'),
        quote('unknown', '1'),
      ],
      { date: REFRESH_DATE, now: NOW },
    );

    expect(result.updatedInstrumentIds).toEqual(['inst-aapl']);
    expect(
      result.document.prices.map((entry) => entry.instrumentId).sort(),
    ).toEqual(['inst-aapl', 'inst-msft']);
  });

  it('rejects an empty quote set and a date before the current valuation', () => {
    expectRefreshError(
      () => applyMarketRefresh(makeDocument(), [], { date: REFRESH_DATE, now: NOW }),
      'NO_QUOTES',
    );
    expectRefreshError(
      () => applyMarketRefresh(makeDocument(), [quote('inst-aapl', '1')], {
        date: '2026-10-26',
        now: NOW,
      }),
      'DATE_BEFORE_VALUATION',
    );
    expectRefreshError(
      () => applyMarketRefresh(makeDocument(), [quote('inst-aapl', '1')], {
        date: '2026-10-32',
        now: NOW,
      }),
      'INVALID_DATE',
    );
  });
});
