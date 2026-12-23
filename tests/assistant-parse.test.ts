import { describe, expect, it } from 'vitest';
import { parseOperationPhrase, type PhraseContext } from '../src/application/assistant';

const base: PhraseContext = { today: '2026-12-17', platforms: [], instruments: [] };
const withCtx = (extra: Partial<PhraseContext>): PhraseContext => ({ ...base, ...extra });
const parse = (text: string, extra: Partial<PhraseContext> = {}) =>
  parseOperationPhrase(text, withCtx(extra));

function symbol(result: ReturnType<typeof parse>): string | undefined {
  return result.instrument?.kind === 'directory' ? result.instrument.entry.symbol : undefined;
}

describe('parseOperationPhrase', () => {
  it('reads the full MEP sentence', () => {
    const r = parse('compré 10 Amazon en dólares MEP a 1,85 ayer en Balanz', {
      platforms: [{ id: 'p1', name: 'Balanz' }],
    });
    expect(r.side).toBe('buy');
    expect(r.quantity).toBe('10');
    expect(symbol(r)).toBe('AMZND');
    expect(r.series).toBe('MEP');
    expect(r.price).toBe('1.85');
    expect(r.priceCurrency).toBe('USD');
    expect(r.date).toBe('2026-12-16');
    expect(r.platform).toEqual({ kind: 'existing', id: 'p1' });
    expect(r.missing).toEqual([]);
  });

  it('reads a bond sale with Argentine number formats and a dated day', () => {
    const r = parse('vendí 1.000 AL30 a $ 70.500 el 3 de marzo');
    expect(r.side).toBe('sell');
    expect(r.quantity).toBe('1000');
    expect(r.instrument?.kind === 'directory' && r.instrument.entry.settlement).toBe('ARS');
    expect(symbol(r)).toBe('AL30');
    expect(r.price).toBe('70500');
    expect(r.priceCurrency).toBe('ARS');
    expect(r.date).toBe('2026-03-03');
  });

  it('proposes a new platform and a pesos series when nothing is configured', () => {
    const r = parse('compra de cincuenta cedears de coca cola por IOL');
    expect(r.side).toBe('buy');
    expect(r.quantity).toBe('50');
    expect(symbol(r)).toBe('KO');
    expect(r.platform).toEqual({ kind: 'new', name: 'InvertirOnline' });
    expect(r.price).toBeNull();
    expect(r.missing).toEqual(['price']);
  });

  it('matches a configured platform through an alias', () => {
    const r = parse('compré 5 ggal por iol', { platforms: [{ id: 'p9', name: 'InvertirOnline' }] });
    expect(r.platform).toEqual({ kind: 'existing', id: 'p9' });
  });

  it('picks the New York listing for "en Nueva York"', () => {
    const r = parse('compré 5 acciones de Galicia en Nueva York');
    expect(r.instrument?.kind === 'directory' && r.instrument.entry.panel).toBe('usa_adrs');
    expect(symbol(r)).toBe('GGAL');
    expect(r.series).toBe('USD');
    expect(r.platform).toBeNull();
  });

  it('treats Galicia as the platform when another instrument is present', () => {
    const r = parse('compré 5 AMZN en Galicia');
    expect(r.platform).toEqual({ kind: 'new', name: 'Galicia' });
    expect(symbol(r)).toBe('AMZN');
  });

  it('works without accents', () => {
    const r = parse('compre 2 apple cable');
    expect(symbol(r)).toBe('AAPLC');
    expect(r.series).toBe('CCL');
    expect(r.quantity).toBe('2');
  });

  it('prefers an instrument already in the portfolio', () => {
    const r = parse('vendí 20 ggal', {
      instruments: [{ id: 'i1', ticker: 'GGAL', name: 'Grupo Galicia' }],
    });
    expect(r.instrument).toEqual({ kind: 'existing', id: 'i1', ticker: 'GGAL' });
    expect(r.side).toBe('sell');
    expect(r.quantity).toBe('20');
  });

  it('switches to the MEP series when the existing instrument is the pesos one', () => {
    const r = parse('compré 3 amazon en dólares mep', {
      instruments: [{ id: 'i2', ticker: 'AMZN', name: 'Amazon' }],
    });
    expect(symbol(r)).toBe('AMZND');
    const kept = parse('compré 3 amazon en dólares mep', {
      instruments: [{ id: 'i3', ticker: 'AMZND', name: 'Amazon' }],
    });
    expect(kept.instrument).toEqual({ kind: 'existing', id: 'i3', ticker: 'AMZND' });
  });

  it('composes numbers in words', () => {
    expect(parse('compré 3 mil quinientos AL30').quantity).toBe('3500');
    expect(parse('compré dos mil AL30').quantity).toBe('2000');
    expect(parse('compré mil quinientos AL30').quantity).toBe('1500');
    expect(parse('compré treinta y cinco acciones de ggal').quantity).toBe('35');
    expect(parse('compré cien AL30').quantity).toBe('100');
    expect(parse('compré una acción de ggal').quantity).toBe('1');
  });

  it('parses es-AR digit formats', () => {
    expect(parse('compré 0,5 AAPL').quantity).toBe('0.5');
    expect(parse('compré 2.500,5 AL30').quantity).toBe('2500.5');
    expect(parse('compré 1000 AL30').quantity).toBe('1000');
  });

  it('reads prices with currency markers', () => {
    const a = parse('compré 10 AL30 a 1,85 dólares');
    expect([a.price, a.priceCurrency]).toEqual(['1.85', 'USD']);
    // Same reading as the form: a leading zero is never a thousands group.
    const fraction = parse('compré 0.125 AAPL a 28.560');
    expect([fraction.quantity, fraction.price]).toEqual(['0.125', '28560']);
    const b = parse('compré 10 AL30 a $ 1.234,50');
    expect([b.price, b.priceCurrency]).toEqual(['1234.5', 'ARS']);
    const c = parse('compré 10 AL30 por US$ 62');
    expect([c.price, c.priceCurrency]).toEqual(['62', 'USD']);
    const d = parse('compré 10 AL30 por 500 pesos');
    expect([d.price, d.priceCurrency]).toEqual(['500', 'ARS']);
    const e = parse('compré 10 AL30 a USD 1,2');
    expect([e.price, e.priceCurrency]).toEqual(['1.2', 'USD']);
  });

  it('reads fees', () => {
    expect(parse('compré 10 AL30 a $ 70 comisión 500').fees).toBe('500');
    expect(parse('compré 10 AL30 a $ 70 con 500 de comisión').fees).toBe('500');
    expect(parse('compré 10 AL30').fees).toBeNull();
  });

  it('prefers MEP for cedears when the price is in dollars', () => {
    const r = parse('compré 10 apple a USD 2');
    expect(symbol(r)).toBe('AAPLD');
  });

  it('picks the pesos series by default and on request', () => {
    expect(symbol(parse('compré 10 apple'))).toBe('AAPL');
    expect(symbol(parse('compré 10 apple en pesos'))).toBe('AAPL');
    expect(symbol(parse('compré 10 apple dólar bolsa'))).toBe('AAPLD');
  });

  it('lets uppercase tickers win and keeps variants', () => {
    expect(symbol(parse('vendí 4 AMZND'))).toBe('AMZND');
    expect(symbol(parse('vendí 4 AAPLC'))).toBe('AAPLC');
  });

  it('searches multi-word names', () => {
    expect(symbol(parse('compré 2 mercado libre'))).toBe('MELI');
  });

  it('offers alternatives of the same search', () => {
    const r = parse('compré 2 apple');
    expect(r.alternatives.length).toBeGreaterThan(0);
    expect(r.alternatives.length).toBeLessThanOrEqual(5);
  });

  describe('dates', () => {
    // 2026-12-17 is a Thursday.
    it('handles relative words', () => {
      expect(parse('compré 1 AL30 hoy').date).toBe('2026-12-17');
      expect(parse('compré 1 AL30 ayer').date).toBe('2026-12-16');
      expect(parse('compré 1 AL30 anteayer').date).toBe('2026-12-15');
      expect(parse('compré 1 AL30 antes de ayer').date).toBe('2026-12-15');
      expect(parse('compré 1 AL30').date).toBe('2026-12-17');
    });

    it('uses the most recent weekday strictly before today', () => {
      expect(parse('compré 1 AL30 el lunes').date).toBe('2026-12-14');
      expect(parse('compré 1 AL30 el miércoles').date).toBe('2026-12-16');
      // Today is Thursday: "el jueves" means last week's, never today.
      expect(parse('compré 1 AL30 el jueves').date).toBe('2026-12-10');
      expect(parse('compré 1 AL30 el domingo').date).toBe('2026-12-13');
    });

    it('handles day and month names with and without year', () => {
      expect(parse('compré 1 AL30 el 3 de marzo').date).toBe('2026-03-03');
      expect(parse('compré 1 AL30 el 3 de marzo de 2025').date).toBe('2025-03-03');
      // No year and in the future: last year.
      expect(parse('compré 1 AL30 el 25 de diciembre').date).toBe('2025-12-25');
    });

    it('handles numeric formats', () => {
      expect(parse('compré 1 AL30 el 3/3').date).toBe('2026-03-03');
      expect(parse('compré 1 AL30 el 03/03/2026').date).toBe('2026-03-03');
      expect(parse('compré 1 AL30 el 3/3/26').date).toBe('2026-03-03');
    });

    it('flags an impossible date as missing', () => {
      const r = parse('compré 1 AL30 el 31 de febrero');
      expect(r.date).toBeNull();
      expect(r.missing).toContain('date');
    });
  });

  describe('robustness', () => {
    it('returns nulls for garbage', () => {
      const r = parse('hola qué tal');
      expect(r.side).toBeNull();
      expect(r.quantity).toBeNull();
      expect(r.instrument).toBeNull();
      expect(r.price).toBeNull();
      expect(r.platform).toBeNull();
      expect(r.missing).toEqual(expect.arrayContaining(['side', 'quantity', 'instrument']));
    });

    it('never throws on odd input', () => {
      for (const text of ['', '   ', '...', '$$$', '1/0/0', '999999999999999999999 AL30', 'ñandú']) {
        expect(() => parse(text)).not.toThrow();
      }
      expect(parse('').missing).toContain('side');
    });

    it('tolerates spacing, punctuation and trailing fillers', () => {
      const r = parse('  Compré   10  AL30, a  $ 70.500 .  y ');
      expect(r.side).toBe('buy');
      expect(r.quantity).toBe('10');
      expect(symbol(r)).toBe('AL30');
      expect(r.price).toBe('70500');
    });

    it('reads only the first operation of a sentence', () => {
      const r = parse('compré 10 AL30 y vendí 5 GGAL');
      expect(r.side).toBe('buy');
      expect(r.quantity).toBe('10');
      expect(symbol(r)).toBe('AL30');
    });

    it('does not treat series words as platforms', () => {
      const r = parse('compré 10 AL30 en dólares');
      expect(r.platform).toBeNull();
    });
  });
  describe('review fixes', () => {
    it('picks a USD series in every local panel when the price is in dollars', () => {
      expect(symbol(parse('compré 10 GGAL a 5 dólares'))).toBe('GGALD');
      expect(parse('compré 10 GGAL a 5 dólares').priceConflict).toBeNull();
      expect(symbol(parse('compré 10 GGAL a US$ 5'))).toBe('GGALD');
    });

    it('reports a price currency that conflicts with the instrument', () => {
      const r = parse('compré 10 AMZND a $1500');
      expect(symbol(r)).toBe('AMZND');
      expect(r.price).toBeNull();
      expect(r.priceCurrency).toBe('ARS');
      expect(r.priceConflict).toEqual({ stated: 'ARS', instrument: 'USD' });
      expect(r.missing).toContain('price');
      const peso = parse('compré 10 GGAL en pesos a USD 5');
      expect(peso.price).toBeNull();
      expect(peso.priceConflict).toEqual({ stated: 'USD', instrument: 'ARS' });
      const existing = parse('compré 10 XYZ a $100', {
        instruments: [{ id: 'x', ticker: 'XYZ', name: 'Xyz Corp', currency: 'USD' }],
      });
      expect(existing.instrument).toEqual({ kind: 'existing', id: 'x', ticker: 'XYZ' });
      expect(existing.priceConflict).toEqual({ stated: 'ARS', instrument: 'USD' });
    });

    it('does not match a portfolio instrument on a generic or partial word', () => {
      const ggal = [{ id: 'g', ticker: 'GGAL', name: 'Grupo Financiero Galicia' }];
      const r = parse('compré 10 Grupo Supervielle', { instruments: ggal });
      expect(symbol(r)).toBe('SUPV');
      const bbar = [{ id: 'b', ticker: 'BBAR', name: 'Banco BBVA Argentina' }];
      expect(symbol(parse('compré 10 banco macro', { instruments: bbar }))).toBe('BMA');
      // A whole distinctive word still matches.
      const galicia = parse('compré 10 galicia', { instruments: ggal });
      expect(galicia.instrument).toEqual({ kind: 'existing', id: 'g', ticker: 'GGAL' });
    });

    it('prefers the local listing unless a US word is present', () => {
      expect(symbol(parse('compré 10 YPF a 30000'))).toBe('YPFD');
      expect(symbol(parse('compré 10 pampa'))).toBe('PAMP');
      const us = parse('compré 10 YPF en Nueva York');
      expect(us.instrument?.kind === 'directory' && us.instrument.entry.panel).toBe('usa_adrs');
    });

    it('needs a word-prefix match for fuzzy names', () => {
      expect(parse('compré 10 mpresa').instrument).toBeNull();
      expect(symbol(parse('compré 10 mercado lib'))).toBe('MELI');
    });

    it('flags funds without resolving an instrument', () => {
      const r = parse('compré 100 cuotapartes de Balanz Money Market');
      expect(r.fciHint).toBe(true);
      expect(r.instrument).toBeNull();
      expect(r.quantity).toBe('100');
      expect(r.missing).toContain('instrument');
      expect(parse('compré 10 GGAL').fciHint).toBe(false);
    });

    it('reads totals instead of quantity or price', () => {
      const a = parse('compré GGAL por 100.000');
      expect(a.quantity).toBeNull();
      expect(a.price).toBeNull();
      expect(a.total).toBe('100000');
      const b = parse('compré $100.000 de AL30');
      expect(b.price).toBeNull();
      expect(b.quantity).toBeNull();
      expect(b.total).toBe('100000');
      expect(b.priceCurrency).toBe('ARS');
      expect(symbol(b)).toBe('AL30');
      const c = parse('compré 50.000 pesos de AL30');
      expect(c.total).toBe('50000');
      expect(c.quantity).toBeNull();
      // A unit price keeps working.
      const d = parse('compré 10 AL30 por 500 pesos');
      expect([d.price, d.total]).toEqual(['500', null]);
    });

    it('reads "hace N" dates and flags unparseable ones', () => {
      expect(parse('compré 1 AL30 hace 3 días').date).toBe('2026-12-14');
      expect(parse('compré 1 AL30 hace una semana').date).toBe('2026-12-10');
      expect(parse('compré 1 AL30 hace dos semanas').date).toBe('2026-12-03');
      expect(parse('compré 1 AL30 hace tres días').date).toBe('2026-12-14');
      for (const text of ['compré 1 AL30 hace un rato', 'compré 1 AL30 en marzo', 'compré 1 AL30 el 3/']) {
        const r = parse(text);
        expect(r.date).toBeNull();
        expect(r.missing).toContain('date');
      }
    });
  });
});
