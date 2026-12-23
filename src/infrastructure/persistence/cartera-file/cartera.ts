/**
 * Authenticated `.cartera` envelope: encrypt and decrypt a validated document.
 *
 * The envelope is plaintext JSON. The header is bound to the ciphertext with
 * AES-GCM additional authenticated data, so any header change fails decryption.
 * Secrets never leave this module and are never logged.
 */

import { base64ToBytes, bytesToBase64 } from './base64';
import {
  assertIterations,
  buildAad,
  CIPHER_ALGORITHM,
  decryptPayload,
  deriveKey,
  encryptPayload,
  IV_BYTE_LENGTH,
  KDF_ALGORITHM,
  randomBytes,
  resolveIterations,
  SALT_BYTE_LENGTH,
  TAG_BYTE_LENGTH,
  validatePassphrase,
} from './crypto';
import { CarteraError, isCarteraError } from '../../../domain/document/errors';
import { validateCarteraDocument } from '../../../domain/document/schema';
import { parseCarteraDocument, serializeCartera } from './migrations';
import type { CarteraDocument } from '../../../domain/document/types';

export const CARTERA_FORMAT = 'cartera';
export const CARTERA_ENVELOPE_VERSION = 1;
export const PLAIN_ENVELOPE_VERSION = 2;
export const MAX_PLAINTEXT_BYTES = 50 * 1024 * 1024;
export const MAX_ENVELOPE_BYTES = 50 * 1024 * 1024;

const CIPHER_ENCRYPTION = 'aes-256-gcm';
const PLAIN_ENCRYPTION = 'none';

export type CarteraProtection = 'encrypted' | 'none';

/** Unencrypted envelope: the document is embedded as a JSON object. */
export interface PlainCarteraEnvelope {
  format: typeof CARTERA_FORMAT;
  version: typeof CARTERA_ENVELOPE_VERSION;
  encryption: typeof PLAIN_ENCRYPTION;
  document: unknown;
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export interface EncryptOptions {
  passphrase: string;
  iterations?: number;
}

export interface CarteraEnvelope {
  format: typeof CARTERA_FORMAT;
  version: typeof CARTERA_ENVELOPE_VERSION;
  kdf: {
    algorithm: typeof KDF_ALGORITHM;
    iterations: number;
    salt: string;
  };
  cipher: {
    algorithm: typeof CIPHER_ALGORITHM;
    iv: string;
    tag: string;
  };
  payload: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidFormat(message: string): CarteraError {
  return new CarteraError('INVALID_FORMAT', message);
}

function assertEnvelopeSize(fileText: string): void {
  if (TEXT_ENCODER.encode(fileText).byteLength > MAX_ENVELOPE_BYTES) {
    throw new CarteraError(
      'FILE_TOO_LARGE',
      `The cartera file exceeds the ${MAX_ENVELOPE_BYTES} byte envelope limit.`,
    );
  }
}

/** Parses the common envelope header and returns the record plus its protection kind. */
function parseHeader(fileText: string): {
  record: Record<string, unknown>;
  protection: CarteraProtection;
} {
  assertEnvelopeSize(fileText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    throw invalidFormat('The cartera file is not valid JSON.');
  }

  if (!isRecord(parsed)) {
    throw invalidFormat('The cartera file must contain a JSON object.');
  }
  if (parsed.format !== CARTERA_FORMAT) {
    throw invalidFormat('The file is not a cartera file.');
  }

  const version = parsed.version;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw invalidFormat('The cartera envelope version is missing or invalid.');
  }
  const encryption = parsed.encryption;
  if (version === PLAIN_ENVELOPE_VERSION) {
    if (encryption === PLAIN_ENCRYPTION) {
      return { record: parsed, protection: 'none' };
    }
    throw new CarteraError(
      'UNSUPPORTED_ENCRYPTION',
      'The cartera file uses an unsupported protection mode.',
    );
  }
  if (version !== CARTERA_ENVELOPE_VERSION) {
    throw new CarteraError(
      'UNSUPPORTED_VERSION',
      `Unsupported cartera envelope version: ${version}.`,
      { version: String(version), supportedVersion: String(PLAIN_ENVELOPE_VERSION) },
    );
  }

  if (encryption === undefined || encryption === CIPHER_ENCRYPTION) {
    return { record: parsed, protection: 'encrypted' };
  }
  // Version 1 with "none" was written by early builds of the unprotected format.
  if (encryption === PLAIN_ENCRYPTION) {
    return { record: parsed, protection: 'none' };
  }
  throw new CarteraError(
    'UNSUPPORTED_ENCRYPTION',
    'The cartera file uses an unsupported protection mode.',
  );
}

function parseEnvelope(fileText: string): CarteraEnvelope {
  const { record: parsed, protection } = parseHeader(fileText);
  if (protection !== 'encrypted') {
    throw new CarteraError(
      'WRONG_PROTECTION',
      'The cartera file is not encrypted; open it without a passphrase.',
    );
  }

  if (!isRecord(parsed.kdf) || parsed.kdf.algorithm !== KDF_ALGORITHM) {
    throw new CarteraError('INVALID_KDF', 'The envelope KDF algorithm is not supported.');
  }
  const iterations = parsed.kdf.iterations;
  if (typeof iterations !== 'number') {
    throw new CarteraError('INVALID_KDF', 'The envelope PBKDF2 iteration count is invalid.');
  }
  assertIterations(iterations);

  if (!isRecord(parsed.cipher) || parsed.cipher.algorithm !== CIPHER_ALGORITHM) {
    throw new CarteraError('INVALID_CIPHER', 'The envelope cipher algorithm is not supported.');
  }

  const { salt } = parsed.kdf;
  const { iv, tag } = parsed.cipher;
  if (
    typeof salt !== 'string' ||
    typeof iv !== 'string' ||
    typeof tag !== 'string' ||
    typeof parsed.payload !== 'string'
  ) {
    throw new CarteraError('INVALID_PAYLOAD', 'The envelope is missing base64 fields.');
  }

  return {
    format: CARTERA_FORMAT,
    version: CARTERA_ENVELOPE_VERSION,
    kdf: { algorithm: KDF_ALGORITHM, iterations, salt },
    cipher: { algorithm: CIPHER_ALGORITHM, iv, tag },
    payload: parsed.payload,
  };
}

function decodeField(
  value: string,
  field: string,
  expectedLength?: number,
): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = base64ToBytes(value);
  } catch {
    throw new CarteraError('INVALID_PAYLOAD', `The envelope ${field} is not valid base64.`);
  }
  if (expectedLength !== undefined && bytes.byteLength !== expectedLength) {
    throw new CarteraError(
      'INVALID_PAYLOAD',
      `The envelope ${field} must decode to ${expectedLength} bytes.`,
    );
  }
  return bytes;
}

