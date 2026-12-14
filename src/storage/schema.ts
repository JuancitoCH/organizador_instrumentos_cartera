/**
 * Zod validation, serialization, and migration for `.cartera` documents.
 *
 * Every public function validates before returning, so an invalid document can
 * never cross the storage boundary. See docs/09-cartera-format.md.
 */

import Decimal from 'decimal.js';
import { z } from 'zod';
import type { core } from 'zod';
import { isIsoDate } from '../engine/dates';
import type {
  Currency,
  ExternalFlow,
  FxRate,
  Instrument,
  InstrumentType,
  Lot,
  Platform,
  Position,
  PriceQuote,
  QuoteBasis,
  Side,
  Snapshot,
  SnapshotPosition,
  UnitKind,
} from '../engine/types';
import { CarteraError } from './errors';
import {
  CURRENT_SCHEMA_VERSION,
  type CarteraDocument,
  type CarteraDocumentV1,
  type CarteraDocumentV2,
  type CarteraDocumentV3,
  type CarteraSettings,
  type GlobalFxRate,
} from './types';

/**
 * Zod widens optional properties with `undefined`. That is compatible with the
 * runtime shape but conflicts with `exactOptionalPropertyTypes`, so the schema
 * annotations use this deep-widened mirror of the engine types. Any required
 * field or value-type drift still fails `npm run typecheck`.
 */
type WidenOptionalDeep<T> = T extends (infer U)[]
  ? WidenOptionalDeep<U>[]
  : T extends object
    ? {
        [K in keyof T]: {} extends Pick<T, K>
          ? WidenOptionalDeep<T[K]> | undefined
          : WidenOptionalDeep<T[K]>;
      }
    : T;

type CarteraDocumentOutput = WidenOptionalDeep<CarteraDocument>;
type CarteraDocumentV1Output = WidenOptionalDeep<CarteraDocumentV1>;
type CarteraDocumentV2Output = WidenOptionalDeep<CarteraDocumentV2>;
type CarteraDocumentV3Output = WidenOptionalDeep<CarteraDocumentV3>;
type CarteraBaseOutput = WidenOptionalDeep<
  Omit<
    CarteraDocument,
    'schemaVersion' | 'valuationAsOf' | 'cashUsd' | 'prices' | 'globalFx'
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

const nonNegativeDecimalSchema = decimalStringSchema.refine(
  (value) => DECIMAL_PATTERN.test(value) && new Decimal(value).gte(0),
  'must be greater than or equal to 0',
);

const isoDateSchema = z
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

