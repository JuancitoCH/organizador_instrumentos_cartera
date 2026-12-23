import { TEST_PASSPHRASE } from './support/passphrase';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CIPHER_ALGORITHM,
  CarteraError,
  IV_BYTE_LENGTH,
  KDF_ALGORITHM,
  SALT_BYTE_LENGTH,
  base64ToBytes,
  buildAad,
  bytesToBase64,
  createEmptyCartera,
  decryptCartera,
  deriveKey,
  encryptCartera,
  encryptPayload,
  randomBytes,
  type CarteraDocument,
  type CarteraErrorCode,
} from '../src/infrastructure/persistence/cartera-file';

const NOW = '2026-10-28T12:00:00.000Z';
const PASSPHRASE = TEST_PASSPHRASE;
const ITERATIONS = 100_000;

interface EnvelopeJson {
  format: string;
  version: number;
  kdf: { algorithm: string; iterations: number; salt: string };
  cipher: { algorithm: string; iv: string; tag: string };
  payload: string;
}

function makeDocument(lotCount = 1): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.platforms.push({ id: 'plat-1', name: 'Broker' });
  document.instruments.push({
    id: 'inst-1',
    ticker: 'AAPL',
    name: 'Apple Inc.',
    type: 'stock_us',
    currency: 'USD',
    unitKind: 'unit',
    unitLabel: 'units',
    quoteBasis: 'per_unit',
    dataSource: 'manual',
  });
  document.positions.push({ id: 'pos-1', instrumentId: 'inst-1', platformId: 'plat-1' });
  for (let index = 0; index < lotCount; index += 1) {
    document.lots.push({
      id: `lot-${index}`,
      positionId: 'pos-1',
      side: 'buy',
      date: '2026-01-02',
      quantity: '1',
      price: '100',
      currency: 'USD',
    });
  }
  return document;
}

async function encrypt(document: CarteraDocument = makeDocument()): Promise<string> {
  return encryptCartera(document, { passphrase: PASSPHRASE, iterations: ITERATIONS });
}

/** Builds an envelope around arbitrary plaintext to simulate files from older builds. */
async function encryptRaw(plaintext: string): Promise<string> {
  const salt = randomBytes(SALT_BYTE_LENGTH);
  const iv = randomBytes(IV_BYTE_LENGTH);
  const saltBase64 = bytesToBase64(salt);
  const ivBase64 = bytesToBase64(iv);
  const aad = buildAad({ iterations: ITERATIONS, saltBase64, ivBase64 });
  const key = await deriveKey(PASSPHRASE, salt, ITERATIONS);
  const { payload, tag } = await encryptPayload(
    key,
    iv,
    aad,
    new TextEncoder().encode(plaintext),
  );

  return JSON.stringify({
    format: 'cartera',
    version: 1,
    kdf: { algorithm: KDF_ALGORITHM, iterations: ITERATIONS, salt: saltBase64 },
    cipher: { algorithm: CIPHER_ALGORITHM, iv: ivBase64, tag: bytesToBase64(tag) },
    payload: bytesToBase64(payload),
  });
}

function envelopeOf(fileText: string): EnvelopeJson {
  return JSON.parse(fileText) as EnvelopeJson;
}

function flipBase64(value: string): string {
  const bytes = base64ToBytes(value);
  bytes[0] = ((bytes[0] ?? 0) + 1) % 256;
  return bytesToBase64(bytes);
}

async function expectCode(
  promise: Promise<unknown>,
  code: CarteraErrorCode,
): Promise<CarteraError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CarteraError);
    const carteraError = error as CarteraError;
    expect(carteraError.code).toBe(code);
    return carteraError;
  }
  throw new Error(`Expected CarteraError(${code}).`);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('base64', () => {
  it('round-trips a large payload without stack overflow', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => index % 256);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });

  it('throws on invalid base64', () => {
    expect(() => base64ToBytes('%%%')).toThrow();
  });
});

