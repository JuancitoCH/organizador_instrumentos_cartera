import Decimal from 'decimal.js';
import { assertNonNegative, parseDecimal } from './decimal';
import { EngineError } from './errors';
import type { Currency, QuoteBasis } from './types';

/**
 * Returns the total native value in the quote currency, before FX conversion.
 *
 * - per_unit:        quantity * price
 * - per_100_vn:      quantity / 100 * price
 * - percent_of_par:  quantity * price / 100
 * - per_cuotaparte:  quantity * price
 *
 * A zero quantity is valid (it values to zero) and a zero price is valid for
 * valuation: a delisted or worthless holding can be worth zero. Negative
 * quantities and negative prices are rejected with typed errors. Trade lots
 * in CPP still require a strictly positive price.
 */
export function nativeValue(quantity: string, price: string, quoteBasis: QuoteBasis): string {
  const parsedQuantity = parseDecimal(quantity, 'INVALID_QUANTITY', 'quantity');
  const parsedPrice = parseDecimal(price, 'INVALID_PRICE', 'price');

  assertNonNegative(parsedQuantity, 'INVALID_QUANTITY', 'quantity');
  assertNonNegative(parsedPrice, 'INVALID_PRICE', 'price');

  return nativeValueDecimal(parsedQuantity, parsedPrice, quoteBasis).toString();
}

/**
 * Converts a native-currency amount to USD.
 *
 * `arsPerUsd` is ARS per 1 USD, so ARS amounts are divided by the rate.
 * USD amounts are returned unchanged and ignore the rate. Any other currency
 * is rejected with `INVALID_CURRENCY`; there is no implicit ARS fallback.
 */
export function valueUsd(amountNative: string, currency: Currency, arsPerUsd?: string): string {
  // The error model has no INVALID_AMOUNT; malformed monetary amounts map to
  // INVALID_PRICE and expose the field in `details`.
  const amount = parseDecimal(amountNative, 'INVALID_PRICE', 'amountNative');
  assertNonNegative(amount, 'INVALID_PRICE', 'amountNative');

  let fxRate: Decimal | undefined;
  if (currency === 'ARS') {
    if (arsPerUsd === undefined) {
      throw new EngineError('MISSING_FX', 'arsPerUsd is required to convert ARS to USD.', {
        field: 'arsPerUsd',
      });
    }
    fxRate = parseDecimal(arsPerUsd, 'INVALID_FX', 'arsPerUsd');
  }

  return valueUsdDecimal(amount, currency, fxRate).toString();
}

/**
 * Decimal-level native value used by CPP so it shares the exact quote-basis
 * logic with valuation. The caller is responsible for input validation.
 */
export function nativeValueDecimal(
  quantity: Decimal,
  price: Decimal,
  quoteBasis: QuoteBasis,
): Decimal {
  assertQuoteBasis(quoteBasis);

  switch (quoteBasis) {
    case 'per_unit':
    case 'per_cuotaparte':
      return quantity.times(price);

    case 'per_100_vn':
      return quantity.dividedBy(100).times(price);

    case 'percent_of_par':
      return quantity.times(price).dividedBy(100);

    default: {
      const unreachable: never = quoteBasis;
      throw new EngineError('INVALID_QUOTE_BASIS', `Unsupported quote basis: ${String(unreachable)}`, {
        field: 'quoteBasis',
        value: String(unreachable),
      });
    }
  }
}

/**
 * Decimal-level currency conversion. Only ARS and USD are supported.
 */
export function valueUsdDecimal(
  amountNative: Decimal,
  currency: Currency,
  arsPerUsd?: Decimal,
): Decimal {
  if (currency === 'USD') {
    return amountNative;
  }

  if (currency === 'ARS') {
    if (arsPerUsd === undefined) {
      throw new EngineError('MISSING_FX', 'arsPerUsd is required to convert ARS to USD.', {
        field: 'arsPerUsd',
      });
    }

    if (!arsPerUsd.isFinite() || arsPerUsd.lte(0)) {
      throw new EngineError('INVALID_FX', 'arsPerUsd must be greater than 0.', {
        field: 'arsPerUsd',
        value: arsPerUsd.toString(),
      });
    }

    return amountNative.dividedBy(arsPerUsd);
  }

  throw invalidCurrencyError(currency);
}

/** Rejects quote bases that are not part of the documented set. */
export function assertQuoteBasis(quoteBasis: QuoteBasis): void {
  switch (quoteBasis) {
    case 'per_unit':
    case 'per_100_vn':
    case 'percent_of_par':
    case 'per_cuotaparte':
      return;

    default: {
      const unreachable: never = quoteBasis;
      throw new EngineError('INVALID_QUOTE_BASIS', `Unsupported quote basis: ${String(unreachable)}`, {
        field: 'quoteBasis',
        value: String(unreachable),
      });
    }
  }
}

/** Typed error for currencies outside the supported ARS/USD pair. */
export function invalidCurrencyError(currency: Currency): EngineError {
  const value = String(currency);
  return new EngineError('INVALID_CURRENCY', `Unsupported currency: ${value}`, {
    field: 'currency',
    value,
  });
}
