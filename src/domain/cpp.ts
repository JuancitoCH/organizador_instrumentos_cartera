import Decimal from 'decimal.js';
import { assertIsoDate, compareLotDates } from './dates';
import { assertNonNegative, assertPositive, D, isZero, parseDecimal } from './decimal';
import { EngineError } from './errors';
import { payoutAmountUsd, validatePayouts } from './payout';
import {
  assertQuoteBasis,
  invalidCurrencyError,
  nativeValueDecimal,
  valueUsdDecimal,
} from './units';
import type { Currency, Instrument, Lot, Payout } from './types';

/** The instrument fields CPP needs: quote basis and quote currency. */
export type CppInstrument = Pick<Instrument, 'quoteBasis' | 'currency'>;

/** Optional constraints shared by position-based lot calculations. */
export interface LotValidationOptions {
  /** When set, every lot currency must match this instrument currency. */
  instrumentCurrency?: Currency;
  /** When set, every lot date must be on or before this ISO date. */
  asOf?: string;
}

/** Remaining state after processing every lot of one position chronologically. */
export interface CppResult {
  quantity: string;
  costUsd: string;
  /** costUsd / quantity, 0 when quantity is 0. */
  avgCostUsd: string;
  realizedPnlUsd: string;
}

/**
 * Computes CPP (weighted average cost) for a position.
 *
 * Lots are processed chronologically and the instrument's quote basis is used
 * to turn each price into a native amount before FX conversion. ARS amounts
 * are divided by `arsPerUsd`; USD amounts pass through unchanged.
 *
 * Lots are sorted by date only. The sort is stable, so lots sharing a date
 * keep their input order: callers must pass same-date lots in execution order.
 * There is no implicit buys-before-sells rule. All lots must share the same
 * `positionId` and currency, and that currency must match the instrument.
 *
 * Amortizations lower the cost after every lot of their date; whatever exceeds
 * the remaining cost is realized gain. Interest and dividends are ignored.
 *
 * The function is pure: a failing calculation never returns or mutates
 * external state.
 */
export function computeCpp(
  lots: Lot[],
  instrument: CppInstrument,
  payouts: readonly Payout[] = [],
): CppResult {
  assertQuoteBasis(instrument.quoteBasis);
  validateLots(lots, { instrumentCurrency: instrument.currency });

  validatePayouts(payouts);
  const ordered = [...lots].sort(compareLotDates);
  const amortizations = payouts
    .filter((payout) => payout.kind === 'amortization')
    .sort(compareLotDates);
  let applied = 0;

  let quantity = D('0');
  let costUsd = D('0');
  let realizedPnlUsd = D('0');

  /** Returns capital paid before `date`; all that is left when it is omitted. */
  const amortizeBefore = (date?: string): void => {
    let next = amortizations[applied];
    while (next !== undefined && (date === undefined || next.date < date)) {
      const amountUsd = payoutAmountUsd(next);
      if (amountUsd.gt(costUsd)) {
        realizedPnlUsd = realizedPnlUsd.plus(amountUsd.minus(costUsd));
        costUsd = D('0');
      } else {
        costUsd = costUsd.minus(amountUsd);
      }
      applied += 1;
      next = amortizations[applied];
    }
  };

  for (const lot of ordered) {
    amortizeBefore(lot.date);
    const { quantity: lotQuantity, grossUsd, feeUsd } = lotAmountsUsd(lot, instrument.quoteBasis);

    if (lot.side === 'buy') {
      quantity = quantity.plus(lotQuantity);
      costUsd = costUsd.plus(grossUsd).plus(feeUsd);
      continue;
    }

    if (lot.side !== 'sell') {
      throw new EngineError('INVALID_SIDE', `Unsupported lot side: ${String(lot.side)}`, {
        field: 'lot.side',
        value: String(lot.side),
        lotId: lot.id,
      });
    }

    if (lotQuantity.gt(quantity)) {
      throw new EngineError(
        'OVERSELL',
        `Cannot sell ${lotQuantity.toString()}; only ${quantity.toString()} available.`,
        {
          lotId: lot.id,
          requested: lotQuantity.toString(),
          available: quantity.toString(),
        },
      );
    }

    // costUsd * sellQuantity / quantity is algebraically equivalent to
    // sellQuantity * avgCostUsd, but avoids intermediate division drift.
    const costRemovedUsd = lotQuantity.eq(quantity)
      ? costUsd
      : costUsd.times(lotQuantity).dividedBy(quantity);
    const proceedsUsd = grossUsd.minus(feeUsd);
    const nextCostUsd = costUsd.minus(costRemovedUsd);
    const nextQuantity = quantity.minus(lotQuantity);

    if (nextCostUsd.lt(0) && !isZero(nextCostUsd)) {
      throw new EngineError('NEGATIVE_COST', 'A sell cannot make the remaining cost negative.', {
        lotId: lot.id,
        remainingCostUsd: nextCostUsd.toString(),
      });
    }

    if (isZero(nextQuantity)) {
      if (!isZero(nextCostUsd)) {
        throw new EngineError('NEGATIVE_COST', 'A zero position must have zero remaining cost.', {
          lotId: lot.id,
          remainingCostUsd: nextCostUsd.toString(),
        });
      }
      quantity = D('0');
      costUsd = D('0');
    } else {
      quantity = nextQuantity;
      costUsd = isZero(nextCostUsd) ? D('0') : nextCostUsd;
    }

    realizedPnlUsd = realizedPnlUsd.plus(proceedsUsd.minus(costRemovedUsd));
  }

  amortizeBefore();

  const avgCostUsd = isZero(quantity) ? D('0') : costUsd.dividedBy(quantity);

  return {
    // toString() switches to exponent notation on tiny residues; documents reject it.
    quantity: quantity.toFixed(),
    costUsd: costUsd.toFixed(),
    avgCostUsd: avgCostUsd.toFixed(),
    realizedPnlUsd: realizedPnlUsd.toFixed(),
  };
}

