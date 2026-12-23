import { describe, expect, it } from 'vitest';
import { isPayoutPhrase, parsePayoutPhrase, type PhraseContext } from '../src/application/assistant';

const iol = { id: 'p1', name: 'InvertirOnline' };
const balanz = { id: 'p2', name: 'Balanz' };
const held = (...platforms: string[]) => platforms.map((platformId) => ({ platformId, quantity: '1' }));

const context: PhraseContext = {
  today: '2026-12-17',
  platforms: [iol, balanz],
  instruments: [
    { id: 'al30', ticker: 'AL30', name: 'Bonar 2030', currency: 'ARS', holdings: held('p1') },
    { id: 'aapl', ticker: 'AAPL', name: 'Apple', currency: 'USD', holdings: held('p1', 'p2') },
  ],
};
const parse = (text: string) => parsePayoutPhrase(text, context);

describe('isPayoutPhrase', () => {
  it('spots money received', () => {
    for (const text of ['cobré 25 de AL30', 'me pagaron 25 de AL30', 'amortización de AL30']) {
      expect(isPayoutPhrase(text), text).toBe(true);
    }
    expect(isPayoutPhrase('10 AAPL a 20')).toBe(false);
  });
});

describe('parsePayoutPhrase', () => {
  it('reads amount and holding', () => {
    const result = parse('cobré 25 de AL30');
    expect(result.holding).toEqual({ instrumentId: 'al30', platformId: 'p1' });
    expect(result.amount).toBe('25');
    expect(result.date).toBe('2026-12-17');
    expect(result.kind).toBeNull();
    expect(result.currency).toBeNull();
    expect(result.missing).toEqual([]);
  });

  it('reads currency, kind and platform', () => {
    const result = parse('me pagaron 12,5 dólares de dividendos de AAPL en IOL');
    expect(result.holding).toEqual({ instrumentId: 'aapl', platformId: 'p1' });
    expect([result.amount, result.currency, result.kind]).toEqual(['12.5', 'USD', 'dividend']);
  });

  it('reads an amortization with a date', () => {
    const result = parse('amortización de AL30 80 usd ayer');
    expect([result.amount, result.currency, result.kind, result.date]).toEqual([
      '80', 'USD', 'amortization', '2026-12-16',
    ]);
  });

  it('reads pesos, thousands and spoken tickers', () => {
    const result = parse('cobré $1.500 de renta de al 30 el 5/12');
    expect([result.amount, result.currency, result.kind, result.date]).toEqual([
      '1500', 'ARS', 'interest', '2026-12-05',
    ]);
    expect(result.holding?.instrumentId).toBe('al30');
  });

  it('asks for the platform when several hold it', () => {
    const result = parse('cobré 3 dólares de AAPL');
    expect(result.holding).toBeNull();
    expect(result.candidates.map((item) => item.platformId)).toEqual(['p1', 'p2']);
    expect(result.missing).toEqual(['platform']);
  });

  it('does not guess a platform that does not hold it', () => {
    const result = parse('cobré 3 de AL30 en Balanz');
    expect(result.holding).toBeNull();
    expect(result.unheldPlatform).toBe('Balanz');
    expect(result.missing).toEqual(['platform']);
  });

  it('never resolves an instrument outside the holdings', () => {
    const result = parse('cobré 3 dólares de MSFT');
    expect(result.holding).toBeNull();
    expect(result.candidates).toEqual([]);
    expect(result.unheldTicker).toBe('MSFT');
    expect(result.missing).toEqual(['instrument']);
  });

  it('says what is missing and flags two kinds', () => {
    expect(parse('cobré de AL30').missing).toEqual(['amount']);
    expect(parse('cobré renta y amortización de AL30').mixedKinds).toBe(true);
    expect(parse('cobré 3 de AL30 en marzo').missing).toEqual(['date']);
  });
});
