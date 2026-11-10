/**
 * Public surface of the `.cartera` storage layer.
 *
 * Phase A: document types, validation, and serialization.
 * Phase B: base64 helpers, WebCrypto primitives, and the authenticated envelope.
 * No default exports.
 */

export * from './errors';
export * from './types';
export * from './schema';
export * from './base64';
export * from './crypto';
export * from './cartera';
