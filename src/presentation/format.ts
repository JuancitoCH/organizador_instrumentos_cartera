import Decimal from 'decimal.js';

const MONTHS_ES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];

const usdFormatter = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'code',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const arsFormatter = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  currencyDisplay: 'code',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function normalizeSpaces(value: string): string {
  return value.replace(/\u00a0/g, ' ').replace(/\u202f/g, ' ');
}

function asDecimal(value: Decimal.Value): Decimal {
  const decimal = new Decimal(value);
  return decimal.isZero() ? new Decimal(0) : decimal;
}

function asNumber(value: Decimal, fractionDigits: number): number {
  return Number(value.toFixed(fractionDigits, Decimal.ROUND_HALF_UP));
}

/** Money in the base currency. Always two decimals. */
export function formatUsd(value: Decimal.Value): string {
  const decimal = asDecimal(value);
  if (!decimal.isFinite()) return '—';
  return normalizeSpaces(usdFormatter.format(asNumber(decimal, 2)));
}

/** Money with an explicit leading plus for positive values. */
export function formatSignedUsd(value: Decimal.Value): string {
  const decimal = asDecimal(value);
  if (roundsToZero(decimal, 2)) return formatUsd(0);
  if (decimal.gt(0)) return `+${formatUsd(decimal)}`;
  return formatUsd(decimal);
}

function roundsToZero(value: Decimal, fractionDigits: number): boolean {
  return value.toDecimalPlaces(fractionDigits, Decimal.ROUND_HALF_UP).isZero();
}

/** Gain/loss class of an amount; anything shown as 0,00 is neutral. */
export function toneClass(value: Decimal.Value): 'pos' | 'neg' | '' {
  const decimal = asDecimal(value);
  if (roundsToZero(decimal, 2)) return '';
  return decimal.isNegative() ? 'neg' : 'pos';
}

const amountFormatter = new Intl.NumberFormat('es-AR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** A USD amount without the currency code, for columns that already name it. */
export function formatAmount(value: Decimal.Value, signed = false): string {
  const decimal = asDecimal(value);
  if (!decimal.isFinite()) return '—';
  if (roundsToZero(decimal, 2)) return amountFormatter.format(0);
  const text = amountFormatter.format(asNumber(decimal, 2));
  return signed && decimal.gt(0) ? `+${text}` : text;
}

const compactFormatter = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });

/** Short axis label: 14500 becomes "14,5 mil". */
export function formatCompactAmount(value: Decimal.Value): string {
  // Not Intl's compact notation: es-AR renders "4 K" but "15 k".
  const decimal = asDecimal(value);
  const magnitude = decimal.abs();
  const [divisor, suffix] = magnitude.gte(1_000_000)
    ? [1_000_000, ' M']
    : magnitude.gte(1_000)
      ? [1_000, ' mil']
      : [1, ''];
  return `${compactFormatter.format(asNumber(decimal.div(divisor), 2))}${suffix}`;
}

/** Native ARS amounts. Whole pesos stay compact; cents appear only when present. */
export function formatArs(value: Decimal.Value): string {
  const decimal = asDecimal(value);
  if (!decimal.isFinite()) return '—';
  return normalizeSpaces(arsFormatter.format(asNumber(decimal, 2)));
}

/** Native prices in their quote currency. */
export function formatNativePrice(currency: 'ARS' | 'USD', value: Decimal.Value): string {
  return currency === 'USD' ? formatUsd(value) : formatArs(value);
}

/**
 * A unit price that may carry more than cents, such as an FCI cuotaparte
 * (ARS 26,804019). Keeps at least two decimals and at most `maxDigits`.
 */
export function formatUnitPrice(
  currency: 'ARS' | 'USD',
  value: Decimal.Value,
  maxDigits = 6,
): string {
  const decimal = asDecimal(value);
  if (!decimal.isFinite()) return '—';
  const formatter = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency,
    currencyDisplay: 'code',
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDigits,
  });
  return normalizeSpaces(formatter.format(asNumber(decimal, maxDigits)));
}

/** A price as entered: cents by default, more digits only when the value has them. */
export function formatPrice(currency: 'ARS' | 'USD', value: Decimal.Value): string {
  const decimal = asDecimal(value);
  if (decimal.isFinite() && decimal.decimalPlaces() > 2) return formatUnitPrice(currency, decimal);
  return formatNativePrice(currency, decimal);
}

/**
 * A stored decimal as a form value: es-AR comma, no grouping. Never put the
 * stored form in an input, because "26.804" would read back as thousands.
 */
export function toInputNumber(value: string): string {
  return value.replace('.', ',');
}

/** Percentage points, not fractions: 7.42 becomes "7,42 %". */
export function formatPercent(value: Decimal.Value, fractionDigits = 2): string {
  const decimal = asDecimal(value);
  if (!decimal.isFinite()) return '—';
  const formatter = new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
  return `${formatter.format(asNumber(decimal, fractionDigits))} %`;
}

/** Percentage points with a leading plus for positive values. */
export function formatSignedPercent(value: Decimal.Value, fractionDigits = 2): string {
  const decimal = asDecimal(value);
  if (roundsToZero(decimal, fractionDigits)) return formatPercent(0, fractionDigits);
  if (decimal.gt(0)) return `+${formatPercent(decimal, fractionDigits)}`;
  return formatPercent(decimal, fractionDigits);
}

/** Quantities up to six decimals, no fixed minimum. */
export function formatQuantity(value: Decimal.Value): string {
  const decimal = asDecimal(value);
  if (!decimal.isFinite()) return '—';
  const formatter = new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 6,
  });
  return formatter.format(asNumber(decimal, 6));
}

const daysFormatter = new Intl.NumberFormat('es-AR', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/** Days held as a compact whole number: 237.69 becomes "238". */
export function formatDays(value: Decimal.Value): string {
  const decimal = asDecimal(value);
  if (!decimal.isFinite()) return '—';
  return daysFormatter.format(asNumber(decimal, 0));
}

/** ISO calendar date to a stable Spanish label: "28 OCT 2026". */
export function formatDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;

  const year = match[1] ?? '';
  const month = Number(match[2]);
  const day = match[3] ?? '';
  const monthLabel = MONTHS_ES[month - 1];

  if (!monthLabel || Number(day) < 1 || Number(day) > 31) return iso;
  return `${day} ${monthLabel} ${year}`;
}

/** ISO datetime to a local Spanish date and time label. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return normalizeSpaces(
    new Intl.DateTimeFormat('es-AR', {
      dateStyle: 'short',
      timeStyle: 'short',
      hourCycle: 'h23',
    }).format(date),
  );
}

/** Local calendar date in ISO form, avoiding UTC shifts. */
export function todayIso(date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
