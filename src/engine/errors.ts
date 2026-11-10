/**
 * Typed engine errors.
 *
 * The UI is responsible for translating these codes into actionable messages.
 * The engine never falls back silently.
 */

export type EngineErrorCode =
  | 'INVALID_DECIMAL'
  | 'INVALID_QUANTITY'
  | 'INVALID_PRICE'
  | 'INVALID_FX'
  | 'INVALID_FEE'
  | 'INVALID_CURRENCY'
  | 'INVALID_DATE'
  | 'INVALID_SIDE'
  | 'INVALID_QUOTE_BASIS'
  | 'OVERSELL'
  | 'NEGATIVE_COST'
  | 'MIXED_LOTS'
  | 'DUPLICATE_POSITION'
  | 'DUPLICATE_SNAPSHOT'
  | 'INVALID_SNAPSHOT_ORDER'
  | 'MISSING_PRICE'
  | 'MISSING_FX'
  | 'INVALID_TWR_BASE'
  | 'INCOMPLETE_SNAPSHOT';

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  readonly details: Readonly<Record<string, string>>;

  constructor(code: EngineErrorCode, message: string, details: Record<string, string> = {}) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.details = details;
  }
}

export function isEngineError(error: unknown): error is EngineError {
  return error instanceof EngineError;
}
