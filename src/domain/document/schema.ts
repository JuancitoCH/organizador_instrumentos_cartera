/**
 * Zod validation for current-version cartera documents. Serialization and
 * migration live in the `.cartera` file adapter.
 *
 * Every public function validates before returning, so an invalid document can
 * never cross the storage boundary. See docs/09-cartera-format.md.
 */

import Decimal from 'decimal.js';
import { z } from 'zod';
import type { core } from 'zod';
import { isIsoDate } from '../dates';
import type {
  Currency,
  ExternalFlow,
  FxRate,
  Instrument,
  InstrumentType,
  Lot,
  Payout,
  PayoutKind,
  Platform,
  Position,
  PriceQuote,
  QuoteBasis,
  Side,
  Snapshot,
  SnapshotPosition,
  UnitKind,
} from '../types';
import { CarteraError } from './errors';
import {
  CURRENT_SCHEMA_VERSION,
  type CarteraDocument,
  type CarteraSettings,
  type GlobalFxRate,
} from './types';

/**
 * Zod widens optional properties with `undefined`. That is compatible with the
 * runtime shape but conflicts with `exactOptionalPropertyTypes`, so the schema
 * annotations use this deep-widened mirror of the engine types. Any required
 * field or value-type drift still fails `npm run typecheck`.
 */
export type WidenOptionalDeep<T> = T extends (infer U)[]
  ? WidenOptionalDeep<U>[]
  : T extends object
    ? {
        [K in keyof T]: {} extends Pick<T, K>
          ? WidenOptionalDeep<T[K]> | undefined
          : WidenOptionalDeep<T[K]>;
      }
    : T;

type CarteraDocumentOutput = WidenOptionalDeep<CarteraDocument>;
type CarteraBaseOutput = WidenOptionalDeep<
  Omit<
    CarteraDocument,
    'schemaVersion' | 'valuationAsOf' | 'cashUsd' | 'prices' | 'globalFx' | 'payouts' | 'cashAsOf'
  >
>;
type CarteraPricedOutput = CarteraBaseOutput &
  WidenOptionalDeep<Pick<CarteraDocument, 'valuationAsOf' | 'prices'>>;

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;
const TIMESTAMP_PATTERN =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const TIMEZONE_OFFSET_PATTERN = /[+-](\d{2}):(\d{2})$/;

const CURRENCIES = ['ARS', 'USD'] as const satisfies readonly Currency[];
const INSTRUMENT_TYPES = [
  'cedear',
  'stock_ar',
  'stock_us',
  'bond',
  'note',
  'etf',
  'fci',
  'cash',
  'other',
] as const satisfies readonly InstrumentType[];
const UNIT_KINDS = ['unit', 'vn', 'cuotaparte', 'lamina'] as const satisfies readonly UnitKind[];
const QUOTE_BASES = [
  'per_unit',
  'per_100_vn',
  'percent_of_par',
  'per_cuotaparte',
] as const satisfies readonly QuoteBasis[];
const SIDES = ['buy', 'sell'] as const satisfies readonly Side[];
const PAYOUT_KINDS = [
  'dividend',
  'interest',
  'amortization',
] as const satisfies readonly PayoutKind[];
const FX_SOURCES = ['manual', 'mep', 'ccl'] as const satisfies readonly FxRate['source'][];
const PRICE_SOURCES = ['data912', 'argentinadatos', 'manual'] as const satisfies readonly Instrument['dataSource'][];
const DATA912_PANELS = [
  'arg_cedears',
  'arg_bonds',
  'arg_notes',
  'arg_stocks',
  'usa_adrs',
  'usa_stocks',
] as const satisfies readonly NonNullable<Instrument['data912Panel']>[];

function isIsoTimestamp(value: string): boolean {
  const match = TIMESTAMP_PATTERN.exec(value);
  if (match === null) {
    return false;
  }

  const date = match[1] ?? '';
  if (!isIsoDate(date)) {
    return false;
  }

  const hours = Number(match[2] ?? '0');
  const minutes = Number(match[3] ?? '0');
  const seconds = Number(match[4] ?? '0');
  if (hours > 23 || minutes > 59 || seconds > 59) {
    return false;
  }

  const offset = TIMEZONE_OFFSET_PATTERN.exec(value);
  if (offset !== null) {
    const offsetHours = Number(offset[1] ?? '0');
    const offsetMinutes = Number(offset[2] ?? '0');
    if (offsetHours > 23 || offsetMinutes > 59) {
      return false;
    }
  }

  return true;
}

