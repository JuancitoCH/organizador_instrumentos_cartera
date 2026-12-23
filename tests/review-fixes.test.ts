/** Regressions found in review: operation edits, engine decimal strings, payout phrases, cash slice. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isPayoutPhrase,
  parseOperationPhrase,
  parsePayoutPhrase,
  type PhraseContext,
} from '../src/application/assistant';
import { buildDashboard } from '../src/application/queries/dashboard';
import { applyMarketRefresh } from '../src/application/use-cases/market-refresh';
import {
  applyOperation,
  updateOperation,
  type OperationInput,
} from '../src/application/use-cases/operations';
import { applyValuation } from '../src/application/use-cases/valuation';
import { createEmptyCartera, type CarteraDocument } from '../src/infrastructure/persistence/cartera-file';

const at = (today: string) => ({ today, now: `${today}T12:00:00.000Z` });
const empty = () => createEmptyCartera('2027-01-01T12:00:00.000Z');

function buy(
  document: CarteraDocument,
  ticker: string,
  overrides: Partial<OperationInput> & { platformName?: string } = {},
  today = '2027-01-02',
): CarteraDocument {
  const { platformName = 'P1', ...rest } = overrides;
  const platform = document.platforms.find((item) => item.name === platformName);
  const instrument = document.instruments.find((item) => item.ticker === ticker);
  return applyOperation(
    document,
    {
      kind: 'buy',
      platform: platform ? { kind: 'existing', id: platform.id } : { kind: 'new', name: platformName },
      instrument: instrument
        ? { kind: 'existing', id: instrument.id }
        : { kind: 'new', ticker, name: ticker, type: 'stock_ar', currency: 'ARS', quoteBasis: 'per_unit' },
      date: '2027-01-02',
      quantity: '10',
      price: '5000',
      fxRate: '1000',
      ...rest,
    },
    at(today),
  ).document;
}

/** The edit form's values for a lot, with `changes` on top. */
function edit(
  document: CarteraDocument,
  index: number,
  changes: Partial<OperationInput>,
  today: string,
): CarteraDocument {
  const lot = document.lots[index]!;
  const position = document.positions.find((item) => item.id === lot.positionId)!;
  return updateOperation(
    document,
    lot.id,
    {
      kind: lot.side,
      platform: { kind: 'existing', id: position.platformId },
      instrument: { kind: 'existing', id: position.instrumentId },
      date: lot.date,
      quantity: lot.quantity,
      price: lot.price,
      ...(lot.fxRate === undefined ? {} : { fxRate: lot.fxRate }),
      ...changes,
    },
    at(today),
  ).document;
}

describe('moving a peso lot to another platform', () => {
  it('leaves the target platform with a rate', () => {
    let document = buy(empty(), 'GGAL');
    document = buy(document, 'YPFD', { fxRate: '1010' });
    const moved = edit(document, 0, { platform: { kind: 'new', name: 'P2' } }, '2027-01-02');

    const dashboard = buildDashboard(moved);
    expect(dashboard.error).toBeNull();
    expect(dashboard.incomplete).toEqual([]);
  });
});

describe('correcting the FX of an old operation', () => {
  it('leaves the days valued with a global rate alone', () => {
    let document = buy(empty(), 'GGAL');
    const ids = { price: document.instruments[0]!.id };
    for (const [date, globalFx, source] of [
      ['2027-01-05', '1000', 'manual'],
      ['2027-01-10', '1000', 'manual'],
      ['2027-01-15', '1000', 'manual'],
      ['2027-01-20', '1500', 'mep'],
    ] as const) {
      document = applyValuation(
        document,
        { date, prices: { [ids.price]: '5000' }, fxRates: {}, globalFx, globalFxSource: source },
        at(date),
      ).document;
    }
    const before = document.snapshots.find((item) => item.date === '2027-01-15')!;
    const corrected = edit(document, 0, { fxRate: '900' }, '2027-01-20');

    const after = corrected.snapshots.find((item) => item.date === '2027-01-15')!;
    // The cost follows the lot; the rate that valued the day does not.
    expect(after.fxByPlatform).toEqual(before.fxByPlatform);
    expect(after.totalValueUsd).toBe(before.totalValueUsd);
  });
});

describe('repairing a mistyped FX in past snapshots', () => {
  /** A market refresh without MEP: the day is valued with the rates already stored. */
  const record = (document: CarteraDocument, date: string): CarteraDocument =>
    applyMarketRefresh(
      document,
      document.instruments.map((item) => ({
        instrumentId: item.id,
        date,
        price: '5000',
        currency: item.currency,
        source: 'data912' as const,
        timestamp: `${date}T12:00:00.000Z`,
      })),
      { date, mep: null },
    ).document;
  const rates = (document: CarteraDocument): string[] =>
    document.snapshots.map((item) => Object.values(item.fxByPlatform).join());

  it('reaches days whose platform rate another trade replaced', () => {
    let document = buy(empty(), 'GGAL', { fxRate: '100' });
    document = record(document, '2027-01-02');
    document = record(document, '2027-01-04');
    document = buy(document, 'YPFD', { fxRate: '1000' }, '2027-01-04');
    expect(rates(document)).toEqual(['100', '100']);

    const corrected = edit(document, 0, { fxRate: '1000' }, '2027-01-04');

    expect(rates(corrected)).toEqual(['1000', '1000']);
  });

  it.each([
    ['2027-01-02', '2027-01-04'],
    ['2027-01-04', '2027-01-02'],
  ])('reaches the 01-04 snapshot after moving the lot from %s to %s', (from, to) => {
    let document = buy(empty(), 'GGAL', { fxRate: '100', date: from }, from);
    document = record(document, '2027-01-04');
    document = edit(document, 0, { date: to }, '2027-01-04');

    const corrected = edit(document, 0, { fxRate: '1000' }, '2027-01-04');

    expect(rates(corrected)).toEqual(['1000']);
  });
});

