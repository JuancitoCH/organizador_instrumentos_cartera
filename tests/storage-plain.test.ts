import { TEST_PASSPHRASE, WRONG_TEST_PASSPHRASE } from './support/passphrase';
import { describe, expect, it } from 'vitest';
import {
  CarteraError,
  MAX_ENVELOPE_BYTES,
  carteraProtection,
  createEmptyCartera,
  decryptCartera,
  encryptCartera,
  parsePlainCartera,
  serializePlainCartera,
  type CarteraDocument,
} from '../src/infrastructure/persistence/cartera-file';

const NOW = '2026-10-28T12:00:00.000Z';

function makeDocument(): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.platforms.push({ id: 'plat-1', name: 'Broker' });
  return document;
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof CarteraError ? error.code : 'OTHER';
  }
  return undefined;
}

describe('plain .cartera envelope', () => {
  it('round-trips a document and keeps the envelope shape', () => {
    const document = makeDocument();
    const text = serializePlainCartera(document);
    const parsed = JSON.parse(text) as Record<string, unknown>;

    expect(parsed.format).toBe('cartera');
    expect(parsed.version).toBe(2);
    expect(parsed.encryption).toBe('none');
    expect(typeof parsed.document).toBe('object');
    expect(parsePlainCartera(text)).toEqual(document);
    expect(carteraProtection(text)).toBe('none');
  });

  it('migrates an older document inside a plain envelope', () => {
    const v3 = { ...makeDocument(), schemaVersion: 3 };
    const text = JSON.stringify({
      format: 'cartera',
      version: 2,
      encryption: 'none',
      document: v3,
    });
    expect(parsePlainCartera(text).schemaVersion).toBe(4);
  });

  it('rejects an invalid document', () => {
    const text = JSON.stringify({
      format: 'cartera',
      version: 2,
      encryption: 'none',
      document: { schemaVersion: 4 },
    });
    expect(codeOf(() => parsePlainCartera(text))).toBe('INVALID_DOCUMENT');
    const missing = JSON.stringify({ format: 'cartera', version: 2, encryption: 'none' });
    expect(codeOf(() => parsePlainCartera(missing))).toBe('INVALID_PAYLOAD');
  });

  it('rejects unknown encryption values and wrong envelope kinds', async () => {
    const odd = JSON.stringify({ format: 'cartera', version: 1, encryption: 'rot13' });
    expect(codeOf(() => carteraProtection(odd))).toBe('UNSUPPORTED_ENCRYPTION');
    const oddV2 = JSON.stringify({ format: 'cartera', version: 2, encryption: 'aes-256-gcm' });
    expect(codeOf(() => carteraProtection(oddV2))).toBe('UNSUPPORTED_ENCRYPTION');

    const plain = serializePlainCartera(makeDocument());
    await expect(decryptCartera(plain, WRONG_TEST_PASSPHRASE)).rejects.toMatchObject({
      code: 'WRONG_PROTECTION',
    });

    const encrypted = await encryptCartera(makeDocument(), {
      passphrase: TEST_PASSPHRASE,
      iterations: 100_000,
    });
    expect(codeOf(() => parsePlainCartera(encrypted))).toBe('WRONG_PROTECTION');
  });

  it('reports protection for both kinds and rejects garbage', async () => {
    const encrypted = await encryptCartera(makeDocument(), {
      passphrase: TEST_PASSPHRASE,
      iterations: 100_000,
    });
    expect(carteraProtection(encrypted)).toBe('encrypted');
    expect(codeOf(() => carteraProtection('not json'))).toBe('INVALID_FORMAT');
    expect(codeOf(() => carteraProtection('{"format":"other","version":1}'))).toBe(
      'INVALID_FORMAT',
    );
    expect(codeOf(() => carteraProtection('{"format":"cartera","version":9}'))).toBe(
      'UNSUPPORTED_VERSION',
    );
  });

  it('still accepts version 1 plain files from early builds', () => {
    const text = JSON.stringify({
      format: 'cartera',
      version: 1,
      encryption: 'none',
      document: makeDocument(),
    });
    expect(carteraProtection(text)).toBe('none');
    expect(parsePlainCartera(text)).toEqual(makeDocument());
  });

  it('enforces size limits', () => {
    const huge = ' '.repeat(MAX_ENVELOPE_BYTES + 1);
    expect(codeOf(() => carteraProtection(huge))).toBe('FILE_TOO_LARGE');
    expect(codeOf(() => parsePlainCartera(huge))).toBe('FILE_TOO_LARGE');
  });

  it('refuses to serialize an invalid document', () => {
    expect(() => serializePlainCartera({} as CarteraDocument)).toThrow();
  });
});
