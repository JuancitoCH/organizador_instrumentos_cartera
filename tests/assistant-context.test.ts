import { describe, expect, it } from 'vitest';
import { parseOperationPhrase, speechPhrases, type PhraseContext } from '../src/application/assistant';

const base: PhraseContext = { today: '2026-12-17', platforms: [], instruments: [] };
const parse = (text: string, extra: Partial<PhraseContext> = {}) =>
  parseOperationPhrase(text, { ...base, ...extra });
const symbol = (r: ReturnType<typeof parse>) =>
  r.instrument?.kind === 'directory' ? r.instrument.entry.symbol : undefined;

const iol = { id: 'p1', name: 'InvertirOnline' };
const balanz = { id: 'p2', name: 'Balanz' };

describe('spoken tickers', () => {
  it('reads "al 30" as AL30 without reusing the 30', () => {
    const r = parse('compré 100 al 30 a 87000 en IOL');
    expect(symbol(r)).toBe('AL30');
    expect(r.quantity).toBe('100');
    expect(r.price).toBe('87000');
  });

  it('reads letter-by-letter and word forms', () => {
    expect(symbol(parse('compré 50 gd 35'))).toBe('GD35');
    expect(symbol(parse('vendí 20 g g a l'))).toBe('GGAL');
    expect(symbol(parse('compré 10 al treinta'))).toBe('AL30');
    expect(symbol(parse('compré 10 a l 30'))).toBe('AL30');
    expect(symbol(parse('compré 10 ge de treinta y cinco'))).toBe('GD35');
  });

  it('does not turn a ticker plus "de" or "a" into another ticker', () => {
    expect(symbol(parse('compré 10 ggal de ayer'))).toBe('GGAL');
    expect(symbol(parse('vendí 10 ko de los que tengo'))).toBe('KO');
    expect(symbol(parse('compré 10 aapl de balanz'))).toBe('AAPL');
    expect(symbol(parse('compré 10 meli de a 20'))).toBe('MELI');
    expect(symbol(parse('compré 10 a al 30'))).not.toBe('AAL');
  });

  it('keeps an explicit ticker over a spoken "al NN"', () => {
    expect(symbol(parse('compré 10 ggal al 30'))).toBe('GGAL');
    expect(symbol(parse('vendí 10 ko y al 30'))).toBe('KO');
    expect(symbol(parse('compré 10 ypf al 30'))).toMatch(/^YPF/);
  });

  it('prefers a portfolio ticker', () => {
    const r = parse('compré 10 al 30', { instruments: [{ id: 'i1', ticker: 'AL30', name: 'Bonar 2030' }] });
    expect(r.instrument).toEqual({ kind: 'existing', id: 'i1', ticker: 'AL30' });
  });

  it('does not invent tickers from prices or dates', () => {
    const r = parse('compré 10 acciones a 30 pesos');
    expect(r.price).toBe('30');
    expect(r.quantity).toBe('10');
    expect(r.instrument).toBeNull();
    expect(parse('compré 10 AL30 el 30 de marzo').date).toBe('2026-03-30');
    expect(parse('compré 10 AL30 el 30 de marzo').quantity).toBe('10');
  });
});

describe('platform defaults', () => {
  const instruments = [
    { id: 'i1', ticker: 'GGAL', name: 'Grupo Galicia', holdings: [{ platformId: 'p2', quantity: '40' }] },
  ];

  it('marks a spoken platform as said', () => {
    const r = parse('compré 5 ggal en IOL', { platforms: [iol, balanz] });
    expect(r.platformSource).toBe('said');
  });

  it('sells from the only platform holding the instrument', () => {
    const r = parse('vendí 10 ggal', { platforms: [iol, balanz], instruments });
    expect(r.platform).toEqual({ kind: 'existing', id: 'p2' });
    expect(r.platformSource).toBe('holding');
    expect(r.missing).not.toContain('platform');
  });

  it('uses the only platform, then the recent one for buys', () => {
    const only = parse('compré 5 AL30', { platforms: [iol] });
    expect([only.platform, only.platformSource]).toEqual([{ kind: 'existing', id: 'p1' }, 'only']);
    const recent = parse('compré 5 AL30', { platforms: [iol, balanz], recentPlatformId: 'p2' });
    expect([recent.platform, recent.platformSource]).toEqual([{ kind: 'existing', id: 'p2' }, 'recent']);
    const sell = parse('vendí 5 AL30', { platforms: [iol, balanz], recentPlatformId: 'p2' });
    expect(sell.platform).toBeNull();
    expect(sell.missing).toContain('platform');
  });

  it('stays null when held in several platforms', () => {
    const two = [
      { id: 'i1', ticker: 'GGAL', name: 'Grupo Galicia', holdings: [
        { platformId: 'p1', quantity: '5' }, { platformId: 'p2', quantity: '6' },
      ] },
    ];
    const r = parse('vendí 1 ggal', { platforms: [iol, balanz], instruments: two });
    expect(r.platform).toBeNull();
    expect(r.platformSource).toBeNull();
  });
});

