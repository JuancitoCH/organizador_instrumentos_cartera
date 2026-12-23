import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import type { PriceQuote, Snapshot } from '../src/domain/types';
import { createEmptyCartera, type CarteraDocument } from '../src/infrastructure/persistence/cartera-file';
import { buildDashboard } from '../src/application/queries/dashboard';
import { applyMarketRefresh } from '../src/application/use-cases/market-refresh';
import {
  applyOperation,
  deleteOperation,
  updateOperation,
  type OperationInput,
} from '../src/application/use-cases/operations';
import { applyValuation } from '../src/application/use-cases/valuation';

const CREATED_AT = '2026-09-01T12:00:00.000Z';
const D1 = '2026-10-01';
const D2 = '2026-10-02';
const D3 = '2026-10-03';
const BEFORE = '2026-09-30';

function at(date: string) {
  return { today: date, now: `${date}T12:00:00.000Z` };
}

function op(
  ticker: 'MSFT' | 'AAPL',
  date: string,
  quantity: string,
  price: string,
  overrides: Partial<OperationInput> = {},
): OperationInput {
  return {
    kind: 'buy',
    platform: { kind: 'new', name: 'Bull' },
    instrument: {
      kind: 'new',
      ticker,
      name: ticker,
      type: 'cedear',
      currency: 'USD',
      quoteBasis: 'per_unit',
    },
    date,
    quantity,
    price,
    ...overrides,
  };
}

/** Applies an operation, reusing the platform and instrument when they exist. */
function apply(document: CarteraDocument, input: OperationInput, today = input.date) {
  return applyOperation(document, reuse(document, input), at(today)).document;
}

function reuse(document: CarteraDocument, input: OperationInput): OperationInput {
  const platform = document.platforms[0];
  const ticker = input.instrument.kind === 'new' ? input.instrument.ticker : '';
  const instrument = document.instruments.find((item) => item.ticker === ticker);
  return {
    ...input,
    ...(platform === undefined ? {} : { platform: { kind: 'existing', id: platform.id } }),
    ...(instrument === undefined
      ? {}
      : { instrument: { kind: 'existing', id: instrument.id } }),
  };
}

function refresh(
  document: CarteraDocument,
  date: string,
  prices: Record<string, string>,
): CarteraDocument {
  const quotes: PriceQuote[] = Object.entries(prices).map(([ticker, price]) => {
    const instrument = document.instruments.find((item) => item.ticker === ticker)!;
    return {
      instrumentId: instrument.id,
      date,
      price,
      currency: instrument.currency,
      source: 'data912',
      timestamp: `${date}T12:00:00.000Z`,
    };
  });
  return applyMarketRefresh(document, quotes, { date, now: `${date}T12:00:00.000Z` }).document;
}

function start(): CarteraDocument {
  return refresh(apply(createEmptyCartera(CREATED_AT), op('MSFT', D1, '10', '100')), D1, {
    MSFT: '100',
  });
}

function threeDays(): CarteraDocument {
  return refresh(refresh(start(), D2, { MSFT: '110' }), D3, { MSFT: '120' });
}

function twr(snapshot: Snapshot | undefined): string {
  return new Decimal(snapshot!.twr).toFixed(6);
}

function position(snapshot: Snapshot | undefined, ticker: string) {
  return snapshot!.positions.find((item) => item.instrumentId === `inst-${ticker.toLowerCase()}`);
}