describe('editing a sale into the day of a later entry', () => {
  it('is accepted when the holding covers it', () => {
    const usd: Partial<OperationInput> = { price: '10' };
    const instrument = {
      kind: 'new', ticker: 'KO', name: 'KO', type: 'stock_us', currency: 'USD', quoteBasis: 'per_unit',
    } as const;
    let document = buy(empty(), 'KO', { ...usd, instrument, date: '2027-01-01' }, '2027-01-12');
    document = buy(document, 'KO', { ...usd, kind: 'sell', date: '2027-01-10' }, '2027-01-12');
    document = buy(document, 'KO', { ...usd, quantity: '5', date: '2027-01-05' }, '2027-01-12');

    const edited = edit(document, 1, { date: '2027-01-05', quantity: '15' }, '2027-01-12');

    expect(buildDashboard(edited).error).toBeNull();
    expect(buildDashboard(edited).holdings).toEqual([]);
  });
});

describe('a rounding residue', () => {
  it('is written as a plain decimal and keeps the dashboard working', () => {
    const bond = {
      instrument: {
        kind: 'new', ticker: 'AL30', name: 'AL30', type: 'bond', currency: 'ARS', quoteBasis: 'per_100_vn',
      },
      quantity: '19', price: '49', fxRate: '1062',
    } as const;
    let document = buy(empty(), 'AL30', bond);
    document = buy(document, 'AL30', { kind: 'sell', quantity: '17', price: '49', fxRate: '1062' });

    const dashboard = buildDashboard(document);
    expect(dashboard.error).toBeNull();
    const valued = applyValuation(
      document,
      { date: '2027-01-03', prices: { [document.instruments[0]!.id]: '49' }, fxRates: {}, globalFx: '1062' },
      at('2027-01-03'),
    ).document;
    expect(JSON.stringify(valued.snapshots)).not.toMatch(/\de[+-]\d/);
  });
});

const context: PhraseContext = {
  today: '2026-12-17',
  platforms: [{ id: 'p1', name: 'InvertirOnline' }],
  instruments: ['KO', 'AL30'].map((ticker) => ({
    id: ticker, ticker, name: ticker, currency: 'ARS' as const,
    holdings: [{ platformId: 'p1', quantity: '1' }],
  })),
};

describe('payout phrases', () => {
  it.each([
    ['cobré 30 dólares de KO el 5 de diciembre', '30', '2026-12-05'],
    ['el 5 de diciembre cobré 30 de KO', '30', '2026-12-05'],
    ['cobré 30 de KO el 5 de diciembre de 2025', '30', '2025-12-05'],
  ])('reads the written date in "%s"', (text, amount, date) => {
    const result = parsePayoutPhrase(text, context);
    expect([result.amount, result.date, result.holding?.instrumentId]).toEqual([amount, date, 'KO']);
  });

  it.each([
    ['renta de 1500 de al 30', '1500'],
    ['cobré intereses de 2500 de al 30', '2500'],
    ['cobré 12 usd de al 30 el 9 de julio', '12'],
  ])('reads amount and spoken ticker in "%s"', (text, amount) => {
    const result = parsePayoutPhrase(text, context);
    expect([result.amount, result.holding?.instrumentId]).toEqual([amount, 'AL30']);
  });

  it.each(['cobré 25 de AL30 y los reinvertí', 'me pagaron 25 de AL30 y compré más'])(
    'lets the receipt win in "%s"',
    (text) => expect(isPayoutPhrase(text)).toBe(true),
  );

  it('keeps a sale that was paid as a sale', () => {
    expect(parseOperationPhrase('vendí 10 AAPL y me pagaron 200', context).side).toBe('sell');
  });

  it('still reads a ticker spoken after "de"', () => {
    expect(parsePayoutPhrase('cobré 30 de al 30', context).holding?.instrumentId).toBe('AL30');
  });

  it.each([
    'suscribí 100 cuotapartes de Fima Renta Fija a 25',
    'invertí 50000 pesos en Fima Renta Fija',
    'con la renta agregué 5 KO a 20000',
    '100 cuotapartes de Fima Renta Fija a 25',
  ])('does not take "%s" for a payout', (text) => {
    expect(isPayoutPhrase(text)).toBe(false);
  });

  it.each(['cobré 25 de AL30', 'renta de AL30 25 dólares', 'me depositaron 3 de KO', 'dividendos de KO 4'])(
    'still takes "%s" for one',
    (text) => expect(isPayoutPhrase(text)).toBe(true),
  );
});

describe('cash slice colour', () => {
  const css = readFileSync('src/presentation/styles.css', 'utf8');
  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const value = parseInt(hex.slice(at, at + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };

  it.each([':root', 'html[data-theme="dark"]'])('has 3:1 against the background in %s', (selector) => {
    const block = css.slice(css.indexOf(`${selector} {`)).split('}')[0]!;
    const token = (name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)![1]!;
    const [light, dark] = [luminance(token('series-cash')), luminance(token('bg'))].sort((a, b) => b - a);
    expect((light! + 0.05) / (dark! + 0.05)).toBeGreaterThanOrEqual(3);
  });
});
