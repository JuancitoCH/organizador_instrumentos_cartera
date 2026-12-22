import Decimal from 'decimal.js';
import { computeCpp, validateLots } from './cpp';
import { assertIsoDate } from './dates';
import { computeDaysHeld } from './days';
import { assertNonNegative, assertPositive, D, isZero, parseDecimal } from './decimal';
import { EngineError } from './errors';
import { incomeUsdOf, validatePayouts } from './payout';
import { nativeValueDecimal, valueUsdDecimal } from './units';
import type {
  FxRate,
  Instrument,
  Lot,
  Payout,
  Platform,
  PositionResult,
  PriceQuote,
} from './types';

export interface PortfolioInput {
  positions: Array<{
    instrument: Instrument;
    platform: Platform;
    lots: Lot[];
    payouts?: Payout[];
  }>;
  prices: Map<string, PriceQuote>;
  fxByPlatform: Map<string, FxRate>;
  /** Cash balance in USD. Required and non-negative. */
  cashUsd: string;
  asOf: string;
}

export interface PortfolioPositionResult extends PositionResult {
  instrumentId: string;
  platformId: string;
  /** Dividends and interest received. */
  incomeUsd: string;
}

export interface PortfolioResult {
  positions: PortfolioPositionResult[];
  totalValueUsd: string;
  totalCostUsd: string;
  realizedPnlUsd: string;
  unrealizedPnlUsd: string;
  incomeUsd: string;
  /** Realized plus unrealized plus income. */
  totalPnlUsd: string;
  investedValueUsd: string;
  cashWeightPct: string;
  weightsSumPct: string;
}

interface PositionValuation {
  position: PortfolioPositionResult;
  marketValueUsd: Decimal;
}

/**
 * Aggregates per-position results into a consolidated USD portfolio.
 *
 * CPP runs before any quote lookup. A position whose quantity is zero (closed
 * or empty) needs no price or FX rate: it contributes zero market value, zero
 * weight, zero unrealized P&L, and zero days held while retaining realized P&L.
 *
 * Every lot must be dated on or before `asOf`; future lots are rejected. For a
 * non-zero position, price metadata must match the instrument
 * (`instrumentId`, `currency`, `date <= asOf`) and FX metadata must match the
 * platform (`platformId`, `date <= asOf`).
 *
 * Weights use `marketValueUsd / totalValueUsd`, where the total includes cash;
 * cash is therefore an implicit weight and is not part of `positions`. Weights
 * are exact division results, so they may sum to 99.999...; callers compare
 * `weightsSumPct` with an epsilon instead of exact 100. When the total is zero
 * every weight is zero instead of dividing by zero.
 */