describe('encryptCartera / decryptCartera', () => {
  it('round-trips a document (acceptance 13)', async () => {
    const document = makeDocument();
    await expect(decryptCartera(await encrypt(document), PASSPHRASE)).resolves.toEqual(document);
  });

  it('decrypts a v1 plaintext and migrates it to v3', async () => {
    const source = makeDocument();
    const record = JSON.parse(JSON.stringify(source)) as Record<string, unknown>;
    record.schemaVersion = 1;
    delete record.valuationAsOf;
    delete record.cashUsd;
    delete record.prices;
    record.snapshots = [
      {
        date: '2026-01-03',
        totalValueUsd: '100',
        totalCostUsd: '90',
        realizedPnlUsd: '0',
        unrealizedPnlUsd: '10',
        twr: '0',
        fxByPlatform: {},
        positions: [],
      },
    ];

    const fileText = await encryptRaw(JSON.stringify(record));
    const decrypted = await decryptCartera(fileText, PASSPHRASE);

    expect(decrypted.schemaVersion).toBe(5);
    expect(decrypted.globalFx).toBeNull();
    expect(decrypted.platforms).toEqual(source.platforms);
    expect(decrypted.instruments).toEqual(source.instruments);
    expect(decrypted.positions).toEqual(source.positions);
    expect(decrypted.lots).toEqual(source.lots);
    expect(decrypted.cashUsd).toBe('0');
    expect(decrypted.prices).toEqual([]);
    expect(decrypted.valuationAsOf).toBe('2026-01-03');
  });

  it('round-trips with the default 600,000 iterations', async () => {
    const document = makeDocument();
    const fileText = await encryptCartera(document, { passphrase: PASSPHRASE });

    expect(envelopeOf(fileText).kdf.iterations).toBe(600_000);
    await expect(decryptCartera(fileText, PASSPHRASE)).resolves.toEqual(document);
  });

  it('produces different salt, IV, and payload for the same document (acceptance 21)', async () => {
    const first = envelopeOf(await encrypt());
    const second = envelopeOf(await encrypt());

    expect(first.kdf.salt).not.toBe(second.kdf.salt);
    expect(first.cipher.iv).not.toBe(second.cipher.iv);
    expect(first.payload).not.toBe(second.payload);
  });

  it('round-trips a 1,000-lot document (acceptance 22)', async () => {
    const document = makeDocument(1_000);
    await expect(decryptCartera(await encrypt(document), PASSPHRASE)).resolves.toEqual(document);
  });

  it('rejects a wrong passphrase with DECRYPT_FAILED (acceptance 14)', async () => {
    const fileText = await encrypt();
    await expectCode(decryptCartera(fileText, 'wrong horse battery staple'), 'DECRYPT_FAILED');
  });

  it('rejects a tampered payload with DECRYPT_FAILED (acceptance 15)', async () => {
    const envelope = envelopeOf(await encrypt());
    envelope.payload = flipBase64(envelope.payload);
    await expectCode(decryptCartera(JSON.stringify(envelope), PASSPHRASE), 'DECRYPT_FAILED');
  });

  it('rejects a tampered tag with DECRYPT_FAILED', async () => {
    const envelope = envelopeOf(await encrypt());
    envelope.cipher.tag = flipBase64(envelope.cipher.tag);
    await expectCode(decryptCartera(JSON.stringify(envelope), PASSPHRASE), 'DECRYPT_FAILED');
  });

  it('rejects tampered iterations within range with DECRYPT_FAILED (acceptance 16)', async () => {
    const envelope = envelopeOf(await encrypt());
    envelope.kdf.iterations += 1;
    await expectCode(decryptCartera(JSON.stringify(envelope), PASSPHRASE), 'DECRYPT_FAILED');
  });

  it('rejects a tampered salt with DECRYPT_FAILED (acceptance 17)', async () => {
    const envelope = envelopeOf(await encrypt());
    envelope.kdf.salt = flipBase64(envelope.kdf.salt);
    await expectCode(decryptCartera(JSON.stringify(envelope), PASSPHRASE), 'DECRYPT_FAILED');
  });

  it('rejects a tampered IV with DECRYPT_FAILED (acceptance 17)', async () => {
    const envelope = envelopeOf(await encrypt());
    envelope.cipher.iv = flipBase64(envelope.cipher.iv);
    await expectCode(decryptCartera(JSON.stringify(envelope), PASSPHRASE), 'DECRYPT_FAILED');
  });

  it('rejects an unsupported envelope version (acceptance 18)', async () => {
    const envelope = envelopeOf(await encrypt());
    envelope.version = 3;
    await expectCode(decryptCartera(JSON.stringify(envelope), PASSPHRASE), 'UNSUPPORTED_VERSION');
  });

  it('rejects an invalid format (acceptance 19)', async () => {
    const envelope = envelopeOf(await encrypt());
    envelope.format = 'not-cartera';
    await expectCode(decryptCartera(JSON.stringify(envelope), PASSPHRASE), 'INVALID_FORMAT');
  });

  it('rejects malformed envelope JSON and a missing version', async () => {
    await expectCode(decryptCartera('{not json', PASSPHRASE), 'INVALID_FORMAT');

    const envelope = envelopeOf(await encrypt()) as Partial<EnvelopeJson>;
    delete envelope.version;
    await expectCode(decryptCartera(JSON.stringify(envelope), PASSPHRASE), 'INVALID_FORMAT');
  });

  it('rejects invalid KDF and cipher headers', async () => {
    const badKdf = envelopeOf(await encrypt());
    badKdf.kdf.algorithm = 'scrypt';
    await expectCode(decryptCartera(JSON.stringify(badKdf), PASSPHRASE), 'INVALID_KDF');

    const outOfRange = envelopeOf(await encrypt());
    outOfRange.kdf.iterations = 99_999;
    await expectCode(decryptCartera(JSON.stringify(outOfRange), PASSPHRASE), 'INVALID_KDF');

    const badCipher = envelopeOf(await encrypt());
    badCipher.cipher.algorithm = 'AES-128-GCM';
    await expectCode(decryptCartera(JSON.stringify(badCipher), PASSPHRASE), 'INVALID_CIPHER');
  });

  it('enforces the PBKDF2 iteration bounds on encryption', async () => {
    const belowMinimum = encryptCartera(makeDocument(), {
      passphrase: PASSPHRASE,
      iterations: 99_999,
    });
    await expectCode(belowMinimum, 'INVALID_KDF');

    const aboveMaximum = encryptCartera(makeDocument(), {
      passphrase: PASSPHRASE,
      iterations: 2_000_001,
    });
    await expectCode(aboveMaximum, 'INVALID_KDF');

    const fractional = encryptCartera(makeDocument(), {
      passphrase: PASSPHRASE,
      iterations: 100_000.5,
    });
    await expectCode(fractional, 'INVALID_KDF');
  });

  it('rejects malformed base64 payload fields', async () => {
    const badSalt = envelopeOf(await encrypt());
    badSalt.kdf.salt = bytesToBase64(new Uint8Array(15));
    await expectCode(decryptCartera(JSON.stringify(badSalt), PASSPHRASE), 'INVALID_PAYLOAD');

    const badBase64 = envelopeOf(await encrypt());
    badBase64.payload = '%%%';
    await expectCode(decryptCartera(JSON.stringify(badBase64), PASSPHRASE), 'INVALID_PAYLOAD');
  });

  it('rejects weak passphrases on encryption (acceptance 20)', async () => {
    await expectCode(
      encryptCartera(makeDocument(), { passphrase: 'short', iterations: ITERATIONS }),
      'PASSPHRASE_TOO_WEAK',
    );
    await expectCode(
      encryptCartera(makeDocument(), { passphrase: '        ', iterations: ITERATIONS }),
      'PASSPHRASE_TOO_WEAK',
    );
  });

  it('rejects passphrases above the maximum length', async () => {
    await expectCode(
      encryptCartera(makeDocument(), {
        passphrase: 'a'.repeat(1_025),
        iterations: ITERATIONS,
      }),
      'PASSPHRASE_TOO_WEAK',
    );
  });

  it('rejects encryption when WebCrypto is unavailable (acceptance 23)', async () => {
    vi.stubGlobal('crypto', undefined);
    await expectCode(
      encryptCartera(makeDocument(), { passphrase: PASSPHRASE, iterations: ITERATIONS }),
      'CRYPTO_UNAVAILABLE',
    );
  });

  it('rejects decryption when WebCrypto is unavailable', async () => {
    const fileText = await encrypt();
    vi.stubGlobal('crypto', undefined);
    await expectCode(decryptCartera(fileText, PASSPHRASE), 'CRYPTO_UNAVAILABLE');
  });
});