describe('performance excludes purchases from returns', () => {
  it('reports zero when more units are bought at a constant price', () => {
    let document = start();
    document = apply(document, op('MSFT', D2, '10', '100'));
    document = refresh(document, D2, { MSFT: '100' });

    expect(document.snapshots[1]?.twr).toBe('0');
    expect(buildDashboard(document).twrPct?.toFixed(2)).toBe('0.00');
  });

  it('measures the gain of a partial sale', () => {
    let document = refresh(start(), D2, { MSFT: '120' });
    document = apply(document, op('MSFT', D2, '5', '120', { kind: 'sell' }));

    expect(twr(document.snapshots[1])).toBe('0.200000');
  });

  it('measures a full sale and a later reopening', () => {
    let document = refresh(start(), D2, { MSFT: '100' });
    document = apply(document, op('MSFT', D2, '10', '130', { kind: 'sell' }));
    document = apply(document, op('MSFT', D3, '10', '50'));
    document = refresh(document, D3, { MSFT: '55' });

    expect(twr(document.snapshots[1])).toBe('0.300000');
    expect(twr(document.snapshots[2])).toBe('0.430000');
  });

  it('counts buy fees in the invested amount and deducts sell fees', () => {
    let bought = refresh(start(), D2, { MSFT: '100' });
    bought = apply(bought, op('MSFT', D2, '10', '100', { fees: '20' }));
    expect(twr(bought.snapshots[1])).toBe(
      new Decimal('2000').dividedBy('2020').minus(1).toFixed(6),
    );

    let sold = refresh(start(), D2, { MSFT: '100' });
    sold = apply(sold, op('MSFT', D2, '5', '100', { kind: 'sell', fees: '10' }));
    expect(twr(sold.snapshots[1])).toBe('-0.010000');
  });

  it('ignores cash changes', () => {
    const first = start();
    const id = first.instruments[0]!.id;
    const document = applyValuation(
      first,
      { date: D2, prices: { [id]: '100' }, fxRates: {}, cashUsd: '5000' },
      at(D2),
    ).document;

    expect(document.snapshots[1]?.twr).toBe('0');
  });

  it('converts ARS lots and values with the recorded rate', () => {
    const arsBuy = (date: string): OperationInput =>
      op('AAPL', date, '10', '2000', {
        instrument: {
          kind: 'new',
          ticker: 'AAPL',
          name: 'Apple CEDEAR',
          type: 'cedear',
          currency: 'ARS',
          quoteBasis: 'per_unit',
        },
        fxRate: '1000',
      });
    let document = refresh(apply(createEmptyCartera(CREATED_AT), arsBuy(D1)), D1, {
      AAPL: '2000',
    });
    document = refresh(apply(document, arsBuy(D2)), D2, { AAPL: '2000' });

    expect(document.snapshots[1]?.twr).toBe('0');
  });
});

describe('snapshots are rebuilt after ledger changes', () => {
  it('keeps every snapshot when a backdated operation is added', () => {
    const document = apply(threeDays(), op('MSFT', BEFORE, '5', '100'), D3);

    expect(document.snapshots.map((entry) => entry.date)).toEqual([D1, D2, D3]);
    expect(document.snapshots.map((entry) => entry.totalValueUsd)).toEqual([
      '1500',
      '1650',
      '1800',
    ]);
    expect(twr(document.snapshots[2])).toBe('0.200000');
  });

  it('prices a backdated new instrument from its lot and flags it stale', () => {
    const source = threeDays();
    const document = apply(source, op('AAPL', D2, '2', '50'), D3);

    expect(document.snapshots[0]?.positions).toHaveLength(1);
    expect(position(document.snapshots[2], 'AAPL')).toMatchObject({
      priceNative: '50',
      priceStale: true,
      priceSource: 'manual',
      valueUsd: '100',
    });
    expect(position(document.snapshots[2], 'MSFT')).toMatchObject({
      priceNative: '120',
      priceStale: false,
      priceSource: 'data912',
    });
  });

  it('keeps the recorded price when an operation is edited', () => {
    const source = threeDays();
    const lot = source.lots[0]!;
    const document = updateOperation(
      source,
      lot.id,
      reuse(source, op('MSFT', D1, '20', '90')),
      at(D3),
    ).document;

    expect(document.snapshots.map((entry) => position(entry, 'MSFT')?.priceNative)).toEqual([
      '100',
      '110',
      '120',
    ]);
    expect(document.snapshots.map((entry) => entry.totalValueUsd)).toEqual([
      '2000',
      '2200',
      '2400',
    ]);
    expect(position(document.snapshots[0], 'MSFT')?.costUsd).toBe('1800');
  });

  it('keeps the dates and drops the instrument when its last lot is deleted', () => {
    const source = apply(threeDays(), op('AAPL', D2, '2', '50'), D3);
    const lot = source.lots.find((item) => item.positionId.includes('aapl'))!;
    const document = deleteOperation(source, lot.id, at(D3)).document;

    expect(document.snapshots.map((entry) => entry.date)).toEqual([D1, D2, D3]);
    expect(document.snapshots.every((entry) => entry.positions.length === 1)).toBe(true);
    expect(twr(document.snapshots[2])).toBe('0.200000');

    const empty = deleteOperation(document, document.lots[0]!.id, at(D3)).document;
    expect(empty.snapshots.map((entry) => entry.totalValueUsd)).toEqual(['0', '0', '0']);
    expect(empty.snapshots.map((entry) => entry.twr)).toEqual(['0', '0', '0']);
  });

  it('preserves stale flags, sources, and the recorded cash', () => {
    let source = apply(start(), op('AAPL', D1, '1', '10'));
    source = { ...source, cashUsd: '123.45' };
    source = refresh(source, D2, { AAPL: '10' });
    const document = apply(source, op('AAPL', BEFORE, '1', '10'), D2);

    expect(position(document.snapshots[1], 'MSFT')).toMatchObject({
      priceNative: '100',
      priceStale: true,
      priceSource: 'data912',
    });
    expect(position(document.snapshots[1], 'AAPL')).toMatchObject({
      priceStale: false,
      priceSource: 'data912',
    });
    expect(document.snapshots[1]?.totalValueUsd).toBe('1143.45');
  });

  it('rebuilds 2000 snapshots quickly', () => {
    const source = start();
    const template = source.snapshots[0]!;
    const day = 86_400_000;
    source.snapshots = Array.from({ length: 2000 }, (_, index) => ({
      ...template,
      date: new Date(Date.UTC(2021, 0, 1) + index * day).toISOString().slice(0, 10),
    }));
    source.valuationAsOf = source.snapshots[1999]!.date;

    const began = performance.now();
    const document = apply(source, op('MSFT', '2020-12-31', '1', '100'), '2026-10-01');

    expect(performance.now() - began).toBeLessThan(5000);
    expect(document.snapshots).toHaveLength(2000);
    // Every synthetic date precedes the first buy: only the backdated unit counts.
    expect(document.snapshots[1999]?.totalValueUsd).toBe('100');
  });
});

