/**
 * Typed errors for the `.cartera` storage layer.
 *
 * The UI translates these codes into actionable messages. The storage layer
 * never falls back silently: a malformed document, envelope, or passphrase
 * always surfaces as a `CarteraError`.
 */

export type CarteraErrorCode =
  | 'INVALID_FORMAT'
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_KDF'
  | 'INVALID_CIPHER'
  | 'INVALID_PAYLOAD'
  | 'INVALID_DOCUMENT'
  | 'PASSPHRASE_TOO_WEAK'
  | 'DECRYPT_FAILED'
  | 'CRYPTO_UNAVAILABLE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_ENCRYPTION'
  | 'WRONG_PROTECTION';

export class CarteraError extends Error {
  readonly code: CarteraErrorCode;
  readonly details: Readonly<Record<string, string>>;

  constructor(code: CarteraErrorCode, message: string, details: Record<string, string> = {}) {
    super(message);
    this.name = 'CarteraError';
    this.code = code;
    this.details = details;
  }
}

export function isCarteraError(error: unknown): error is CarteraError {
  return error instanceof CarteraError;
}