const idSchema = z.string().min(1, 'must be a non-empty string');

const decimalStringSchema = z
  .string()
  .regex(DECIMAL_PATTERN, 'must be a plain decimal string (no exponent, hex, or whitespace)');

const positiveDecimalSchema = decimalStringSchema.refine(
  (value) => DECIMAL_PATTERN.test(value) && new Decimal(value).gt(0),
  'must be greater than 0',
);

export const nonNegativeDecimalSchema = decimalStringSchema.refine(
  (value) => DECIMAL_PATTERN.test(value) && new Decimal(value).gte(0),
  'must be greater than or equal to 0',
);

export const isoDateSchema = z
  .string()
  .refine(isIsoDate, 'must be a valid ISO date (YYYY-MM-DD)');

const isoTimestampSchema = z
  .string()
  .refine(isIsoTimestamp, 'must be a valid ISO datetime with timezone');

export const platformSchema: z.ZodType<WidenOptionalDeep<Platform>> = z.object({
  id: idSchema,
  name: z.string(),
});

export const instrumentSchema: z.ZodType<WidenOptionalDeep<Instrument>> = z.object({
  id: idSchema,
  ticker: z.string(),
  name: z.string(),
  type: z.enum(INSTRUMENT_TYPES),
  currency: z.enum(CURRENCIES),
  unitKind: z.enum(UNIT_KINDS),
  unitLabel: z.string(),
  quoteBasis: z.enum(QUOTE_BASES),
  cedearRatio: positiveDecimalSchema.optional(),
  dataSource: z.enum(PRICE_SOURCES),
  data912Panel: z.enum(DATA912_PANELS).optional(),
  data912Ticker: z.string().optional(),
  fciFund: z.string().trim().min(1).max(200).optional(),
}).superRefine((instrument, ctx) => {
  if (instrument.dataSource !== 'argentinadatos') return;
  if (instrument.type !== 'fci') {
    ctx.addIssue({ code: 'custom', path: ['dataSource'], message: 'argentinadatos prices only FCI instruments' });
  }
  if (instrument.fciFund === undefined) {
    ctx.addIssue({ code: 'custom', path: ['fciFund'], message: 'required when dataSource is argentinadatos' });
  }
  if (instrument.quoteBasis !== 'per_cuotaparte') {
    ctx.addIssue({ code: 'custom', path: ['quoteBasis'], message: 'FCI quotes are per cuotaparte' });
  }
});

export const positionSchema: z.ZodType<WidenOptionalDeep<Position>> = z.object({
  id: idSchema,
  instrumentId: idSchema,
  platformId: idSchema,
});

const lotShape = {
  id: idSchema,
  positionId: idSchema,
  side: z.enum(SIDES),
  date: isoDateSchema,
  quantity: positiveDecimalSchema,
  price: positiveDecimalSchema,
  currency: z.enum(CURRENCIES),
  fxRate: positiveDecimalSchema.optional(),
  fees: nonNegativeDecimalSchema.optional(),
  notes: z.string().optional(),
};

/** Lots of v1 to v4 files, which never carry a cash amount. */
const legacyLotSchema: z.ZodType<WidenOptionalDeep<Omit<Lot, 'cashDeltaUsd'>>> =
  z.object(lotShape);

export const lotSchema: z.ZodType<WidenOptionalDeep<Lot>> = z.object({
  ...lotShape,
  cashDeltaUsd: decimalStringSchema.optional(),
});

export const payoutSchema: z.ZodType<WidenOptionalDeep<Payout>> = z.object({
  id: idSchema,
  instrumentId: idSchema,
  platformId: idSchema,
  kind: z.enum(PAYOUT_KINDS),
  date: isoDateSchema,
  amount: positiveDecimalSchema,
  currency: z.enum(CURRENCIES),
  fxRate: positiveDecimalSchema.optional(),
  cashDeltaUsd: decimalStringSchema.optional(),
  notes: z.string().optional(),
});