describe('correcting a trade whose price valued recorded days', () => {
  const quoteFor = (document: CarteraDocument, date: string): PriceQuote => ({
    instrumentId: document.instruments.find((item) => item.ticker === 'MSFT')!.id,
    date,
    price: '100',
    currency: 'USD',
    source: 'data912',
    timestamp: `${date}T12:00:00.000Z`,
  });
  const aaplPrices = (document: CarteraDocument): string[] => {
    const id = document.instruments.find((item) => item.ticker === 'AAPL')!.id;
    return document.snapshots.map(
      (snapshot) =>
        snapshot.positions.find((position) => position.instrumentId === id)?.priceNative ?? '-',
    );
  };

  function withBackdatedTypo(): CarteraDocument {
    let document = createEmptyCartera(CREATED_AT);
    document = applyOperation(document, op('MSFT', D1, '1', '100'), at(D1)).document;
    document = applyMarketRefresh(document, [quoteFor(document, D1)], at2(D1)).document;
    document = applyMarketRefresh(document, [quoteFor(document, D2)], at2(D2)).document;
    return applyOperation(
      document,
      op('AAPL', BEFORE, '1', '1000', {
        platform: { kind: 'existing', id: document.platforms[0]!.id },
      }),
      at(D2),
    ).document;
  }
  const at2 = (date: string) => ({ date, now: `${date}T12:00:00.000Z` });

  it('replaces the mistyped price in the days it valued', () => {
    const document = withBackdatedTypo();
    expect(aaplPrices(document)).toEqual(['1000', '1000']);

    const instrument = document.instruments.find((item) => item.ticker === 'AAPL')!;
    const lot = document.lots.find((item) => item.price === '1000')!;
    const fixed = updateOperation(
      document,
      lot.id,
      op('AAPL', BEFORE, '1', '10', {
        platform: { kind: 'existing', id: document.platforms[0]!.id },
        instrument: { kind: 'existing', id: instrument.id },
      }),
      at(D2),
    ).document;

    expect(aaplPrices(fixed)).toEqual(['10', '10']);
  });

  it('keeps a market price even when it equals the old trade price', () => {
    const document = withBackdatedTypo();
    const instrument = document.instruments.find((item) => item.ticker === 'AAPL')!;
    const quoted = applyMarketRefresh(
      document,
      [quoteFor(document, D3), { ...quoteFor(document, D3), instrumentId: instrument.id, price: '1000' }],
      at2(D3),
    ).document;
    const lot = quoted.lots.find((item) => item.price === '1000')!;
    const fixed = updateOperation(
      quoted,
      lot.id,
      op('AAPL', BEFORE, '1', '10', {
        platform: { kind: 'existing', id: quoted.platforms[0]!.id },
        instrument: { kind: 'existing', id: instrument.id },
      }),
      at(D3),
    ).document;

    expect(aaplPrices(fixed)).toEqual(['10', '10', '1000']);
  });
});