export const lotSchema: z.ZodType<WidenOptionalDeep<Lot>> = z.object({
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

function checkReferentialIntegrity(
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

function checkPriceQuotes(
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

/** Kept unrefined so v1 and v2 compose it without extending a refined schema. */
const carteraDocumentBaseShape = {
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  baseCurrency: z.literal('USD'),
  platforms: z.array(platformSchema),
  instruments: z.array(instrumentSchema),
  positions: z.array(positionSchema),
  lots: z.array(lotSchema),
  fxRates: z.array(fxRateSchema),
  externalFlows: z.array(externalFlowSchema),
  snapshots: z.array(snapshotSchema),
  settings: carteraSettingsSchema,
};

const carteraDocumentV1Schema: z.ZodType<CarteraDocumentV1Output> = z
  .object({
    schemaVersion: z.literal(1),
    ...carteraDocumentBaseShape,
  })
  .superRefine(checkReferentialIntegrity);

const carteraDocumentV2Schema: z.ZodType<CarteraDocumentV2Output> = z
  .object({
    schemaVersion: z.literal(2),
    ...carteraDocumentBaseShape,
    valuationAsOf: isoDateSchema,
    cashUsd: nonNegativeDecimalSchema,
    prices: z.array(priceQuoteSchema),
  })
  .superRefine(checkReferentialIntegrity)
  .superRefine(checkPriceQuotes);

const carteraDocumentV3Shape = {
  ...carteraDocumentBaseShape,
  valuationAsOf: isoDateSchema,
  cashUsd: nonNegativeDecimalSchema,
  prices: z.array(priceQuoteSchema),
  globalFx: globalFxRateSchema.nullable(),
};

const carteraDocumentV3Schema: z.ZodType<CarteraDocumentV3Output> = z
  .object({ schemaVersion: z.literal(3), ...carteraDocumentV3Shape })
  .superRefine(checkReferentialIntegrity)
  .superRefine(checkPriceQuotes);

export const carteraDocumentSchema: z.ZodType<CarteraDocumentOutput> = z
  .object({ schemaVersion: z.literal(CURRENT_SCHEMA_VERSION), ...carteraDocumentV3Shape })
  .superRefine(checkReferentialIntegrity)
  .superRefine(checkPriceQuotes);

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length === 0 ? '(root)' : issue.path.map(String).join('.');
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

function invalidDocument(path: string, message: string): CarteraError {
  return new CarteraError('INVALID_DOCUMENT', 'The cartera document is invalid.', {
    issues: `${path}: ${message}`,
  });
}

/** Creates a valid v3 document with empty collections and default settings. */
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

/** Validates an unknown value and returns a typed v2 document. */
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

function validateCarteraDocumentV1(input: unknown): CarteraDocumentV1 {
  const result = carteraDocumentV1Schema.safeParse(input);
  if (!result.success) {
    throw new CarteraError('INVALID_DOCUMENT', 'The cartera document is invalid.', {
      issues: formatIssues(result.error),
    });
  }

  return result.data as CarteraDocumentV1;
}

function validateCarteraDocumentV3(input: unknown): CarteraDocumentV3 {
  const result = carteraDocumentV3Schema.safeParse(input);
  if (!result.success) {
    throw new CarteraError('INVALID_DOCUMENT', 'The cartera document is invalid.', {
      issues: formatIssues(result.error),
    });
  }

  return result.data as CarteraDocumentV3;
}

function validateCarteraDocumentV2(input: unknown): CarteraDocumentV2 {
  const result = carteraDocumentV2Schema.safeParse(input);
  if (!result.success) {
    throw new CarteraError('INVALID_DOCUMENT', 'The cartera document is invalid.', {
      issues: formatIssues(result.error),
    });
  }

  return result.data as CarteraDocumentV2;
}

/** Parses a JSON document and validates it. */
export function parseCarteraDocument(json: string): CarteraDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw invalidDocument('(root)', `invalid JSON: ${reason}`);
  }

  return migrateCarteraDocument(parsed);
}

/** Validates and serializes a document as compact JSON. */
export function serializeCartera(document: CarteraDocument): string {
  return JSON.stringify(validateCarteraDocument(document));
}

const MIN_SCHEMA_VERSION = 1;

/**
 * v1 -> v2 migration. Defaults never invent portfolio values: cash starts at
 * zero and prices start empty.
 */
function migrateCarteraDocumentV1ToV2(
  document: CarteraDocumentV1,
  now: string,
): CarteraDocumentV2 {
  const latestSnapshotDate = document.snapshots.reduce<string | null>(
    (latest, snapshot) => {
      if (latest === null || snapshot.date > latest) {
        return snapshot.date;
      }
      return latest;
    },
    null,
  );

  return validateCarteraDocumentV2({
    ...document,
    schemaVersion: 2,
    valuationAsOf: latestSnapshotDate ?? now.slice(0, 10),
    cashUsd: '0',
    prices: [],
  });
}

/**
 * v2 -> v3 migration. Adds an empty global FX slot; it never invents a rate.
 */
function migrateCarteraDocumentV2ToV3(document: CarteraDocumentV2): CarteraDocumentV3 {
  return validateCarteraDocumentV3({
    ...document,
    schemaVersion: 3,
    globalFx: null,
  });
}

/** v3 -> v4 migration. The shape is unchanged; only the version moves. */
function migrateCarteraDocumentV3ToV4(document: CarteraDocumentV3): CarteraDocument {
  return validateCarteraDocument({ ...document, schemaVersion: 4 });
}

/**
 * Single migration entry point. v1 documents migrate to v2 and then v3; v2
 * documents migrate to v3. The input is never mutated.
 */
export function migrateCarteraDocument(
  input: unknown,
  now: string = new Date().toISOString(),
): CarteraDocument {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalidDocument('(root)', 'expected an object');
  }

  const version = (input as { schemaVersion?: unknown }).schemaVersion;
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < MIN_SCHEMA_VERSION
  ) {
    throw invalidDocument(
      'schemaVersion',
      `expected integer ${MIN_SCHEMA_VERSION} or ${CURRENT_SCHEMA_VERSION}`,
    );
  }

  if (version > CURRENT_SCHEMA_VERSION) {
    throw new CarteraError(
      'UNSUPPORTED_VERSION',
      `Unsupported cartera schema version: ${version}.`,
      {
        schemaVersion: String(version),
        supportedVersion: String(CURRENT_SCHEMA_VERSION),
      },
    );
  }

  if (version === 1) {
    return migrateCarteraDocumentV3ToV4(
      migrateCarteraDocumentV2ToV3(
        migrateCarteraDocumentV1ToV2(validateCarteraDocumentV1(input), now),
      ),
    );
  }

  if (version === 2) {
    return migrateCarteraDocumentV3ToV4(
      migrateCarteraDocumentV2ToV3(validateCarteraDocumentV2(input)),
    );
  }

  if (version === 3) {
    return migrateCarteraDocumentV3ToV4(validateCarteraDocumentV3(input));
  }

  return validateCarteraDocument(input);
}

/** Returns a new document with `updatedAt` replaced. Never mutates the input. */
export function touchCartera(
  document: CarteraDocument,
  now: string = new Date().toISOString(),
): CarteraDocument {
  const validated = validateCarteraDocument(document);
  return validateCarteraDocument({ ...validated, updatedAt: now });
}