export const fxRateSchema: z.ZodType<WidenOptionalDeep<FxRate>> = z.object({
  date: isoDateSchema,
  platformId: idSchema,
  arsPerUsd: positiveDecimalSchema,
  source: z.enum(FX_SOURCES),
});

export const globalFxRateSchema: z.ZodType<WidenOptionalDeep<GlobalFxRate>> = z.object({
  date: isoDateSchema,
  arsPerUsd: positiveDecimalSchema,
  source: z.enum(FX_SOURCES),
});

export const externalFlowSchema: z.ZodType<WidenOptionalDeep<ExternalFlow>> = z.object({
  id: idSchema,
  date: isoDateSchema,
  amountUsd: decimalStringSchema,
  note: z.string().optional(),
});

export const snapshotPositionSchema: z.ZodType<WidenOptionalDeep<SnapshotPosition>> = z.object({
  instrumentId: idSchema,
  platformId: idSchema,
  quantity: decimalStringSchema,
  priceNative: decimalStringSchema,
  currency: z.enum(CURRENCIES),
  valueUsd: decimalStringSchema,
  costUsd: decimalStringSchema,
  weightPct: decimalStringSchema,
  unrealizedPnlUsd: decimalStringSchema,
  daysHeld: decimalStringSchema,
  priceStale: z.boolean().optional(),
  fxStale: z.boolean().optional(),
  priceSource: z.enum(PRICE_SOURCES).optional(),
  fxSource: z.enum(FX_SOURCES).optional(),
});

export const snapshotSchema: z.ZodType<WidenOptionalDeep<Snapshot>> = z.object({
  date: isoDateSchema,
  totalValueUsd: decimalStringSchema,
  totalCostUsd: decimalStringSchema,
  realizedPnlUsd: decimalStringSchema,
  unrealizedPnlUsd: decimalStringSchema,
  twr: decimalStringSchema,
  fxByPlatform: z.record(z.string(), positiveDecimalSchema),
  positions: z.array(snapshotPositionSchema),
});

export const priceQuoteSchema: z.ZodType<WidenOptionalDeep<PriceQuote>> = z.object({
  instrumentId: idSchema,
  date: isoDateSchema,
  price: nonNegativeDecimalSchema,
  currency: z.enum(CURRENCIES),
  source: z.enum(PRICE_SOURCES),
  timestamp: isoTimestampSchema,
});

export const carteraSettingsSchema: z.ZodType<WidenOptionalDeep<CarteraSettings>> = z.object({
  locale: z.literal('es-AR'),
  displayCurrency: z.enum(['USD', 'ARS']),
  stalePriceDays: z.number().int().nonnegative(),
  theme: z.enum(['light', 'dark', 'system']),
});

function addIssue(
  ctx: core.$RefinementCtx,
  path: (string | number)[],
  message: string,
): void {
  ctx.addIssue({ code: 'custom', message, path });
}

function checkUniqueIds<T extends { id: string }>(
  ctx: core.$RefinementCtx,
  collection: string,
  items: readonly T[],
): void {
  const seen = new Set<string>();

  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      addIssue(ctx, [collection, index, 'id'], `duplicate id "${item.id}"`);
    }
    seen.add(item.id);
  });
}

function indexById<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item] as const));
}

