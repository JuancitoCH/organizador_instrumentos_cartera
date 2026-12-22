import Decimal from 'decimal.js';
import { validateLots } from './cpp';
import { assertIsoDate, compareLotDates, daysBetween } from './dates';
import { assertPositive, D, isZero, parseDecimal } from './decimal';
import { EngineError } from './errors';
import type { Lot } from './types';

interface OpenLot {
  date: string;
  remaining: Decimal;
}

/**
 * Weighted-average days held for the current lot pool, using proportional lot
 * consumption consistent with CPP.
 *
 * Buys add to the pool. A sell scales every open lot by
 * `(total - sellQty) / total`; when the position reaches zero the pool is
 * cleared, so a later buy starts a new pool and the clock resets.
 *
 * `daysHeld = Σ(remainingQty × daysBetween(lot.date, asOf)) / Σ(remainingQty)`.
 * An empty or fully closed position returns `'0'`.
 */
export function computeDaysHeld(lots: Lot[], asOf: string): string {
  assertIsoDate(asOf, 'asOf');
  // No instrument is required for days held, but lots must still describe one
  // position in one currency and must not be dated after asOf.
  validateLots(lots, { asOf });

  const ordered = [...lots].sort(compareLotDates);
  const pool: OpenLot[] = [];
  let quantity = D('0');

  for (const lot of ordered) {
    const lotQuantity = parseDecimal(lot.quantity, 'INVALID_QUANTITY', 'lot.quantity');
    assertPositive(lotQuantity, 'INVALID_QUANTITY', 'lot.quantity');

    if (lot.side === 'buy') {
      pool.push({ date: lot.date, remaining: lotQuantity });
      quantity = quantity.plus(lotQuantity);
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

    const nextQuantity = quantity.minus(lotQuantity);

    if (isZero(nextQuantity)) {
      pool.length = 0;
      quantity = D('0');
      continue;
    }

    const scale = nextQuantity.dividedBy(quantity);
    for (const openLot of pool) {
      openLot.remaining = openLot.remaining.times(scale);
    }
    quantity = nextQuantity;
  }

  if (pool.length === 0) {
    return '0';
  }

  let remainingTotal = D('0');
  let weightedDays = D('0');

  for (const openLot of pool) {
    remainingTotal = remainingTotal.plus(openLot.remaining);
    weightedDays = weightedDays.plus(openLot.remaining.times(daysBetween(openLot.date, asOf)));
  }

  if (isZero(remainingTotal)) {
    return '0';
  }

  return weightedDays.dividedBy(remainingTotal).toString();
}