describe('correcting operations keeps history and the current price right', () => {
  const day = (date: string) => ({ date, now: `${date}T12:00:00.000Z` });
  const instrumentOf = (document: CarteraDocument, ticker: string) =>
    document.instruments.find((item) => item.ticker === ticker)!;
  const quote = (
    document: CarteraDocument,
    ticker: string,
    date: string,
    price: string,
  ): PriceQuote => {
    const instrument = instrumentOf(document, ticker);
    return {
      instrumentId: instrument.id,
      date,
      price,
      currency: instrument.currency,
      source: 'data912',
      timestamp: `${date}T12:00:00.000Z`,
    };
  };
  const values = (document: CarteraDocument): string[] =>
    document.snapshots.map((snapshot) => snapshot.totalValueUsd);
  const twr = (document: CarteraDocument) => buildDashboard(document).twrPct?.toFixed(2);
  const ggal = (date: string, fxRate: string, platform = 'IOL', price = '15000'): OperationInput => ({
    kind: 'buy',
    platform: { kind: 'new', name: platform },
    instrument: {
      kind: 'new',
      ticker: 'GGAL',
      name: 'GGAL',
      type: 'stock_ar',
      currency: 'ARS',
      quoteBasis: 'per_unit',
    },
    date,
    quantity: '10',
    price,
    fxRate,
  });
  const existing = (
    document: CarteraDocument,
    input: OperationInput,
    ticker: string,
    platform = document.platforms[0]!.id,
  ): OperationInput => ({
    ...input,
    platform: { kind: 'existing', id: platform },
    instrument: { kind: 'existing', id: instrumentOf(document, ticker).id },
  });
  const lotAt = (document: CarteraDocument, price: string) =>
    document.lots.find((lot) => lot.price === price)!.id;

  function mistypedFx(): CarteraDocument {
    const document = applyOperation(createEmptyCartera(CREATED_AT), ggal(D1, '150'), at(D1)).document;
    return applyMarketRefresh(document, [quote(document, 'GGAL', D1, '15000')], day(D1)).document;
  }

  it('corrects a mistyped FX rate in the recorded days', () => {
    const document = mistypedFx();
    expect(values(document)).toEqual(['1000']);
    let fixed = updateOperation(
      document,
      lotAt(document, '15000'),
      existing(document, ggal(D1, '1500'), 'GGAL'),
      at(D1),
    ).document;
    expect(values(fixed)).toEqual(['100']);
    fixed = applyMarketRefresh(fixed, [quote(fixed, 'GGAL', D2, '15000')], day(D2)).document;
    expect(twr(fixed)).toBe('0.00');
  });

  it('corrects a mistyped FX rate by deleting and entering it again', () => {
    const document = mistypedFx();
    const empty = deleteOperation(document, lotAt(document, '15000'), at(D1)).document;
    const again = applyOperation(empty, existing(empty, ggal(D1, '1500'), 'GGAL'), at(D1)).document;
    expect(values(again)).toEqual(['100']);
  });

  /** MSFT is quoted by the market; AAPL only has its own trade price. */
  function mistypedPrice(): CarteraDocument {
    let document = createEmptyCartera(CREATED_AT);
    document = applyOperation(document, op('MSFT', D1, '1', '100'), at(D1)).document;
    document = applyOperation(
      document,
      op('AAPL', D1, '1', '1000', {
        platform: { kind: 'existing', id: document.platforms[0]!.id },
      }),
      at(D1),
    ).document;
    return applyMarketRefresh(document, [quote(document, 'MSFT', D1, '100')], day(D1)).document;
  }

  it('corrects a same-day price in history and in the current quote', () => {
    const document = mistypedPrice();
    let fixed = updateOperation(
      document,
      lotAt(document, '1000'),
      existing(document, op('AAPL', D1, '1', '10'), 'AAPL'),
      at(D2),
    ).document;
    expect(values(fixed)).toEqual(['110']);
    fixed = applyMarketRefresh(fixed, [quote(fixed, 'MSFT', D2, '100')], day(D2)).document;
    expect(values(fixed)).toEqual(['110', '110']);
    expect(twr(fixed)).toBe('0.00');
  });

  it('does not reuse the price of a deleted operation when it is entered again', () => {
    const document = mistypedPrice();
    const without = deleteOperation(document, lotAt(document, '1000'), at(D1)).document;
    const again = applyOperation(
      without,
      existing(without, op('AAPL', D1, '1', '10'), 'AAPL'),
      at(D1),
    ).document;
    expect(values(again)).toEqual(['110']);
    expect(buildDashboard(again).totalValueUsd.toString()).toBe('110');
  });

  it('leaves values alone when only the notes change', () => {
    let document = mistypedPrice();
    document = applyOperation(
      document,
      existing(document, op('AAPL', D1, '1', '1500'), 'AAPL'),
      at(D1),
    ).document;
    const before = values(document);
    const noted = updateOperation(
      document,
      lotAt(document, '1000'),
      existing(document, op('AAPL', D1, '1', '1000', { notes: 'nota' }), 'AAPL'),
      at(D1),
    ).document;
    expect(values(noted)).toEqual(before);
    expect(buildDashboard(noted).totalValueUsd.toString()).toBe(before[0]);
  });

  /** GGAL on IOL at 1500, two recorded days, then a backdated buy on Balanz at 1000. */
  function newPlatform(globalRate?: string): CarteraDocument {
    let document = applyOperation(createEmptyCartera(CREATED_AT), ggal(D1, '1500'), at(D1)).document;
    document = applyMarketRefresh(document, [quote(document, 'GGAL', D1, '15000')], day(D1)).document;
    document = applyMarketRefresh(document, [quote(document, 'GGAL', D2, '15000')], day(D2)).document;
    if (globalRate !== undefined) {
      document = {
        ...document,
        globalFx: { date: D2, arsPerUsd: globalRate, source: 'manual' },
      } as CarteraDocument;
    }
    return applyOperation(
      document,
      {
        ...ggal(BEFORE, '1000', 'Balanz'),
        instrument: { kind: 'existing', id: instrumentOf(document, 'GGAL').id },
      },
      at(D2),
    ).document;
  }

  it('uses the rate of another platform that day when the new one follows the global FX', () => {
    const document = newPlatform('1500');
    expect(values(document)).toEqual(['200', '200']);
    expect(twr(document)).toBe('0.00');
  });

  it('keeps the own rate of a new platform when there is no newer global FX', () => {
    let document = newPlatform();
    expect(values(document)).toEqual(['250', '250']);
    document = applyMarketRefresh(document, [quote(document, 'GGAL', D3, '15000')], day(D3)).document;
    expect(values(document)).toEqual(['250', '250', '250']);
    expect(twr(document)).toBe('0.00');
  });

  it('leaves days valued with the rate of a later operation alone', () => {
    let document = applyOperation(createEmptyCartera(CREATED_AT), ggal(D1, '1500'), at(D1)).document;
    const first = lotAt(document, '15000');
    document = applyOperation(
      document,
      {
        ...ggal(D2, '1500', 'IOL', '3000'),
        platform: { kind: 'existing', id: document.platforms[0]!.id },
        instrument: {
          kind: 'new',
          ticker: 'YPF',
          name: 'YPF',
          type: 'stock_ar',
          currency: 'ARS',
          quoteBasis: 'per_unit',
        },
      },
      at(D2),
    ).document;
    const quotes = (date: string) => [
      quote(document, 'GGAL', date, '15000'),
      quote(document, 'YPF', date, '3000'),
    ];
    document = applyMarketRefresh(document, quotes(D2), day(D2)).document;
    let fixed = updateOperation(
      document,
      first,
      existing(document, ggal(D1, '1000'), 'GGAL'),
      at(D2),
    ).document;
    expect(values(fixed)).toEqual(['120']);
    fixed = applyMarketRefresh(fixed, quotes(D3), day(D3)).document;
    expect(values(fixed)).toEqual(['120', '120']);
    expect(twr(fixed)).toBe('0.00');
  });

  it('forgets the mistyped rate when the date is corrected too', () => {
    let document = applyOperation(createEmptyCartera(CREATED_AT), ggal(D2, '150'), at(D2)).document;
    document = applyMarketRefresh(document, [quote(document, 'GGAL', D2, '15000')], day(D2)).document;
    const next = (fixed: CarteraDocument) =>
      applyMarketRefresh(fixed, [quote(fixed, 'GGAL', D3, '15000')], day(D3)).document;
    const input = existing(document, ggal(D1, '1500'), 'GGAL');

    const edited = next(updateOperation(document, lotAt(document, '15000'), input, at(D2)).document);
    expect(values(edited)).toEqual(['100', '100']);

    const deleted = deleteOperation(document, lotAt(document, '15000'), at(D2)).document;
    const again = next(applyOperation(deleted, input, at(D2)).document);
    expect(values(again)).toEqual(['100', '100']);
    expect(twr(again)).toBe('0.00');
  });

  it('keeps the rate of a platform that still holds pesos after a delete', () => {
    let document = applyOperation(createEmptyCartera(CREATED_AT), ggal(D1, '1000'), at(D1)).document;
    document = applyOperation(
      document,
      existing(document, ggal(D2, '1500', 'IOL', '14000'), 'GGAL'),
      at(D2),
    ).document;
    document = applyMarketRefresh(document, [quote(document, 'GGAL', D2, '15000')], day(D2)).document;
    let left = deleteOperation(document, lotAt(document, '14000'), at(D2)).document;
    left = applyMarketRefresh(left, [quote(left, 'GGAL', D3, '15000')], day(D3)).document;
    expect(values(left)).toEqual(['100', '100']);
    expect(twr(left)).toBe('0.00');
  });

  it('keeps recorded rates on a notes edit or a delete after another same-day rate', () => {
    let document = applyOperation(createEmptyCartera(CREATED_AT), ggal(D1, '1000'), at(D1)).document;
    document = applyMarketRefresh(document, [quote(document, 'GGAL', D1, '15000')], day(D1)).document;
    // Same platform and day: this rate is now the one in force.
    document = applyOperation(
      document,
      existing(document, ggal(D1, '1500', 'IOL', '14000'), 'GGAL'),
      at(D1),
    ).document;
    expect(values(document)).toEqual(['300']);
    const first = lotAt(document, '15000');
    const noted = updateOperation(
      document,
      first,
      { ...existing(document, ggal(D1, '1000'), 'GGAL'), notes: 'nota' },
      at(D1),
    ).document;
    expect(values(noted)).toEqual(['300']);
    expect(values(deleteOperation(document, first, at(D1)).document)).toEqual(['150']);
  });

  it('leaves days valued with the same price of an earlier operation alone', () => {
    let document = mistypedPrice();
    document = applyOperation(
      document,
      existing(document, op('AAPL', D2, '1', '1000'), 'AAPL'),
      at(D2),
    ).document;
    const second = document.lots.at(-1)!.id;
    document = applyMarketRefresh(document, [quote(document, 'MSFT', D2, '100')], day(D2)).document;
    let fixed = updateOperation(
      document,
      second,
      existing(document, op('AAPL', D2, '1', '900'), 'AAPL'),
      at(D2),
    ).document;
    fixed = applyMarketRefresh(fixed, [quote(fixed, 'MSFT', D3, '100')], day(D3)).document;
    expect(values(fixed)).toEqual(['1100', '2100', '2100']);
  });

  it('stops correcting a price once a valuation confirmed it', () => {
    let document = mistypedPrice();
    document = applyValuation(
      document,
      {
        date: D2,
        cashUsd: '0',
        prices: Object.fromEntries(
          document.instruments.map((item) => [item.id, item.ticker === 'AAPL' ? '1000' : '100']),
        ),
        fxRates: {},
      },
      at(D2),
    ).document;
    document = applyMarketRefresh(document, [quote(document, 'MSFT', D3, '100')], day(D3)).document;
    const fixed = updateOperation(
      document,
      lotAt(document, '1000'),
      existing(document, op('AAPL', D1, '1', '800'), 'AAPL'),
      at(D3),
    ).document;
    expect(values(fixed)).toEqual(['900', '1100', '1100']);
    expect(buildDashboard(fixed).totalValueUsd.toString()).toBe('1100');
  });
});
