import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import type { DashboardHolding } from '../src/application/queries/dashboard';
import { sortHoldings } from '../src/application/queries/holdings-sort';

const holding = (ticker: string, value: string, pnl: string, days: number): DashboardHolding =>
  ({
    ticker,
    platform: 'IOL',
    valueUsd: new Decimal(value),
    weightPct: new Decimal(value),
    pnlUsd: new Decimal(pnl),
    daysHeld: days,
  }) as DashboardHolding;

const list = [holding('BBB', '9', '-1', 30), holding('AAA', '100', '5', 2), holding('CCC', '10', 'NaN', NaN)];
const order = (sorted: readonly DashboardHolding[]) => sorted.map((item) => item.ticker);

describe('sortHoldings', () => {
  it('keeps the original order without a sort and never mutates', () => {
    expect(order(sortHoldings(list, null))).toEqual(['BBB', 'AAA', 'CCC']);
    sortHoldings(list, { key: 'instrument', dir: 'asc' });
    expect(order(list)).toEqual(['BBB', 'AAA', 'CCC']);
  });

  it('sorts by ticker both ways', () => {
    expect(order(sortHoldings(list, { key: 'instrument', dir: 'asc' }))).toEqual(['AAA', 'BBB', 'CCC']);
    expect(order(sortHoldings(list, { key: 'instrument', dir: 'desc' }))).toEqual(['CCC', 'BBB', 'AAA']);
  });

  it('compares numbers as decimals, not text', () => {
    expect(order(sortHoldings(list, { key: 'value', dir: 'asc' }))).toEqual(['BBB', 'CCC', 'AAA']);
    expect(order(sortHoldings(list, { key: 'weight', dir: 'desc' }))).toEqual(['AAA', 'CCC', 'BBB']);
  });

  it('puts unknown values last in both directions', () => {
    for (const key of ['result', 'days'] as const) {
      expect(order(sortHoldings(list, { key, dir: 'asc' })).at(-1)).toBe('CCC');
      expect(order(sortHoldings(list, { key, dir: 'desc' })).at(-1)).toBe('CCC');
    }
  });
});
