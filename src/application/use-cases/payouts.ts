/**
 * Dividends, interest and amortizations (D27): record, edit, delete and list.
 *
 * Same contract as operations: the source document is never mutated, user input
 * failures carry the form field, and a payout never creates or changes a price
 * or an FX rate.
 */

import { isIsoDate } from '../../domain/dates';
import { payoutAmountUsd } from '../../domain/payout';
import { validateCarteraDocument } from '../../domain/document/schema';
import type { CarteraDocument } from '../../domain/document/types';
import type { Currency, InstrumentType, Payout, PayoutKind } from '../../domain/types';
import { effectiveFxFor } from '../queries/fx';
import { applyCashDelta, reverseCashDelta, toCashDelta } from './cash';
import {
  firstBuyDate,
  localToday,
  missingFxMessage,
  parseDecimalInput,
  rebuiltSnapshots,
  uniqueId,
} from './operations';

export type PayoutField =
  | 'kind'
  | 'instrument'
  | 'platform'
  | 'date'
  | 'amount'
  | 'currency'
  | 'fxRate'
  | 'cash'
  | 'payout';

export interface PayoutInput {
  kind: PayoutKind;
  instrumentId: string;
  platformId: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  /** Net amount received, in `currency`. */
  amount: string;
  currency: Currency;
  /** ARS per 1 USD, for ARS payouts. Blank uses the effective rate of the date. */
  fxRate?: string;
  /** Add the amount to the cash balance. */
  movesCash: boolean;
  notes?: string;
}

export interface PayoutOptions {
  /** ISO date treated as "today". Defaults to the local calendar date. */
  today?: string;
  /** ISO datetime used for `updatedAt`. Defaults to now. */
  now?: string;
}

export interface PayoutResult {
  document: CarteraDocument;
  payout: Payout;
}

export interface PayoutDraft {
  kind: PayoutKind;
  instrumentId: string;
  platformId: string;
  date: string;
  amount: string;
  currency: Currency;
  fxRate: string | null;
  movesCash: boolean;
  cashDeltaUsd: string | null;
  notes: string | null;
}

export interface PayoutLedgerRow {
  id: string;
  instrumentId: string;
  platformId: string;
  ticker: string;
  name: string;
  platform: string;
  kind: PayoutKind;
  date: string;
  amount: string;
  currency: Currency;
  fxRate: string | null;
  amountUsd: string;
  notes: string | null;
}

/** An instrument on a platform that can receive payouts. */
export interface PayoutCatalogEntry {
  instrumentId: string;
  platformId: string;
  ticker: string;
  name: string;
  platform: string;
  type: InstrumentType;
  /** Quote currency of the instrument. */
  currency: Currency;
  /** Earliest date a payout can have. */
  firstBuyDate: string;
}

/** Validation failure tied to the form field that must be corrected. */
export class PayoutInputError extends Error {
  readonly field: PayoutField;

  constructor(field: PayoutField, message: string) {
    super(message);
    this.name = 'PayoutInputError';
    this.field = field;
  }
}

const PAYOUT_KINDS: readonly PayoutKind[] = ['dividend', 'interest', 'amortization'];

export function applyPayout(
  source: CarteraDocument,
  input: PayoutInput,
  options: PayoutOptions = {},
): PayoutResult {
  const today = options.today ?? localToday();
  const usedIds = new Set(source.payouts.map((item) => item.id));
  const payout = buildPayout(
    source,
    input,
    today,
    uniqueId('pay', `${input.instrumentId}-${input.platformId}`, usedIds),
  );

  return {
    payout,
    document: commit(source, {
      payouts: [...source.payouts, payout],
      cashUsd: movedCash(source.cashUsd, payout),
      valuationAsOf: later(source.valuationAsOf, today),
      fromDate: payout.date,
      now: options.now,
    }),
  };
}

