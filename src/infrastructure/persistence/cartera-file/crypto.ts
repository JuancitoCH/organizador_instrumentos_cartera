/**
 * WebCrypto primitives for the `.cartera` envelope.
 *
 * This module owns the cryptographic parameters and never logs secrets. The
 * envelope layer (`cartera.ts`) composes these primitives into the public API.
 */

import { CarteraError } from '../../../domain/document/errors';

export const KDF_ALGORITHM = 'PBKDF2-SHA256';
export const CIPHER_ALGORITHM = 'AES-256-GCM';
export const DEFAULT_ITERATIONS = 600_000;
export const MIN_ITERATIONS = 100_000;
export const MAX_ITERATIONS = 2_000_000;
export const KEY_LENGTH_BITS = 256;
export const SALT_BYTE_LENGTH = 16;
export const IV_BYTE_LENGTH = 12;
export const TAG_BYTE_LENGTH = 16;
export const PASSPHRASE_MIN_LENGTH = 8;
export const PASSPHRASE_MAX_LENGTH = 1_024;

const TAG_LENGTH_BITS = 128;
const TEXT_ENCODER = new TextEncoder();

function cryptoUnavailable(): CarteraError {
  return new CarteraError(
    'CRYPTO_UNAVAILABLE',
    'WebCrypto is not available in this environment.',
  );
}

function getSubtle(): SubtleCrypto {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle === undefined) {
    throw cryptoUnavailable();
  }
  return subtle;
}

/** Returns cryptographically secure random bytes for salts and IVs. */
export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoApi === undefined || typeof cryptoApi.getRandomValues !== 'function') {
    throw cryptoUnavailable();
  }
  const bytes = new Uint8Array(length);
  cryptoApi.getRandomValues(bytes);
  return bytes;
}

/**
 * Enforces the passphrase policy. The raw passphrase is used for derivation;
 * trimming only decides whether the passphrase is long enough.
 */
export function validatePassphrase(passphrase: string): void {
  if (
    passphrase.trim().length < PASSPHRASE_MIN_LENGTH ||
    passphrase.length > PASSPHRASE_MAX_LENGTH
  ) {
    throw new CarteraError(
      'PASSPHRASE_TOO_WEAK',
      `The passphrase must have at least ${PASSPHRASE_MIN_LENGTH} characters after trimming and at most ${PASSPHRASE_MAX_LENGTH} characters.`,
    );
  }
}

/** Validates a PBKDF2 iteration count against the allowed range. */
export function assertIterations(iterations: number): number {
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_ITERATIONS ||
    iterations > MAX_ITERATIONS
  ) {
    throw new CarteraError(
      'INVALID_KDF',
      `PBKDF2 iterations must be an integer between ${MIN_ITERATIONS} and ${MAX_ITERATIONS}.`,
      { iterations: String(iterations) },
    );
  }
  return iterations;
}

/** Resolves an optional iteration override to a validated count. */
export function resolveIterations(iterations?: number): number {
  return assertIterations(iterations ?? DEFAULT_ITERATIONS);
}

export interface AadParams {
  iterations: number;
  saltBase64: string;
  ivBase64: string;
}

/** Builds the exact authenticated-data string defined by the format. */
export function buildAad(params: AadParams): Uint8Array<ArrayBuffer> {
  const value = `cartera|v1|${KDF_ALGORITHM}|${params.iterations}|${params.saltBase64}|${CIPHER_ALGORITHM}|${params.ivBase64}`;
  return TEXT_ENCODER.encode(value);
}

/** Derives the 256-bit AES-GCM key with PBKDF2-HMAC-SHA256. */
export async function deriveKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  assertIterations(iterations);
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: KEY_LENGTH_BITS },
    false,
    ['encrypt', 'decrypt'],
  );
}

export interface EncryptedPayload {
  /** Ciphertext without the authentication tag. */
  payload: Uint8Array<ArrayBuffer>;
  /** 128-bit authentication tag. */
  tag: Uint8Array<ArrayBuffer>;
}

/** Encrypts and splits WebCrypto's ciphertext+tag output. */
export async function encryptPayload(
  key: CryptoKey,
  iv: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
  plaintext: Uint8Array<ArrayBuffer>,
): Promise<EncryptedPayload> {
  const subtle = getSubtle();
  const combined = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: TAG_LENGTH_BITS },
      key,
      plaintext,
    ),
  );
  const splitAt = combined.length - TAG_BYTE_LENGTH;
  return { payload: combined.slice(0, splitAt), tag: combined.slice(splitAt) };
}

/** Decrypts `payload || tag`; any failure maps to `DECRYPT_FAILED`. */
export async function decryptPayload(
  key: CryptoKey,
  iv: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
  payload: Uint8Array<ArrayBuffer>,
  tag: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const subtle = getSubtle();
  const combined = new Uint8Array(payload.length + tag.length);
  combined.set(payload, 0);
  combined.set(tag, payload.length);

  try {
    const plaintext = await subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: TAG_LENGTH_BITS },
      key,
      combined,
    );
    return new Uint8Array(plaintext);
  } catch {
    throw new CarteraError(
      'DECRYPT_FAILED',
      'Decryption failed: wrong passphrase or corrupted file.',
    );
  }
}
