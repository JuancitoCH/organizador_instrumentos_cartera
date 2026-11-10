import Decimal from 'decimal.js';
import { EngineError, type EngineErrorCode } from './errors';

/** decimal.js precision required by the spec. */
export const DECIMAL_PRECISION = 28;

/** Zero-comparison tolerance: abs(x) < 1e-12. */
export const ZERO_TOLERANCE = '1e-12';

Decimal.set({
  precision: DECIMAL_PRECISION,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -30,
  toExpPos: 30,
});

const ZERO = new Decimal(0);
const EPSILON = new Decimal(ZERO_TOLERANCE);

/** Values accepted by the decimal helpers. Numbers are intentionally excluded. */
export type DecimalInput = string | Decimal;

/**
 * Plain decimal notation only: optional minus, digits, optional fraction.
 * Decimal.js also accepts hex, exponent notation, NaN, and Infinity strings;
 * those are rejected at the boundary because money must stay explicit.
 */
const DECIMAL_STRING_PATTERN = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** Display precisions defined by the spec. */
export type DisplayKind = 'money' | 'percent' | 'fx' | 'quantity' | 'unitPrice';

interface DisplayRule {
  decimals: number;
  minDecimals: number;
  fixed: boolean;
}

const DISPLAY_RULES: Record<DisplayKind, DisplayRule> = {
  money: { decimals: 2, minDecimals: 2, fixed: true },
  percent: { decimals: 2, minDecimals: 2, fixed: true },
  fx: { decimals: 4, minDecimals: 2, fixed: false },
  quantity: { decimals: 6, minDecimals: 0, fixed: false },
  unitPrice: { decimals: 6, minDecimals: 0, fixed: false },
};

/**
 * Creates a Decimal from a boundary string or an existing Decimal.
 *
 * Non-string, non-Decimal runtime values (for example numbers) and malformed
 * decimal strings (hex, exponent notation, empty/whitespace, NaN, Infinity)
 * are rejected with `INVALID_DECIMAL`.
 */
export function D(value: DecimalInput): Decimal {
  return parseStrictDecimal(value, 'INVALID_DECIMAL', 'value');
}

/** Zero comparison with the documented epsilon. */
export function isZero(value: DecimalInput): boolean {
  return D(value).abs().lt(EPSILON);
}

/**
 * Rounds for display only. The engine never rounds intermediate results.
 *
 * FX keeps between 2 and 4 decimals, quantities and unit prices up to 6,
 * money and percentages exactly 2. ROUND_HALF_UP is used everywhere.
 */
export function toDisplay(value: DecimalInput, kind: DisplayKind = 'money'): string {
  const rule = DISPLAY_RULES[kind];
  const normalized = isZero(value) ? ZERO : D(value);
  const rounded = normalized.toDecimalPlaces(rule.decimals, Decimal.ROUND_HALF_UP);

  if (rule.fixed) {
    return rounded.toFixed(rule.decimals);
  }

  return trimTrailingZeros(rounded.toFixed(rule.decimals), rule.minDecimals);
}

function parseStrictDecimal(
  value: unknown,
  code: EngineErrorCode,
  field: string,
): Decimal {
  const rawValue = value instanceof Decimal ? value.toString() : String(value);

  if (value instanceof Decimal) {
    if (!value.isFinite()) {
      throw new EngineError(code, `${field} must be a finite decimal.`, { field, value: rawValue });
    }
    return value;
  }

  if (typeof value !== 'string' || !DECIMAL_STRING_PATTERN.test(value)) {
    throw new EngineError(code, `${field} must be a valid decimal string.`, {
      field,
      value: rawValue,
    });
  }

  const parsed = new Decimal(value);
  if (!parsed.isFinite()) {
    throw new EngineError(code, `${field} must be a finite decimal string.`, {
      field,
      value: rawValue,
    });
  }

  return parsed;
}

/** Parses a decimal string, mapping malformed input to a typed engine error. */
export function parseDecimal(value: string, code: EngineErrorCode, field: string): Decimal {
  return parseStrictDecimal(value, code, field);
}

/** Asserts that a decimal value is finite and strictly greater than zero. */
export function assertPositive(value: Decimal, code: EngineErrorCode, field: string): void {
  if (!value.isFinite() || value.lte(0)) {
    throw new EngineError(code, `${field} must be greater than 0.`, {
      field,
      value: value.toString(),
    });
  }
}

/** Asserts that a decimal value is finite and greater than or equal to zero. */
export function assertNonNegative(value: Decimal, code: EngineErrorCode, field: string): void {
  if (!value.isFinite() || value.lt(0)) {
    throw new EngineError(code, `${field} must be greater than or equal to 0.`, {
      field,
      value: value.toString(),
    });
  }
}

function trimTrailingZeros(fixed: string, minDecimals: number): string {
  const [integerPart = '0', fractionPart = ''] = fixed.split('.');
  let fraction = fractionPart.replace(/0+$/, '');

  if (fraction.length < minDecimals) {
    fraction = fraction.padEnd(minDecimals, '0');
  }

  return fraction.length === 0 ? integerPart : `${integerPart}.${fraction}`;
}
