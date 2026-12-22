/**
 * Money received from a holding: dividends, interest and amortizations (D27).
 */

import Decimal from 'decimal.js';
import { assertIsoDate } from './dates';
import { assertPositive, D, parseDecimal } from './decimal';
import { EngineError } from './errors';
import { invalidCurrencyError, valueUsdDecimal } from './units';
import type { Payout } from './types';

/**
 * Validated USD amount of a payout. ARS amounts are divided by the payout's own
 * `fxRate`; USD amounts pass through, exactly like lots.
 */
export function payoutAmountUsd(payout: Payout): Decimal {
  const amount = parseDecimal(payout.amount, 'INVALID_PAYOUT', 'payout.amount');
  assertPositive(amount, 'INVALID_PAYOUT', 'payout.amount');

  if (payout.currency === 'USD') return amount;
  if (payout.currency !== 'ARS') throw invalidCurrencyError(payout.currency);
  if (payout.fxRate === undefined) {
    throw new EngineError('MISSING_FX', 'fxRate is required for ARS payouts.', {
      payoutId: payout.id,
    });
  }

  const fxRate = parseDecimal(payout.fxRate, 'INVALID_FX', 'payout.fxRate');
  assertPositive(fxRate, 'INVALID_FX', 'payout.fxRate');
  return valueUsdDecimal(amount, 'ARS', fxRate);
}

/** Validates dates and, when `asOf` is given, rejects later payouts like lots. */
export function validatePayouts(payouts: readonly Payout[], asOf?: string): void {
  for (const payout of payouts) {
    assertIsoDate(payout.date, 'payout.date', { payoutId: payout.id });
    if (asOf !== undefined && payout.date > asOf) {
      throw new EngineError('INVALID_DATE', `payout.date must not be after asOf (${asOf}).`, {
        field: 'payout.date',
        payoutId: payout.id,
        value: payout.date,
        asOf,
      });
    }
  }
}

/** Dividends and interest in USD. Amortizations return capital, not income. */
export function incomeUsdOf(payouts: readonly Payout[]): Decimal {
  return payouts.reduce(
    (total, payout) =>
      payout.kind === 'amortization' ? total : total.plus(payoutAmountUsd(payout)),
    D('0'),
  );
}