/** Replaces one payout, keeping its id. */
export function updatePayout(
  source: CarteraDocument,
  payoutId: string,
  input: PayoutInput,
  options: PayoutOptions = {},
): PayoutResult {
  const previous = requirePayout(source, payoutId);
  const today = options.today ?? localToday();
  const payout = buildPayout(source, input, today, previous.id);
  const reversed =
    previous.cashDeltaUsd === undefined
      ? source.cashUsd
      : reverseCashDelta(source.cashUsd, previous.cashDeltaUsd).toFixed();

  return {
    payout,
    document: commit(source, {
      payouts: source.payouts.map((item) => (item.id === previous.id ? payout : item)),
      cashUsd: movedCash(reversed, payout),
      valuationAsOf: later(source.valuationAsOf, today),
      fromDate: previous.date < payout.date ? previous.date : payout.date,
      now: options.now,
    }),
  };
}

export function deletePayout(
  source: CarteraDocument,
  payoutId: string,
  options: PayoutOptions = {},
): PayoutResult {
  const payout = requirePayout(source, payoutId);
  let cashUsd = source.cashUsd;
  if (payout.cashDeltaUsd !== undefined) {
    const balance = reverseCashDelta(cashUsd, payout.cashDeltaUsd);
    if (balance.lt(0)) {
      throw new PayoutInputError(
        'cash',
        'Al eliminar este cobro el efectivo quedaría en negativo. Actualizá primero el efectivo en la valuación.',
      );
    }
    cashUsd = balance.toFixed();
  }

  return {
    payout,
    document: commit(source, {
      payouts: source.payouts.filter((item) => item.id !== payout.id),
      cashUsd,
      valuationAsOf: source.valuationAsOf,
      fromDate: payout.date,
      now: options.now,
    }),
  };
}

/** Form values for editing one payout, or null when it no longer exists. */
export function buildPayoutDraft(
  document: CarteraDocument,
  payoutId: string,
): PayoutDraft | null {
  const payout = document.payouts.find((item) => item.id === payoutId);
  if (payout === undefined) return null;

  return {
    kind: payout.kind,
    instrumentId: payout.instrumentId,
    platformId: payout.platformId,
    date: payout.date,
    amount: payout.amount,
    currency: payout.currency,
    fxRate: payout.fxRate ?? null,
    movesCash: payout.cashDeltaUsd !== undefined,
    cashDeltaUsd: payout.cashDeltaUsd ?? null,
    notes: payout.notes ?? null,
  };
}

/** Serializable rows for the payouts ledger, newest first. */
export function buildPayoutLedger(document: CarteraDocument): PayoutLedgerRow[] {
  const instruments = new Map(document.instruments.map((item) => [item.id, item] as const));
  const platforms = new Map(document.platforms.map((item) => [item.id, item] as const));

  return document.payouts
    .map((payout, index) => ({ payout, index }))
    .sort((a, b) => {
      if (a.payout.date !== b.payout.date) return a.payout.date < b.payout.date ? 1 : -1;
      return b.index - a.index;
    })
    .map(({ payout }) => ({
      id: payout.id,
      instrumentId: payout.instrumentId,
      platformId: payout.platformId,
      ticker: instruments.get(payout.instrumentId)?.ticker ?? '?',
      name: instruments.get(payout.instrumentId)?.name ?? '',
      platform: platforms.get(payout.platformId)?.name ?? '?',
      kind: payout.kind,
      date: payout.date,
      amount: payout.amount,
      currency: payout.currency,
      fxRate: payout.fxRate ?? null,
      amountUsd: payoutAmountUsd(payout).toString(),
      notes: payout.notes ?? null,
    }));
}

/** Every (instrument, platform) pair with a purchase, for the payout form. */
export function buildPayoutCatalog(document: CarteraDocument): PayoutCatalogEntry[] {
  const instruments = new Map(document.instruments.map((item) => [item.id, item] as const));
  const platforms = new Map(document.platforms.map((item) => [item.id, item] as const));

  return document.positions.flatMap((position) => {
    const instrument = instruments.get(position.instrumentId);
    const platform = platforms.get(position.platformId);
    const date = firstBuyDate(document, position.instrumentId, position.platformId);
    if (instrument === undefined || platform === undefined || date === null) return [];

    return [
      {
        instrumentId: instrument.id,
        platformId: platform.id,
        ticker: instrument.ticker,
        name: instrument.name,
        platform: platform.name,
        type: instrument.type,
        currency: instrument.currency,
        firstBuyDate: date,
      },
    ];
  });
}