describe('sell everything', () => {
  const instruments = [
    { id: 'i1', ticker: 'GGAL', name: 'Grupo Galicia', holdings: [{ platformId: 'p2', quantity: '40.5' }] },
  ];
  const platforms = [iol, balanz];

  it('fills the quantity from the holding on an inferred platform', () => {
    for (const phrase of ['vendí todo ggal', 'vendí todas mis ggal', 'vendí toda la posición de ggal', 'vendí el total de ggal']) {
      const r = parse(phrase, { platforms, instruments });
      expect(r.quantityAll).toBe(true);
      expect(r.quantity).toBe('40.5');
      expect(r.missing).not.toContain('quantity');
    }
  });

  it('fills it from a said platform too', () => {
    const r = parse('vendí todo ggal en balanz', { platforms, instruments });
    expect([r.quantityAll, r.quantity]).toEqual([true, '40.5']);
  });

  it('reports the quantity missing when the holding there is unknown', () => {
    const r = parse('vendí todo ggal en IOL', { platforms, instruments });
    expect(r.quantityAll).toBe(true);
    expect(r.quantity).toBeNull();
    expect(r.missing).toContain('quantity');
    const dir = parse('vendí todo AL30');
    expect([dir.quantityAll, dir.quantity]).toEqual([true, null]);
  });

  it('is not confused with a total amount', () => {
    const r = parse('vendí $100.000 de AL30');
    expect(r.quantityAll).toBe(false);
    expect(r.total).toBe('100000');
    expect(parse('vendí 10 AL30 por 50000').quantityAll).toBe(false);
  });
});

describe('portfolio names', () => {
  it('accepts the base ticker as a nickname', () => {
    const r = parse('vendí 2 amzn', { instruments: [{ id: 'i1', ticker: 'AMZND', name: 'Amazon CEDEAR' }] });
    expect(r.instrument).toEqual({ kind: 'existing', id: 'i1', ticker: 'AMZND' });
  });

  it('prefers the series held more and lists the other as alternative', () => {
    const instruments = [
      { id: 'a', ticker: 'AMZN', name: 'Amazon', holdings: [{ platformId: 'p1', quantity: '5' }] },
      { id: 'b', ticker: 'AMZND', name: 'Amazon', holdings: [{ platformId: 'p1', quantity: '20' }] },
    ];
    const r = parse('vendí 3 amazon', { platforms: [iol, balanz], instruments });
    expect(r.instrument).toEqual({ kind: 'existing', id: 'b', ticker: 'AMZND' });
    expect(r.alternatives.map((e) => e.symbol)).toContain('AMZN');
    expect(r.platform).toEqual({ kind: 'existing', id: 'p1' });
    const said = parse('vendí 3 amazon en dólares mep', { instruments });
    expect(said.instrument).toEqual({ kind: 'existing', id: 'b', ticker: 'AMZND' });
  });
});

describe('speechPhrases', () => {
  it('returns only domain keywords for an empty context', () => {
    const list = speechPhrases(base);
    expect(list.map((p) => p.phrase)).toContain('compré');
    expect(list.every((p) => p.boost === 1.5)).toBe(true);
  });

  it('puts portfolio items first, deduplicated and bounded', () => {
    const list = speechPhrases({
      ...base,
      platforms: [iol],
      instruments: [
        { id: 'i1', ticker: 'AL30', name: 'Bonar 2030' },
        { id: 'i2', ticker: 'GGAL', name: 'Grupo Galicia' },
        { id: 'i3', ticker: 'GGAL', name: 'Grupo Galicia' },
      ],
    });
    const phrases = list.map((p) => p.phrase);
    expect(phrases.slice(0, 3)).toEqual(['AL30', 'al 30', 'GGAL']);
    expect(phrases).toContain('iol');
    expect(new Set(phrases.map((p) => p.toLowerCase())).size).toBe(phrases.length);
    expect(list.every((p) => p.boost > 0 && p.boost <= 3.5)).toBe(true);
  });

  it('respects the cap', () => {
    const instruments = Array.from({ length: 300 }, (_, i) => ({ id: `i${i}`, ticker: `TK${i}`, name: `Empresa ${i}` }));
    const list = speechPhrases({ ...base, instruments });
    expect(list.length).toBeLessThanOrEqual(150);
    expect(list.at(-1)!.phrase).toBe('anteayer');
  });
});
