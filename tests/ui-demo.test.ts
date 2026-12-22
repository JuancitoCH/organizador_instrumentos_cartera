import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { demoNativeValue, demoPortfolio } from '../src/presentation/demo';

describe('ui demo portfolio', () => {
  it('contains five holdings with the expected instruments', () => {
    expect(demoPortfolio.holdings.map((holding) => holding.ticker)).toEqual([
      'AAPL',
      'GGAL',
      'AL30',
      'BBA27',
      'FCI',
    ]);
  });

  it('values native amounts by quote basis', () => {
    const aapl = demoPortfolio.holdings[0];
    const al30 = demoPortfolio.holdings[2];
    const bba27 = demoPortfolio.holdings[3];
    const fci = demoPortfolio.holdings[4];

    expect(aapl?.nativeValue.toFixed(2)).toBe('3427200.00');
    expect(al30?.nativeValue.toFixed(2)).toBe('8492000.00');
    expect(bba27?.nativeValue.toFixed(2)).toBe('5300.00');
    expect(fci?.nativeValue.toFixed(2)).toBe('30864.00');
    expect(demoNativeValue(new Decimal(10000), new Decimal('98.5'), 'percent_of_par').toFixed(2)).toBe(
      '9850.00',
    );
  });

  it('keeps totals internally consistent and includes cash', () => {
    const sumPositions = demoPortfolio.holdings.reduce(
      (sum, holding) => sum.plus(holding.valueUsd),
      new Decimal(0),
    );

    expect(sumPositions.toFixed(10)).toBe(demoPortfolio.positionsValueUsd.toFixed(10));
    expect(demoPortfolio.totalValueUsd.toFixed(10)).toBe(
      sumPositions.plus(demoPortfolio.cashUsd).toFixed(10),
    );
    expect(demoPortfolio.totalPnlUsd.toFixed(10)).toBe(
      demoPortfolio.positionsValueUsd.minus(demoPortfolio.totalCostUsd).toFixed(10),
    );
    expect(demoPortfolio.totalCostUsd.toFixed(2)).toBe('13298.50');
    expect(demoPortfolio.totalPnlUsd.toFixed(2)).toBe('802.03');
  });

  it('computes weights against total value and sums to 100 with cash', () => {
    const weights = demoPortfolio.holdings.reduce(
      (sum, holding) => sum.plus(holding.weightPct),
      new Decimal(demoPortfolio.cashWeightPct),
    );

    expect(weights.toFixed(9)).toBe('100.000000000');
    expect(demoPortfolio.positionsWeightPct.toDecimalPlaces(1).toFixed(1)).toBe('91.9');
    expect(demoPortfolio.cashWeightPct.toDecimalPlaces(1).toFixed(1)).toBe('8.1');
    expect(demoPortfolio.twrPct.toFixed(2)).toBe('7.42');
  });

  it('computes per-position value, cost, P&L and weight', () => {
    for (const holding of demoPortfolio.holdings) {
      expect(holding.pnlUsd.toFixed(10)).toBe(holding.valueUsd.minus(holding.costUsdDecimal).toFixed(10));
      expect(holding.weightPct.toFixed(10)).toBe(
        holding.valueUsd.div(demoPortfolio.totalValueUsd).times(100).toFixed(10),
      );
    }
  });
});