/**
 * Validated quantity, gross USD amount and USD fee of one lot, converted with
 * the FX rate recorded on the lot. Performance uses the same conversion as CPP.
 */
export function lotAmountsUsd(
  lot: Lot,
  quoteBasis: CppInstrument['quoteBasis'],
): { quantity: Decimal; grossUsd: Decimal; feeUsd: Decimal } {
  const quantity = parseDecimal(lot.quantity, 'INVALID_QUANTITY', 'lot.quantity');
  const price = parseDecimal(lot.price, 'INVALID_PRICE', 'lot.price');

  assertPositive(quantity, 'INVALID_QUANTITY', 'lot.quantity');
  // Trade lots require a strictly positive price. Zero is only valid for
  // valuation via nativeValue().
  assertPositive(price, 'INVALID_PRICE', 'lot.price');

  const fxRate = resolveFxRate(lot);
  const feeUsd = resolveFeeUsd(lot, fxRate);
  const grossNative = nativeValueDecimal(quantity, price, quoteBasis);

  return { quantity, grossUsd: valueUsdDecimal(grossNative, lot.currency, fxRate), feeUsd };
}

/**
 * Shared lot validation for CPP and days held.
 *
 * All lots must share the same `positionId` and `currency`. When
 * `instrumentCurrency` is provided, the shared currency must also match it.
 * When `asOf` is provided, no lot may be dated after it: future lots are
 * rejected instead of being silently included.
 */
export function validateLots(lots: Lot[], options: LotValidationOptions = {}): void {
  const [firstLot] = lots;
  if (firstLot === undefined) {
    return;
  }

  for (const lot of lots) {
    assertIsoDate(lot.date, 'lot.date', { lotId: lot.id });

    if (options.asOf !== undefined && lot.date > options.asOf) {
      throw new EngineError('INVALID_DATE', `lot.date must not be after asOf (${options.asOf}).`, {
        field: 'lot.date',
        lotId: lot.id,
        value: lot.date,
        asOf: options.asOf,
      });
    }

    if (lot.positionId !== firstLot.positionId) {
      throw new EngineError('MIXED_LOTS', 'All lots must belong to the same position.', {
        field: 'positionId',
        value: lot.positionId,
        expected: firstLot.positionId,
        lotId: lot.id,
      });
    }

    if (lot.currency !== firstLot.currency) {
      throw new EngineError('MIXED_LOTS', 'All lots must share the same currency.', {
        field: 'currency',
        value: lot.currency,
        expected: firstLot.currency,
        lotId: lot.id,
      });
    }

    if (options.instrumentCurrency !== undefined && lot.currency !== options.instrumentCurrency) {
      throw new EngineError('MIXED_LOTS', 'Lot currency must match the instrument currency.', {
        field: 'currency',
        value: lot.currency,
        expected: options.instrumentCurrency,
        lotId: lot.id,
      });
    }
  }
}

function resolveFxRate(lot: Lot): Decimal {
  if (lot.currency === 'USD') {
    // Spec: USD instruments use fxRate = 1; price is already in USD.
    return D('1');
  }

  if (lot.currency === 'ARS') {
    if (lot.fxRate === undefined) {
      throw new EngineError('MISSING_FX', 'fxRate is required for ARS lots.', {
        lotId: lot.id,
      });
    }

    const fxRate = parseDecimal(lot.fxRate, 'INVALID_FX', 'lot.fxRate');
    assertPositive(fxRate, 'INVALID_FX', 'lot.fxRate');
    return fxRate;
  }

  throw invalidCurrencyError(lot.currency);
}

function resolveFeeUsd(lot: Lot, fxRate: Decimal): Decimal {
  if (lot.fees === undefined) {
    return D('0');
  }

  const fee = parseDecimal(lot.fees, 'INVALID_FEE', 'lot.fees');
  assertNonNegative(fee, 'INVALID_FEE', 'lot.fees');
  return valueUsdDecimal(fee, lot.currency, fxRate);
}