export function checkReferentialIntegrity(
  document: CarteraBaseOutput,
  ctx: core.$RefinementCtx,
): void {
  checkUniqueIds(ctx, 'platforms', document.platforms);
  checkUniqueIds(ctx, 'instruments', document.instruments);
  checkUniqueIds(ctx, 'positions', document.positions);
  checkUniqueIds(ctx, 'lots', document.lots);
  checkUniqueIds(ctx, 'externalFlows', document.externalFlows);

  const platformIds = new Set(document.platforms.map((platform) => platform.id));
  const instrumentIds = new Set(document.instruments.map((instrument) => instrument.id));
  const positionsById = indexById(document.positions);
  const instrumentsById = indexById(document.instruments);

  const positionPairs = new Set<string>();
  document.positions.forEach((position, index) => {
    if (!instrumentIds.has(position.instrumentId)) {
      addIssue(
        ctx,
        ['positions', index, 'instrumentId'],
        `unknown instrument "${position.instrumentId}"`,
      );
    }
    if (!platformIds.has(position.platformId)) {
      addIssue(
        ctx,
        ['positions', index, 'platformId'],
        `unknown platform "${position.platformId}"`,
      );
    }

    const pair = `${position.instrumentId}\u0000${position.platformId}`;
    if (positionPairs.has(pair)) {
      addIssue(
        ctx,
        ['positions', index],
        `duplicate position for instrument "${position.instrumentId}" and platform "${position.platformId}"`,
      );
    }
    positionPairs.add(pair);
  });

  document.lots.forEach((lot, index) => {
    const position = positionsById.get(lot.positionId);
    if (position === undefined) {
      addIssue(ctx, ['lots', index, 'positionId'], `unknown position "${lot.positionId}"`);
      return;
    }

    const instrument = instrumentsById.get(position.instrumentId);
    if (instrument !== undefined && lot.currency !== instrument.currency) {
      addIssue(
        ctx,
        ['lots', index, 'currency'],
        `lot currency "${lot.currency}" does not match instrument currency "${instrument.currency}"`,
      );
    }

    if (lot.currency === 'ARS' && lot.fxRate === undefined) {
      addIssue(ctx, ['lots', index, 'fxRate'], 'fxRate is required for ARS lots');
    }
  });

  document.fxRates.forEach((fxRate, index) => {
    if (!platformIds.has(fxRate.platformId)) {
      addIssue(
        ctx,
        ['fxRates', index, 'platformId'],
        `unknown platform "${fxRate.platformId}"`,
      );
    }
  });

  const snapshotDates = new Set<string>();
  document.snapshots.forEach((snapshot, index) => {
    if (snapshotDates.has(snapshot.date)) {
      addIssue(ctx, ['snapshots', index, 'date'], `duplicate snapshot date "${snapshot.date}"`);
    }
    snapshotDates.add(snapshot.date);

    snapshot.positions.forEach((position, positionIndex) => {
      if (!instrumentIds.has(position.instrumentId)) {
        addIssue(
          ctx,
          ['snapshots', index, 'positions', positionIndex, 'instrumentId'],
          `unknown instrument "${position.instrumentId}"`,
        );
      }
      if (!platformIds.has(position.platformId)) {
        addIssue(
          ctx,
          ['snapshots', index, 'positions', positionIndex, 'platformId'],
          `unknown platform "${position.platformId}"`,
        );
      }
    });
  });
}

function checkPayouts(
  document: WidenOptionalDeep<CarteraDocument>,
  ctx: core.$RefinementCtx,
): void {
  checkUniqueIds(ctx, 'payouts', document.payouts);
  const platformIds = new Set(document.platforms.map((platform) => platform.id));
  const instrumentIds = new Set(document.instruments.map((instrument) => instrument.id));

  document.payouts.forEach((payout, index) => {
    if (!instrumentIds.has(payout.instrumentId)) {
      addIssue(ctx, ['payouts', index, 'instrumentId'], `unknown instrument "${payout.instrumentId}"`);
    }
    if (!platformIds.has(payout.platformId)) {
      addIssue(ctx, ['payouts', index, 'platformId'], `unknown platform "${payout.platformId}"`);
    }
    if (payout.currency === 'ARS' && payout.fxRate === undefined) {
      addIssue(ctx, ['payouts', index, 'fxRate'], 'fxRate is required for ARS payouts');
    }
    if (payout.currency === 'USD' && payout.fxRate !== undefined) {
      addIssue(ctx, ['payouts', index, 'fxRate'], 'fxRate is not allowed for USD payouts');
    }
  });
}

