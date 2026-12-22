import Decimal from 'decimal.js';
import { EngineError } from './errors';

/** ISO calendar date: YYYY-MM-DD. */
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/** Returns true when `date` is a real calendar date in ISO YYYY-MM-DD form. */
export function isIsoDate(date: string): boolean {
  const match = ISO_DATE_PATTERN.exec(date);
  if (match === null) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));

  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** Throws `INVALID_DATE` unless `date` is a real ISO calendar date. */
export function assertIsoDate(
  date: string,
  field = 'date',
  details: Record<string, string> = {},
): void {
  if (isIsoDate(date)) {
    return;
  }

  throw new EngineError('INVALID_DATE', `${field} must be a valid ISO date (YYYY-MM-DD).`, {
    field,
    value: date,
    ...details,
  });
}

/**
 * Date-only comparison. Array.prototype.sort is stable (ES2019), so lots with
 * the same date keep their relative input order.
 */
export function compareLotDates<T extends { date: string }>(a: T, b: T): number {
  if (a.date < b.date) {
    return -1;
  }
  if (a.date > b.date) {
    return 1;
  }
  return 0;
}

/**
 * Returns the lots dated on or before `asOf`, without mutating the input.
 *
 * Snapshot construction deliberately filters future lots instead of rejecting
 * them: a lot dated after a historical valuation date belongs to a later
 * snapshot. Every lot date is still validated.
 */
export function filterLotsUpTo<T extends { date: string }>(lots: readonly T[], asOf: string): T[] {
  assertIsoDate(asOf, 'asOf');

  return lots.filter((lot) => {
    assertIsoDate(lot.date, 'lot.date');
    return lot.date <= asOf;
  });
}

/** Whole days from `startIso` to `endIso`, computed in UTC to avoid DST drift. */
export function daysBetween(startIso: string, endIso: string): Decimal {
  const start = toUtcMillis(startIso, 'startDate');
  const end = toUtcMillis(endIso, 'endDate');
  return new Decimal(((end - start) / MS_PER_DAY).toString());
}

function toUtcMillis(date: string, field: string): number {
  assertIsoDate(date, field);
  const [year = '0', month = '1', day = '1'] = date.split('-');
  return Date.UTC(Number(year), Number(month) - 1, Number(day));
}
