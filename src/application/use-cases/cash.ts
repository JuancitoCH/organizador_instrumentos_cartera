/**
 * Automatic cash (D27). `cashUsd` is the current balance; each lot or payout
 * that moved it stores the exact signed USD amount, so it can be reversed.
 */

import Decimal from 'decimal.js';
import type { CarteraDocument } from '../../domain/document/types';

/** Money entering (sell, payout) or leaving (buy) the balance. */
export type CashDirection = 'in' | 'out';

/** The stored delta. It is exactly what gets applied and later reversed. */
export function toCashDelta(signedUsd: Decimal): string {
  return signedUsd.toDecimalPlaces(10).toFixed();
}

export function applyCashDelta(cashUsd: string, delta: string | undefined): Decimal {
  return new Decimal(cashUsd).plus(delta ?? '0');
}

export function reverseCashDelta(cashUsd: string, delta: string | undefined): Decimal {
  return new Decimal(cashUsd).minus(delta ?? '0');
}

/**
 * Whether the "move the cash" box starts ticked: dates before the balance was
 * last typed are already in it, and a buy cannot spend an empty balance.
 */
export function defaultMovesCash(entry: {
  date: string;
  cashAsOf: string;
  cashUsd: string;
  direction: CashDirection;
}): boolean {
  if (entry.date < entry.cashAsOf) return false;
  return !(entry.direction === 'out' && new Decimal(entry.cashUsd).isZero());
}

/** A typed balance is the truth from then on: nothing earlier moves cash again. */
export function settleCash(
  document: Pick<CarteraDocument, 'lots' | 'payouts'>,
  cashAsOf: string,
): Pick<CarteraDocument, 'lots' | 'payouts' | 'cashAsOf'> {
  return {
    lots: document.lots.map(({ cashDeltaUsd: _delta, ...lot }) => lot),
    payouts: document.payouts.map(({ cashDeltaUsd: _delta, ...payout }) => payout),
    cashAsOf,
  };
}
