import { describe, expect, it } from 'vitest';
import { computeCpp } from '../src/domain/cpp';
import { computePortfolio } from '../src/domain/portfolio';
import { computeInstrumentGains, computePerformance, tradesFromPositions } from '../src/domain/twr';
import { buildSnapshot, rebuildSnapshots } from '../src/domain/snapshot';
import type { Instrument, Lot, Payout, PriceQuote } from '../src/domain/types';

const instrument: Instrument = {
  id: 'inst',
  ticker: 'BOND',
  name: 'Bond',
  type: 'bond',
  currency: 'USD',
  unitKind: 'vn',
  unitLabel: 'VN',
  quoteBasis: 'per_unit',
  dataSource: 'manual',
};

function lot(id: string, side: Lot['side'], date: string, quantity: string, price: string): Lot {
  return { id, positionId: 'pos', side, date, quantity, price, currency: 'USD' };
}

function payout(
  date: string,
  amount: string,
  kind: Payout['kind'] = 'amortization',
  platformId = 'p1',
): Payout {
  return {
    id: `pay-${date}-${kind}-${amount}-${platformId}`,
    instrumentId: 'inst',
    platformId,
    kind,
    date,
    amount,
    currency: 'USD',
  };
}

const buy = lot('a', 'buy', '2026-01-01', '100', '10');

describe('CPP with amortizations', () => {
  it('lowers the cost and turns the excess into realized gain', () => {
    const result = computeCpp([buy], instrument, [payout('2026-02-01', '1200')]);
    expect(result).toMatchObject({ quantity: '100', costUsd: '0', realizedPnlUsd: '200' });
  });

  it('applies after a partial sell of the same day', () => {
    const sell = lot('b', 'sell', '2026-02-01', '50', '12');
    const result = computeCpp([buy, sell], instrument, [payout('2026-02-01', '100')]);
    expect(result).toMatchObject({ quantity: '50', costUsd: '400', realizedPnlUsd: '100' });
  });

  it('is all realized after the position closes, including on the closing day', () => {
    const sell = lot('b', 'sell', '2026-02-01', '100', '10');
    for (const date of ['2026-02-01', '2026-03-01']) {
      const result = computeCpp([buy, sell], instrument, [payout(date, '30')]);
      expect(result).toMatchObject({ quantity: '0', costUsd: '0', realizedPnlUsd: '30' });
    }
  });

  it('applies after a buy of the same day and before later buys', () => {
    const later = lot('b', 'buy', '2026-02-01', '100', '10');
    expect(computeCpp([buy, later], instrument, [payout('2026-02-01', '500')]).costUsd).toBe('1500');
    expect(computeCpp([buy, later], instrument, [payout('2026-01-15', '1500')])).toMatchObject({
      costUsd: '1000',
      realizedPnlUsd: '500',
    });
  });

  it('ignores interest and dividends, and converts ARS at the payout rate', () => {
    const income = [payout('2026-02-01', '50', 'interest'), payout('2026-02-01', '50', 'dividend')];
    expect(computeCpp([buy], instrument, income)).toEqual(computeCpp([buy], instrument));
    const ars: Payout = { ...payout('2026-02-01', '15000'), currency: 'ARS', fxRate: '1500' };
    expect(computeCpp([buy], instrument, [ars]).costUsd).toBe('990');
  });

  it('rejects an invalid payout', () => {
    expect(() => computeCpp([buy], instrument, [payout('2026-02-01', '0')])).toThrow();
    expect(() =>
      computeCpp([buy], instrument, [{ ...payout('2026-02-01', '1'), currency: 'ARS' }]),
    ).toThrow();
  });
});

const platforms = [
  { id: 'p1', name: 'One' },
  { id: 'p2', name: 'Two' },
];

function quote(price: string, date: string): PriceQuote {
  return {
    instrumentId: 'inst',
    date,
    price,
    currency: 'USD',
    source: 'manual',
    timestamp: `${date}T00:00:00.000Z`,
  };
}

describe('portfolio and performance with payouts', () => {
  const positions = platforms.map((platform) => ({
    instrument,
    platform,
    lots: [lot(`l-${platform.id}`, 'buy', '2026-01-01', '100', '10')],
    payouts: [
      payout('2026-02-01', '40', 'interest', platform.id),
      payout('2026-02-02', '10', 'amortization', platform.id),
    ],
  }));

  it('adds income to the total result and rejects future payouts', () => {
    const result = computePortfolio({
      positions,
      prices: new Map([['inst', quote('10', '2026-03-01')]]),
      fxByPlatform: new Map(),
      cashUsd: '0',
      asOf: '2026-03-01',
    });
    expect(result.incomeUsd).toBe('80');
    expect(result.positions[0]).toMatchObject({ incomeUsd: '40', costUsd: '990' });
    expect(result.totalPnlUsd).toBe('100');
    expect(() =>
      computePortfolio({
        positions,
        prices: new Map([['inst', quote('10', '2026-01-15')]]),
        fxByPlatform: new Map(),
        cashUsd: '0',
        asOf: '2026-01-15',
      }),
    ).toThrow();
  });

  it('keeps gains by instrument equal to the sum of period gains', () => {
    const snap = (date: string, price: string) =>
      buildSnapshot({
        date,
        positions,
        prices: new Map([['inst', quote(price, date)]]),
        fxByPlatform: new Map(),
        cashUsd: '0',
        previousSnapshots: [],
      });
    const snapshots = [snap('2026-01-15', '10'), snap('2026-02-01', '9'), snap('2026-03-01', '11')];
    const trades = tradesFromPositions(positions);
    expect(trades.filter((trade) => trade.side === 'payout')).toHaveLength(4);
    const points = computePerformance(snapshots, trades);
    const total = points.reduce((sum, point) => sum + Number(point.periodGainUsd), 0);
    const [gain] = computeInstrumentGains(snapshots[0]!, snapshots[2]!, trades);
    expect(gain?.gainUsd).toBe('300');
    expect(total).toBe(300);
  });

  it('rebuilds with payouts and moves cash only on the current valuation date', () => {
    const bare = positions.map((position) => ({ ...position, payouts: [] }));
    const snapshots = ['2026-01-15', '2026-03-01'].map((date) =>
      buildSnapshot({
        date,
        positions: bare,
        prices: new Map([['inst', quote('10', date)]]),
        fxByPlatform: new Map(),
        cashUsd: '7',
        previousSnapshots: [],
      }),
    );
    const rebuilt = rebuildSnapshots({
      snapshots,
      fromDate: '2026-01-01',
      positions,
      current: { date: '2026-03-01', cashUsd: '107' },
    });
    expect(rebuilt[0]).toMatchObject({ totalValueUsd: '2007', totalCostUsd: '2000' });
    expect(rebuilt[1]).toMatchObject({ totalValueUsd: '2107', totalCostUsd: '1980' });
    expect(Object.keys(rebuilt[1]!)).toEqual(Object.keys(snapshots[1]!));
  });
});