/** Encrypts a validated document into the authenticated envelope JSON. */
export async function encryptCartera(
  document: CarteraDocument,
  options: EncryptOptions,
): Promise<string> {
  const validated = validateCarteraDocument(document);
  validatePassphrase(options.passphrase);
  const iterations = resolveIterations(options.iterations);

  const plaintext = TEXT_ENCODER.encode(serializeCartera(validated));
  if (plaintext.byteLength > MAX_PLAINTEXT_BYTES) {
    throw new CarteraError(
      'FILE_TOO_LARGE',
      `The cartera document exceeds the ${MAX_PLAINTEXT_BYTES} byte plaintext limit.`,
      { byteLength: String(plaintext.byteLength) },
    );
  }

  const salt = randomBytes(SALT_BYTE_LENGTH);
  const iv = randomBytes(IV_BYTE_LENGTH);
  const saltBase64 = bytesToBase64(salt);
  const ivBase64 = bytesToBase64(iv);
  const aad = buildAad({ iterations, saltBase64, ivBase64 });
  const key = await deriveKey(options.passphrase, salt, iterations);
  const { payload, tag } = await encryptPayload(key, iv, aad, plaintext);

  const envelope: CarteraEnvelope = {
    format: CARTERA_FORMAT,
    version: CARTERA_ENVELOPE_VERSION,
    kdf: { algorithm: KDF_ALGORITHM, iterations, salt: saltBase64 },
    cipher: { algorithm: CIPHER_ALGORITHM, iv: ivBase64, tag: bytesToBase64(tag) },
    payload: bytesToBase64(payload),
  };
  return JSON.stringify(envelope);
}

/** Decrypts and validates a `.cartera` envelope. */
export async function decryptCartera(
  fileText: string,
  passphrase: string,
): Promise<CarteraDocument> {
  const envelope = parseEnvelope(fileText);
  const salt = decodeField(envelope.kdf.salt, 'salt', SALT_BYTE_LENGTH);
  const iv = decodeField(envelope.cipher.iv, 'iv', IV_BYTE_LENGTH);
  const tag = decodeField(envelope.cipher.tag, 'tag', TAG_BYTE_LENGTH);
  const payload = decodeField(envelope.payload, 'payload');
  const aad = buildAad({
    iterations: envelope.kdf.iterations,
    saltBase64: envelope.kdf.salt,
    ivBase64: envelope.cipher.iv,
  });

  let plaintext: Uint8Array<ArrayBuffer>;
  try {
    const key = await deriveKey(passphrase, salt, envelope.kdf.iterations);
    plaintext = await decryptPayload(key, iv, aad, payload, tag);
  } catch (error) {
    if (isCarteraError(error)) {
      throw error;
    }
    throw new CarteraError(
      'DECRYPT_FAILED',
      'Decryption failed: wrong passphrase or corrupted file.',
    );
  }

  return parseCarteraDocument(TEXT_DECODER.decode(plaintext));
}

/** Tells whether a `.cartera` file is encrypted or stored in the clear. */
export function carteraProtection(fileText: string): CarteraProtection {
  return parseHeader(fileText).protection;
}

/** Serializes a validated document into the unencrypted envelope JSON. */
export function serializePlainCartera(document: CarteraDocument): string {
  const validated = validateCarteraDocument(document);
  // The canonical serializer keeps money as strings; embed its output as an object.
  const canonical = serializeCartera(validated);
  const byteLength = TEXT_ENCODER.encode(canonical).byteLength;
  if (byteLength > MAX_PLAINTEXT_BYTES) {
    throw new CarteraError(
      'FILE_TOO_LARGE',
      `The cartera document exceeds the ${MAX_PLAINTEXT_BYTES} byte plaintext limit.`,
      { byteLength: String(byteLength) },
    );
  }
  return `{"format":"${CARTERA_FORMAT}","version":${PLAIN_ENVELOPE_VERSION},"encryption":"${PLAIN_ENCRYPTION}","document":${canonical}}`;
}

/** Validates and migrates the document inside an unencrypted envelope. */
export function parsePlainCartera(fileText: string): CarteraDocument {
  const { record, protection } = parseHeader(fileText);
  if (protection !== 'none') {
    throw new CarteraError(
      'WRONG_PROTECTION',
      'The cartera file is encrypted; a passphrase is required.',
    );
  }
  if (!isRecord(record.document)) {
    throw new CarteraError('INVALID_PAYLOAD', 'The plain envelope is missing its document.');
  }
  return parseCarteraDocument(JSON.stringify(record.document));
}
