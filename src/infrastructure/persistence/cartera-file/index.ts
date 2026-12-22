/**
 * Public surface of the `.cartera` storage layer.
 *
 * Phase A: document types, validation, and serialization.
 * Phase B: base64 helpers, WebCrypto primitives, and the authenticated envelope.
 * No default exports.
 */

export * from '../../../domain/document/errors';
export * from '../../../domain/document/types';
export type { CarteraDocumentV1, CarteraDocumentV2, CarteraDocumentV3, CarteraDocumentV4 } from './migrations';
export {
  platformSchema,
  instrumentSchema,
  positionSchema,
  lotSchema,
  payoutSchema,
  fxRateSchema,
  globalFxRateSchema,
  externalFlowSchema,
  snapshotPositionSchema,
  snapshotSchema,
  priceQuoteSchema,
  carteraSettingsSchema,
  carteraDocumentSchema,
  createEmptyCartera,
  validateCarteraDocument,
  touchCartera,
} from '../../../domain/document/schema';
export { parseCarteraDocument, serializeCartera, migrateCarteraDocument } from './migrations';
export * from './base64';
export * from './crypto';
export * from './cartera';
