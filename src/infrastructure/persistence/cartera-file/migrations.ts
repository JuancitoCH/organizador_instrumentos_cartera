/**
 * Legacy document versions, migration to the current version, and JSON
 * parsing/serialization of the `.cartera` payload. See docs/09-cartera-format.md.
 */

import { z } from 'zod';
import { CarteraError } from '../../../domain/document/errors';
import {
  carteraDocumentBaseShape,
  carteraDocumentShape,
  checkPriceQuotes,
  checkReferentialIntegrity,
  formatIssues,
  invalidDocument,
  isoDateSchema,
  nonNegativeDecimalSchema,
  priceQuoteSchema,
  validateCarteraDocument,
  type WidenOptionalDeep,
} from '../../../domain/document/schema';
import {
  CURRENT_SCHEMA_VERSION,
  type CarteraDocument,
  type CarteraDocumentBase,
} from '../../../domain/document/types';
import type { PriceQuote } from '../../../domain/types';

/** v1 document shape. Kept only for migration typing. */
export interface CarteraDocumentV1 extends CarteraDocumentBase {
  schemaVersion: 1;
}

/** v2 document shape. Kept only for migration typing. */
export interface CarteraDocumentV2 extends CarteraDocumentBase {
  schemaVersion: 2;
  /** Valuation date for `cashUsd` and `prices`. ISO date (YYYY-MM-DD). */
  valuationAsOf: string;
  /** Cash balance in USD. Non-negative decimal string. */
  cashUsd: string;
  /** One current valuation quote per instrument. */
  prices: PriceQuote[];
}

/** v4 document shape. Kept only for migration typing. */
export interface CarteraDocumentV4
  extends Omit<CarteraDocument, 'schemaVersion' | 'payouts' | 'cashAsOf'> {
  schemaVersion: 4;
}

/** v3 document shape. Same fields as v4; kept only for migration typing. */
export interface CarteraDocumentV3 extends Omit<CarteraDocumentV4, 'schemaVersion'> {
  schemaVersion: 3;
}

type CarteraDocumentV1Output = WidenOptionalDeep<CarteraDocumentV1>;
type CarteraDocumentV2Output = WidenOptionalDeep<CarteraDocumentV2>;
type CarteraDocumentV3Output = WidenOptionalDeep<CarteraDocumentV3>;
type CarteraDocumentV4Output = WidenOptionalDeep<CarteraDocumentV4>;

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

const carteraDocumentV3Schema: z.ZodType<CarteraDocumentV3Output> = z
  .object({ schemaVersion: z.literal(3), ...carteraDocumentShape })
  .superRefine(checkReferentialIntegrity)
  .superRefine(checkPriceQuotes);

const carteraDocumentV4Schema: z.ZodType<CarteraDocumentV4Output> = z
  .object({ schemaVersion: z.literal(4), ...carteraDocumentShape })
  .superRefine(checkReferentialIntegrity)
  .superRefine(checkPriceQuotes);

function validateCarteraDocumentV4(input: unknown): CarteraDocumentV4 {
  const result = carteraDocumentV4Schema.safeParse(input);
  if (!result.success) {
    throw new CarteraError('INVALID_DOCUMENT', 'The cartera document is invalid.', {
      issues: formatIssues(result.error),
    });
  }

  return result.data as CarteraDocumentV4;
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
function migrateCarteraDocumentV3ToV4(document: CarteraDocumentV3): CarteraDocumentV4 {
  return validateCarteraDocumentV4({ ...document, schemaVersion: 4 });
}

/** v4 -> v5 migration. No payouts, and the balance counts as typed at the valuation. */
function migrateCarteraDocumentV4ToV5(document: CarteraDocumentV4): CarteraDocument {
  return validateCarteraDocument({
    ...document,
    schemaVersion: 5,
    payouts: [],
    cashAsOf: document.valuationAsOf,
  });
}

/**
 * Single migration entry point. Every older version is chained up to the
 * current one. The input is never mutated.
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

  if (version === CURRENT_SCHEMA_VERSION) {
    return validateCarteraDocument(input);
  }

  let v3: CarteraDocumentV3 | null = null;
  if (version === 1) {
    v3 = migrateCarteraDocumentV2ToV3(
      migrateCarteraDocumentV1ToV2(validateCarteraDocumentV1(input), now),
    );
  } else if (version === 2) {
    v3 = migrateCarteraDocumentV2ToV3(validateCarteraDocumentV2(input));
  } else if (version === 3) {
    v3 = validateCarteraDocumentV3(input);
  }

  return migrateCarteraDocumentV4ToV5(
    v3 === null ? validateCarteraDocumentV4(input) : migrateCarteraDocumentV3ToV4(v3),
  );
}