function buildPayout(
  source: CarteraDocument,
  input: PayoutInput,
  today: string,
  id: string,
): Payout {
  if (!isIsoDate(today)) {
    throw new PayoutInputError('date', 'La fecha de hoy no es válida.');
  }
  const date = input.date.trim();
  if (!isIsoDate(date)) {
    throw new PayoutInputError('date', 'Ingresá una fecha válida.');
  }
  if (date > today) {
    throw new PayoutInputError('date', 'La fecha no puede ser futura.');
  }

  const instrument = source.instruments.find((item) => item.id === input.instrumentId);
  if (instrument === undefined) {
    throw new PayoutInputError('instrument', 'No se encontró el instrumento seleccionado.');
  }
  const platform = source.platforms.find((item) => item.id === input.platformId);
  if (platform === undefined) {
    throw new PayoutInputError('platform', 'No se encontró la plataforma seleccionada.');
  }
  if (!PAYOUT_KINDS.includes(input.kind)) {
    throw new PayoutInputError('kind', 'Elegí un tipo de cobro válido.');
  }
  if (input.currency !== 'ARS' && input.currency !== 'USD') {
    throw new PayoutInputError('currency', 'Elegí una moneda válida.');
  }

  const amount = parseDecimalInput(input.amount);
  if (amount === null || amount.lte(0)) {
    throw new PayoutInputError('amount', 'El importe debe ser mayor a cero.');
  }

  const bought = firstBuyDate(source, instrument.id, platform.id);
  if (bought === null || bought > date) {
    throw new PayoutInputError(
      'date',
      `No tenías ${instrument.ticker} en ${platform.name} en esa fecha.`,
    );
  }

  const notes = input.notes?.trim() ?? '';
  const payout: Payout = {
    id,
    instrumentId: instrument.id,
    platformId: platform.id,
    kind: input.kind,
    date,
    amount: amount.toFixed(),
    currency: input.currency,
    ...(input.currency === 'ARS' ? { fxRate: resolveFx(source, input, date) } : {}),
    ...(notes === '' ? {} : { notes }),
  };
  if (input.movesCash) payout.cashDeltaUsd = toCashDelta(payoutAmountUsd(payout));

  return payout;
}

function resolveFx(source: CarteraDocument, input: PayoutInput, date: string): string {
  const typed = input.fxRate?.trim() ?? '';
  if (typed !== '') {
    const rate = parseDecimalInput(typed);
    if (rate === null || rate.lte(0)) {
      throw new PayoutInputError('fxRate', 'El FX debe ser mayor a cero.');
    }
    return rate.toFixed();
  }

  const effective = effectiveFxFor(source.fxRates, source.globalFx, date, input.platformId);
  if (effective === null) {
    throw new PayoutInputError('fxRate', missingFxMessage(source, input.platformId, date, 'del cobro'));
  }
  return effective.rate.arsPerUsd;
}

/** Balance after the payout; unchanged text when it does not move cash. */
function movedCash(cashUsd: string, payout: Payout): string {
  const balance = applyCashDelta(cashUsd, payout.cashDeltaUsd);
  if (balance.lt(0)) {
    throw new PayoutInputError(
      'cash',
      'Con este cambio el efectivo quedaría en negativo. Actualizá primero el efectivo en la valuación.',
    );
  }
  return payout.cashDeltaUsd === undefined ? cashUsd : balance.toFixed();
}

function commit(
  source: CarteraDocument,
  change: {
    payouts: Payout[];
    cashUsd: string;
    valuationAsOf: string;
    fromDate: string;
    now: string | undefined;
  },
): CarteraDocument {
  const next: CarteraDocument = {
    ...source,
    updatedAt: change.now ?? new Date().toISOString(),
    payouts: change.payouts,
    cashUsd: change.cashUsd,
    valuationAsOf: change.valuationAsOf,
  };

  return validateCarteraDocument({
    ...next,
    snapshots: rebuiltSnapshots(next, change.fromDate),
  });
}

function requirePayout(source: CarteraDocument, payoutId: string): Payout {
  const payout = source.payouts.find((item) => item.id === payoutId);
  if (payout === undefined) {
    throw new PayoutInputError('payout', 'No se encontró el cobro seleccionado.');
  }
  return payout;
}

function later(left: string, right: string): string {
  return left > right ? left : right;
}