export function computePortfolio(input: PortfolioInput): PortfolioResult {
  assertIsoDate(input.asOf, 'asOf');

  const cashUsd = parseDecimal(input.cashUsd, 'INVALID_DECIMAL', 'cashUsd');
  assertNonNegative(cashUsd, 'INVALID_DECIMAL', 'cashUsd');

  assertUniquePositions(input.positions);

  const valuations: PositionValuation[] = [];
  let totalMarketValueUsd = D('0');
  let totalCostUsd = D('0');
  let totalRealizedPnlUsd = D('0');
  let totalUnrealizedPnlUsd = D('0');
  let totalIncomeUsd = D('0');

  for (const { instrument, platform, lots, payouts = [] } of input.positions) {
    validateLots(lots, { asOf: input.asOf });
    validatePayouts(payouts, input.asOf);
    const cpp = computeCpp(lots, instrument, payouts);
    const incomeUsd = incomeUsdOf(payouts);
    totalIncomeUsd = totalIncomeUsd.plus(incomeUsd);
    const costUsd = D(cpp.costUsd);
    const realizedPnlUsd = D(cpp.realizedPnlUsd);

    if (isZero(cpp.quantity)) {
      valuations.push({
        marketValueUsd: D('0'),
        position: {
          instrumentId: instrument.id,
          platformId: platform.id,
          quantity: cpp.quantity,
          costUsd: costUsd.toString(),
          avgCostUsd: cpp.avgCostUsd,
          marketValueUsd: '0',
          unrealizedPnlUsd: '0',
          unrealizedPnlPct: '0',
          realizedPnlUsd: realizedPnlUsd.toString(),
          weightPct: '0',
          daysHeld: '0',
          incomeUsd: incomeUsd.toString(),
        },
      });

      totalCostUsd = totalCostUsd.plus(costUsd);
      totalRealizedPnlUsd = totalRealizedPnlUsd.plus(realizedPnlUsd);
      continue;
    }

    const priceNative = resolvePrice(
      input.prices.get(instrument.id),
      instrument,
      platform,
      input.asOf,
    );
    const fxRate =
      instrument.currency === 'ARS'
        ? resolveFx(input.fxByPlatform.get(platform.id), platform, instrument, input.asOf)
        : undefined;

    const nativeAmount = nativeValueDecimal(D(cpp.quantity), priceNative, instrument.quoteBasis);
    const marketValueUsd = valueUsdDecimal(nativeAmount, instrument.currency, fxRate);
    const unrealizedPnlUsd = marketValueUsd.minus(costUsd);
    const unrealizedPnlPct = isZero(costUsd)
      ? D('0')
      : unrealizedPnlUsd.dividedBy(costUsd).times(100);

    valuations.push({
      marketValueUsd,
      position: {
        instrumentId: instrument.id,
        platformId: platform.id,
        quantity: cpp.quantity,
        costUsd: costUsd.toString(),
        avgCostUsd: cpp.avgCostUsd,
        marketValueUsd: marketValueUsd.toString(),
        unrealizedPnlUsd: unrealizedPnlUsd.toString(),
        unrealizedPnlPct: unrealizedPnlPct.toString(),
        realizedPnlUsd: realizedPnlUsd.toString(),
        weightPct: '0',
        daysHeld: computeDaysHeld(lots, input.asOf),
        incomeUsd: incomeUsd.toString(),
      },
    });

    totalMarketValueUsd = totalMarketValueUsd.plus(marketValueUsd);
    totalCostUsd = totalCostUsd.plus(costUsd);
    totalRealizedPnlUsd = totalRealizedPnlUsd.plus(realizedPnlUsd);
    totalUnrealizedPnlUsd = totalUnrealizedPnlUsd.plus(unrealizedPnlUsd);
  }

  const totalValueUsd = totalMarketValueUsd.plus(cashUsd);
  const investedValueUsd = totalValueUsd.minus(cashUsd);
  const cashWeightPct = totalValueUsd.gt(0) ? cashUsd.dividedBy(totalValueUsd).times(100) : D('0');

  let weightsSumPct = D('0');

  for (const valuation of valuations) {
    const weightPct = isZero(totalValueUsd)
      ? D('0')
      : valuation.marketValueUsd.dividedBy(totalValueUsd).times(100);
    valuation.position.weightPct = weightPct.toString();
    weightsSumPct = weightsSumPct.plus(weightPct);
  }

  return {
    positions: valuations.map((valuation) => valuation.position),
    totalValueUsd: totalValueUsd.toString(),
    totalCostUsd: totalCostUsd.toString(),
    realizedPnlUsd: totalRealizedPnlUsd.toString(),
    unrealizedPnlUsd: totalUnrealizedPnlUsd.toString(),
    // P&L is investment-only: cash is a balance, not a gain or loss.
    incomeUsd: totalIncomeUsd.toString(),
    totalPnlUsd: totalRealizedPnlUsd.plus(totalUnrealizedPnlUsd).plus(totalIncomeUsd).toString(),
    investedValueUsd: investedValueUsd.toString(),
    cashWeightPct: cashWeightPct.toString(),
    weightsSumPct: weightsSumPct.toString(),
  };
}