export function checkPriceQuotes(
  document: CarteraPricedOutput,
  ctx: core.$RefinementCtx,
): void {
  const instrumentsById = indexById(document.instruments);
  const seen = new Set<string>();

  document.prices.forEach((quote, index) => {
    if (seen.has(quote.instrumentId)) {
      addIssue(
        ctx,
        ['prices', index, 'instrumentId'],
        `duplicate price for instrument "${quote.instrumentId}"`,
      );
    }
    seen.add(quote.instrumentId);

    const instrument = instrumentsById.get(quote.instrumentId);
    if (instrument === undefined) {
      addIssue(
        ctx,
        ['prices', index, 'instrumentId'],
        `unknown instrument "${quote.instrumentId}"`,
      );
    } else if (quote.currency !== instrument.currency) {
      addIssue(
        ctx,
        ['prices', index, 'currency'],
        `price currency "${quote.currency}" does not match instrument currency "${instrument.currency}"`,
      );
    }

    if (quote.date > document.valuationAsOf) {
      addIssue(
        ctx,
        ['prices', index, 'date'],
        `price date "${quote.date}" is after valuation date "${document.valuationAsOf}"`,
      );
    }
  });
}

/** Kept unrefined so legacy versions compose it without extending a refined schema. */
export const carteraDocumentBaseShape = {
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  baseCurrency: z.literal('USD'),
  platforms: z.array(platformSchema),
  instruments: z.array(instrumentSchema),
  positions: z.array(positionSchema),
  lots: z.array(legacyLotSchema),
  fxRates: z.array(fxRateSchema),
  externalFlows: z.array(externalFlowSchema),
  snapshots: z.array(snapshotSchema),
  settings: carteraSettingsSchema,
};

/** Fields of v3 and v4 documents, also the base of the current one. */
export const carteraDocumentShape = {
  ...carteraDocumentBaseShape,
  valuationAsOf: isoDateSchema,
  cashUsd: nonNegativeDecimalSchema,
  prices: z.array(priceQuoteSchema),
  globalFx: globalFxRateSchema.nullable(),
};

export const carteraDocumentSchema: z.ZodType<CarteraDocumentOutput> = z
  .object({
    schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
    ...carteraDocumentShape,
    lots: z.array(lotSchema),
    payouts: z.array(payoutSchema),
    cashAsOf: isoDateSchema,
  })
  .superRefine(checkReferentialIntegrity)
  .superRefine(checkPayouts)
  .superRefine(checkPriceQuotes);

export function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length === 0 ? '(root)' : issue.path.map(String).join('.');
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

export function invalidDocument(path: string, message: string): CarteraError {
  return new CarteraError('INVALID_DOCUMENT', 'The cartera document is invalid.', {
    issues: `${path}: ${message}`,
  });
}

/** Creates a valid current document with empty collections and default settings. */
export function createEmptyCartera(
  now: string = new Date().toISOString(),
  valuationAsOf: string = now.slice(0, 10),
): CarteraDocument {
  return validateCarteraDocument({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now,
    baseCurrency: 'USD',
    valuationAsOf,
    cashUsd: '0',
    cashAsOf: valuationAsOf,
    payouts: [],
    prices: [],
    globalFx: null,
    platforms: [],
    instruments: [],
    positions: [],
    lots: [],
    fxRates: [],
    externalFlows: [],
    snapshots: [],
    settings: {
      locale: 'es-AR',
      displayCurrency: 'USD',
      stalePriceDays: 7,
      theme: 'system',
    },
  });
}

/** Validates an unknown value and returns a typed current document. */
export function validateCarteraDocument(input: unknown): CarteraDocument {
  const result = carteraDocumentSchema.safeParse(input);
  if (!result.success) {
    throw new CarteraError('INVALID_DOCUMENT', 'The cartera document is invalid.', {
      issues: formatIssues(result.error),
    });
  }

  // The schema output only differs from `CarteraDocument` by widening optional
  // properties with `undefined` for `exactOptionalPropertyTypes`; runtime shape
  // is identical.
  return result.data as CarteraDocument;
}

/** Returns a new document with `updatedAt` replaced. Never mutates the input. */
export function touchCartera(
  document: CarteraDocument,
  now: string = new Date().toISOString(),
): CarteraDocument {
  const validated = validateCarteraDocument(document);
  return validateCarteraDocument({ ...validated, updatedAt: now });
}
