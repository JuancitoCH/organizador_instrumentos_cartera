import { describe, expect, it } from 'vitest';
import {
  directorySize,
  findInstrument,
  searchInstruments,
  searchKey,
} from '../src/application/instruments/directory';

const symbols = (query: string, limit?: number) =>
  searchInstruments(query, limit).map((entry) => `${entry.symbol}@${entry.panel}`);

describe('instrument directory', () => {
  it('bundles well over a thousand priced symbols', () => {
    expect(directorySize()).toBeGreaterThan(1000);
  });

  it('finds every Amazon series by company name: pesos, MEP, cable and the US share', () => {
    expect(symbols('amazon').slice(0, 4)).toEqual([
      'AMZN@arg_cedears',
      'AMZND@arg_cedears',
      'AMZNC@arg_cedears',
      'AMZN@usa_stocks',
    ]);
  });

  it('prices the MEP and cable series in dollars and the base series in pesos', () => {
    const [ars, mep, ccl, us] = searchInstruments('amazon');
    expect([ars?.currency, ars?.settlement]).toEqual(['ARS', 'ARS']);
    expect([mep?.currency, mep?.settlement]).toEqual(['USD', 'MEP']);
    expect([ccl?.currency, ccl?.settlement]).toEqual(['USD', 'CCL']);
    expect([us?.type, us?.currency]).toEqual(['stock_us', 'USD']);
  });

  it('ranks an exact ticker first, case-insensitively', () => {
    expect(symbols('amznd')[0]).toBe('AMZND@arg_cedears');
    expect(symbols('AL30')[0]).toBe('AL30@arg_bonds');
  });

  it('matches multi-word, accent-free and alias queries', () => {
    expect(symbols('mercado libre')[0]).toBe('MELI@arg_cedears');
    expect(symbols('google')[0]).toBe('GOOGL@arg_cedears');
    expect(symbols('galicia')).toContain('GGAL@arg_stocks');
    expect(symbols('galicia')).toContain('GGAL@usa_adrs');
    expect(symbols('telefonica brasil')).toContain('VIVT3@arg_cedears');
  });

  it('keeps bond and letra metadata', () => {
    const bond = findInstrument('al30d');
    expect(bond).toMatchObject({ name: 'Bonar 2030', type: 'bond', quoteBasis: 'per_100_vn', currency: 'USD' });
  });

  it('resolves a symbol to its local series before the US listing', () => {
    expect(findInstrument('AMZN')?.panel).toBe('arg_cedears');
    expect(findInstrument('NO-SUCH-TICKER')).toBeUndefined();
  });

  it('separates Boeing (BA, BAC cable) from Bank of America (BA.C)', () => {
    expect(findInstrument('BAC')).toMatchObject({ family: 'BA', settlement: 'CCL' });
    expect(findInstrument('BA.C')?.name).toBe('Bank of America');
  });

  it('ignores short substrings inside names and empty queries', () => {
    expect(symbols('')).toEqual([]);
    expect(symbols('tes').every((symbol) => !symbol.startsWith('AZ@'))).toBe(true);
    expect(searchKey('Telefônica  Brasil!')).toBe('telefonicabrasil');
  });
});
