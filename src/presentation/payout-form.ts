/** Pure rules and copy shared by the operation and payout forms. */

import type { Currency, InstrumentType, PayoutKind } from '../domain/types';
import { formatArs, formatDate, formatUsd } from './format';

/** Kind and currency a new payout starts with, by instrument type. */
export function payoutDefaults(
  type: InstrumentType,
  quoteCurrency: Currency,
): { kind: PayoutKind; currency: Currency } {
  switch (type) {
    case 'stock_ar':
      return { kind: 'dividend', currency: 'ARS' };
    case 'cedear':
    case 'stock_us':
    case 'etf':
      return { kind: 'dividend', currency: 'USD' };
    case 'bond':
      return { kind: 'interest', currency: 'USD' };
    case 'note':
      return { kind: 'interest', currency: 'ARS' };
    default:
      return { kind: 'dividend', currency: quoteCurrency };
  }
}

/** Shown by the payout form, which has no button to fetch the MEP rate. */
export const PAYOUT_FX_MISSING = 'No hay dólar cargado para esa fecha. Ingresá el de ese día.';

/** True for sentences about money received, which the assistant cannot fill. */
export function isPayoutPhrase(phrase: string): boolean {
  const plain = phrase.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return /\b(?:cobr(?:e|o|ar|amos|aron)|dividendos?|rentas?|cupon(?:es)?|interes(?:es)?|amortiz(?:o|acion|aciones))\b/.test(
    plain,
  );
}

/** Explains which rate a blank FX field records. */
export function fxHintText(
  source: string,
  platformName: string,
  rate: string,
  date: string,
  missing = 'No hay dólar cargado para esa fecha. Ingresalo o usá el MEP.',
): string {
  const detail = [rate ? formatArs(rate) : '', date ? formatDate(date) : '']
    .filter((part) => part !== '')
    .join(', ');
  const suffix = detail === '' ? '' : ` (${detail})`;
  if (source === 'platform') return `Vacío usa el dólar de ${platformName}${suffix}.`;
  if (source === 'global') return `Vacío usa el dólar global${suffix}.`;
  return missing;
}

/** Hint under the cash checkbox. */
export function cashHintText(cashUsd: string, cashAsOf: string, date: string): string {
  const available = `Efectivo disponible: ${formatUsd(cashUsd)}.`;
  return date !== '' && date < cashAsOf
    ? `${available} Tu efectivo del ${formatDate(cashAsOf)} ya incluye operaciones anteriores.`
    : available;
}