function assertUniquePositions(positions: PortfolioInput['positions']): void {
  const seen = new Set<string>();

  for (const { instrument, platform } of positions) {
    const key = `${instrument.id}\u0000${platform.id}`;

    if (seen.has(key)) {
      throw new EngineError(
        'DUPLICATE_POSITION',
        `Duplicate position for instrument "${instrument.id}" on platform "${platform.id}".`,
        {
          field: 'positions',
          instrumentId: instrument.id,
          platformId: platform.id,
        },
      );
    }

    seen.add(key);
  }
}

function resolvePrice(
  price: PriceQuote | undefined,
  instrument: Instrument,
  platform: Platform,
  asOf: string,
): Decimal {
  if (price === undefined) {
    throw new EngineError(
      'MISSING_PRICE',
      `Missing price for instrument "${instrument.id}" on ${asOf}.`,
      {
        field: 'prices',
        instrumentId: instrument.id,
        ticker: instrument.ticker,
        platformId: platform.id,
        asOf,
      },
    );
  }

  if (price.instrumentId !== instrument.id) {
    throw new EngineError(
      'INVALID_PRICE',
      `Price instrumentId "${price.instrumentId}" does not match instrument "${instrument.id}".`,
      {
        field: 'price.instrumentId',
        instrumentId: instrument.id,
        platformId: platform.id,
        expected: instrument.id,
        value: price.instrumentId,
        asOf,
      },
    );
  }

  if (price.currency !== instrument.currency) {
    throw new EngineError(
      'INVALID_PRICE',
      `Price currency "${price.currency}" does not match instrument currency "${instrument.currency}".`,
      {
        field: 'price.currency',
        instrumentId: instrument.id,
        platformId: platform.id,
        expected: instrument.currency,
        value: price.currency,
        asOf,
      },
    );
  }

  assertIsoDate(price.date, 'price.date', { instrumentId: instrument.id });

  if (price.date > asOf) {
    throw new EngineError('INVALID_PRICE', `Price date ${price.date} is after asOf ${asOf}.`, {
      field: 'price.date',
      instrumentId: instrument.id,
      platformId: platform.id,
      value: price.date,
      asOf,
    });
  }

  const priceNative = parseDecimal(price.price, 'INVALID_PRICE', 'price.price');
  assertNonNegative(priceNative, 'INVALID_PRICE', 'price.price');
  return priceNative;
}

function resolveFx(
  fx: FxRate | undefined,
  platform: Platform,
  instrument: Instrument,
  asOf: string,
): Decimal {
  if (fx === undefined) {
    throw new EngineError(
      'MISSING_FX',
      `Missing FX rate for platform "${platform.id}" on ${asOf}.`,
      {
        field: 'fxByPlatform',
        platformId: platform.id,
        instrumentId: instrument.id,
        asOf,
      },
    );
  }

  if (fx.platformId !== platform.id) {
    throw new EngineError(
      'INVALID_FX',
      `FX platformId "${fx.platformId}" does not match platform "${platform.id}".`,
      {
        field: 'fx.platformId',
        platformId: platform.id,
        instrumentId: instrument.id,
        expected: platform.id,
        value: fx.platformId,
        asOf,
      },
    );
  }

  assertIsoDate(fx.date, 'fx.date', { platformId: platform.id });

  if (fx.date > asOf) {
    throw new EngineError('INVALID_FX', `FX date ${fx.date} is after asOf ${asOf}.`, {
      field: 'fx.date',
      platformId: platform.id,
      instrumentId: instrument.id,
      value: fx.date,
      asOf,
    });
  }

  const fxRate = parseDecimal(fx.arsPerUsd, 'INVALID_FX', 'fx.arsPerUsd');
  assertPositive(fxRate, 'INVALID_FX', 'fx.arsPerUsd');
  return fxRate;
}
