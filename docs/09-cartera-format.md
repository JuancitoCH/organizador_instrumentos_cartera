# `.cartera` Format and Encryption

Status: schema v5 implemented; envelope v1 unchanged.
Last updated: 2026-12-22.

## Goals

- One portable file that contains the full portfolio.
- Encrypted at rest with a passphrase (recommended default; optional since D24).
- Versioned and authenticated: tampering must fail loudly.
- Readable only by the app; no secrets in the envelope.
- Isomorphic: works in the browser (single HTML) and in Node tests.

## File extension and MIME

- Extension: `.cartera`
- MIME: `application/vnd.cartera+json`
- The envelope is UTF-8 JSON. The portfolio payload is encrypted and base64-encoded.

## Envelope (plaintext JSON)

```json
{
  "format": "cartera",
  "version": 1,
  "kdf": {
    "algorithm": "PBKDF2-SHA256",
    "iterations": 600000,
    "salt": "<base64, 16 bytes>"
  },
  "cipher": {
    "algorithm": "AES-256-GCM",
    "iv": "<base64, 12 bytes>",
    "tag": "<base64, 16 bytes>"
  },
  "payload": "<base64 ciphertext>"
}
```

Rules:

- `format` must be exactly `"cartera"`.
- `version` is the envelope version. Current: `1`. Unknown versions are rejected with `UNSUPPORTED_VERSION`.
- `kdf.algorithm` must be `PBKDF2-SHA256`.
- `kdf.iterations` must be between `100_000` and `2_000_000`. Default `600_000`. Reject values outside the range to prevent downgrade and denial-of-service.
- `salt` must decode to exactly 16 bytes.
- `cipher.algorithm` must be `AES-256-GCM`.
- `iv` must decode to exactly 12 bytes.
- `tag` must decode to exactly 16 bytes.
- `payload` is the base64 ciphertext without the tag.
- The envelope is not secret. It reveals only the format parameters.

## Unprotected envelope (D24)

A portfolio created without a passphrase is stored in clear:

```json
{
  "format": "cartera",
  "version": 2,
  "encryption": "none",
  "document": { "schemaVersion": 5, "...": "..." }
}
```

- `encryption` absent (or `"aes-256-gcm"`) means the encrypted envelope above; `"none"` means this one; any other value is rejected.
- `document` goes through the same validation and migrations as a decrypted payload. Size limits are the same.
- There is no integrity protection: the file is only as private as wherever it is stored. The UI recommends a passphrase and lets the user add it later.
- The envelope version is `2` so older app versions reject it with `UNSUPPORTED_VERSION`. Readers also accept `version: 1` with `"encryption": "none"` (files written during development of D24).
- Opening an unprotected file shows a distinct warning toast, because an attacker who can replace an encrypted file with a plain one would otherwise go unnoticed (accepted risk, see `05-security.md`).

## Authenticated data (AAD)

The header is bound to the ciphertext with AES-GCM additional authenticated data:

```text
cartera|v1|PBKDF2-SHA256|<iterations>|<saltBase64>|AES-256-GCM|<ivBase64>
```

Any change to `format`, `version`, KDF algorithm, iterations, salt, cipher algorithm, or IV must make decryption fail. The tag authenticates the ciphertext and the AAD.

## Key derivation

- PBKDF2-HMAC-SHA256.
- 256-bit derived key.
- 16-byte random salt per file encryption.
- 12-byte random IV per file encryption. Never reuse an IV with the same key.
- Default iterations: `600_000`.
- WebCrypto: `crypto.subtle.importKey` + `deriveKey`.
- The passphrase is never stored, logged, or included in the envelope.

## Passphrase policy

- Minimum 8 characters after trimming; recommend 12+.
- A passphrase that is empty or only whitespace is rejected with `PASSPHRASE_TOO_WEAK`.
- JavaScript cannot securely wipe strings; the UI must avoid keeping the passphrase longer than necessary.
- There is no recovery. Losing the passphrase means losing the data. The UI must state this explicitly.

## Plaintext payload

The decrypted payload is the UTF-8 JSON of `CarteraDocument`:

```ts
interface CarteraDocument {
  schemaVersion: 5;
  createdAt: string;        // ISO datetime
  updatedAt: string;        // ISO datetime
  baseCurrency: 'USD';
  valuationAsOf: string;    // ISO date used for cash and prices
  cashUsd: string;          // non-negative decimal, USD; the current balance
  cashAsOf: string;         // ISO date the balance was last typed by hand
  payouts: Payout[];
  prices: PriceQuote[];     // one current quote per instrument
  globalFx: GlobalFxRate | null;
  platforms: Platform[];
  instruments: Instrument[];
  positions: Position[];
  lots: Lot[];
  fxRates: FxRate[];
  externalFlows: ExternalFlow[];
  snapshots: Snapshot[];
  settings: CarteraSettings;
}

interface CarteraSettings {
  locale: 'es-AR';
  displayCurrency: 'USD' | 'ARS';
  stalePriceDays: number;
  theme: 'light' | 'dark' | 'system';
}
```

The entity types are the engine types:

- `Platform`: `{ id, name }`.
- `Instrument`: `{ id, ticker, name, type, currency, unitKind, unitLabel, quoteBasis, cedearRatio?, dataSource, data912Panel?, data912Ticker? }`.
- `Position`: `{ id, instrumentId, platformId }`.
- `Lot`: `{ id, positionId, side, date, quantity, price, currency, fxRate?, fees?, notes?, cashDeltaUsd? }`.
- `Payout`: `{ id, instrumentId, platformId, kind, date, amount, currency, fxRate?, cashDeltaUsd?, notes? }`; `kind` is `dividend`, `interest` or `amortization` (D27).
- `GlobalFxRate`: `{ date, arsPerUsd, source }`; portfolio-wide fallback.
- `FxRate`: `{ date, platformId, arsPerUsd, source }`; optional per-platform override.
- `ExternalFlow`: `{ id, date, amountUsd, note? }`.
- `Snapshot`: `{ date, totalValueUsd, totalCostUsd, realizedPnlUsd, unrealizedPnlUsd, twr, fxByPlatform, positions }`.
- `PriceQuote`: `{ instrumentId, date, price, currency, source, timestamp }`.

## Document validation

Use Zod schemas derived from the engine types. All validation failures throw `CarteraError` with code `INVALID_DOCUMENT` and a readable `issues` detail.

### Field rules

- IDs: non-empty strings.
- Dates: real ISO `YYYY-MM-DD`.
- Timestamps: ISO datetime with timezone.
- Decimal strings: `^-?\d+(\.\d+)?$`. No exponent, hex, whitespace, `NaN`, or `Infinity`.
- Quantities, lot prices, FX rates: strictly positive where the domain requires it.
- `cashUsd` and `PriceQuote.price`: non-negative. A zero valuation price is valid.
- `valuationAsOf` and `PriceQuote.date`: real ISO `YYYY-MM-DD`.
- `PriceQuote.timestamp`: ISO datetime with timezone.
- P&L, TWR, external flows, snapshot values: signed decimals allowed.
- Enums: exact values only.

### Referential integrity

- `Position.instrumentId` must exist in `instruments`.
- `Position.platformId` must exist in `platforms`.
- `Lot.positionId` must exist in `positions`.
- `FxRate.platformId` must exist in `platforms`.
- IDs must be unique within each collection.
- No duplicate `(instrumentId, platformId)` positions.
- No duplicate snapshot dates.
- `Lot.currency` must match its instrument currency.
- If `Lot.currency === 'ARS'`, `fxRate` is required and positive.
- `Snapshot.positions[].instrumentId` and `platformId` must reference existing entities.
- `PriceQuote.instrumentId` must exist in `instruments`.
- `PriceQuote.currency` must match the instrument currency.
- `PriceQuote.date` must be on or before `valuationAsOf`.
- At most one `PriceQuote` per `instrumentId`.
- `Payout.instrumentId` and `platformId` must exist; payout ids are unique.
- `Payout.amount` is positive. `fxRate` is required for ARS payouts and absent for USD ones.
- `cashDeltaUsd` (lots and payouts) is an optional signed decimal: the exact USD amount that entry moved `cashUsd` by.
- That a payout follows a purchase is enforced by the use cases, not by document validation.

### Versioning

- `schemaVersion: 5` is current.
- `schemaVersion` 1 to 4 are accepted only through `migrateCarteraDocument`, which chains them up to v5.
- `schemaVersion < 1` → `INVALID_DOCUMENT`.
- `schemaVersion > 5` → `UNSUPPORTED_VERSION`.
- The envelope version is independent from the document version. The envelope stays `1`, and the AAD string does not change.

### v1 → v2 migration

`migrateCarteraDocument(input, now = new Date().toISOString())` validates the v1 document, then produces v2 and immediately v3 without inventing portfolio values:

| Field | Default |
|-------|---------|
| `schemaVersion` | `2` |
| `cashUsd` | `'0'` |
| `prices` | `[]` |
| `valuationAsOf` | Latest snapshot date, otherwise the date portion of `now` |

All v1 entities and settings are preserved. The input is never mutated. A v1 document with invalid references, dates, or decimals fails with `INVALID_DOCUMENT` before any migration happens.

### v2 �+' v3 migration

`migrateCarteraDocument` validates the v2 document and adds `globalFx: null`. Existing per-platform `fxRates` are preserved as overrides; migration never invents a global rate. When a platform has no rate on or before the valuation date, the UI falls back to `globalFx`.

### v3 → v4 migration

v4 adds ArgentinaDatos as an FCI price source: `PriceSource` gains `'argentinadatos'` and `Instrument` gains optional `fciFund` (the exact fund class name). The shape is otherwise identical, so migration only changes `schemaVersion`. The bump exists so an older build rejects a file whose FCI links it would not refresh. An instrument with `dataSource: 'argentinadatos'` must be `type: 'fci'`, `quoteBasis: 'per_cuotaparte'`, and carry `fciFund`.

### v4 → v5 migration

v5 adds payouts and automatic cash (D27): migration sets `payouts: []` and `cashAsOf = valuationAsOf`. No figure changes. Older lots carry no `cashDeltaUsd`, so they never move cash. The frozen v1–v4 schemas drop that field.

## Public API

```ts
// domain/document/schema.ts
function createEmptyCartera(now?: string): CarteraDocument;
function validateCarteraDocument(input: unknown): CarteraDocument;
function touchCartera(document: CarteraDocument, now?: string): CarteraDocument;

// infrastructure/persistence/cartera-file/migrations.ts
function parseCarteraDocument(json: string): CarteraDocument;
function serializeCartera(document: CarteraDocument): string;
function migrateCarteraDocument(input: unknown, now?: string): CarteraDocument;

// infrastructure/persistence/cartera-file/cartera.ts
interface EncryptOptions {
  passphrase: string;
  iterations?: number; // default 600_000, min 100_000, max 2_000_000
}
function encryptCartera(document: CarteraDocument, options: EncryptOptions): Promise<string>;
function decryptCartera(fileText: string, passphrase: string): Promise<CarteraDocument>;

// infrastructure/persistence/cartera-file/base64.ts
function bytesToBase64(bytes: Uint8Array): string;
function base64ToBytes(value: string): Uint8Array;
```

## Errors

```ts
type CarteraErrorCode =
  | 'INVALID_FORMAT'
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_KDF'
  | 'INVALID_CIPHER'
  | 'INVALID_PAYLOAD'
  | 'INVALID_DOCUMENT'
  | 'PASSPHRASE_TOO_WEAK'
  | 'DECRYPT_FAILED'
  | 'CRYPTO_UNAVAILABLE'
  | 'FILE_TOO_LARGE';
```

- Wrong passphrase and tampered ciphertext both return `DECRYPT_FAILED`. Do not reveal which one failed.
- Validation errors return `INVALID_DOCUMENT` with `issues`.
- The UI translates codes into actionable Spanish messages.

## Security notes

- AES-256-GCM with a 128-bit tag.
- PBKDF2-SHA256 with a per-file random salt and a minimum iteration count.
- AAD binds the header; changing KDF parameters, salt, IV, or version breaks decryption.
- The envelope hides the portfolio but reveals the KDF/cipher parameters.
- No compression; no server; no telemetry.
- The encrypted file is the backup. The UI should encourage a second copy.
- A compromised device can capture the passphrase while the app is unlocked. Auto-lock and a short unlock window reduce exposure.
- Never log the passphrase, derived key, plaintext, or payload.

## Acceptance tests

### Schema

1. `createEmptyCartera` produces a valid v5 document with empty collections, `cashUsd: '0'`, `prices: []`, `globalFx: null`, and `valuationAsOf` from `now`.
2. Serialize → parse → deep equal.
3. Duplicate IDs → `INVALID_DOCUMENT`.
4. Missing instrument/platform/position references → `INVALID_DOCUMENT`.
5. Duplicate `(instrumentId, platformId)` positions → `INVALID_DOCUMENT`.
6. Duplicate snapshot dates → `INVALID_DOCUMENT`.
7. ARS lot without `fxRate` → `INVALID_DOCUMENT`.
8. Lot currency different from instrument currency → `INVALID_DOCUMENT`.
9. Invalid decimal (`1e3`, `0x10`, `abc`) → `INVALID_DOCUMENT`.
10. Invalid date (`2026-02-30`) → `INVALID_DOCUMENT`.
11. `schemaVersion > 5` → `UNSUPPORTED_VERSION`; `schemaVersion < 1` → `INVALID_DOCUMENT`.
12. `touchCartera` updates `updatedAt` without mutating the input.

### Crypto

13. Encrypt → decrypt round-trip returns the same document.
14. Wrong passphrase → `DECRYPT_FAILED`.
15. Tampered payload → `DECRYPT_FAILED`.
16. Tampered `iterations` (within range) → `DECRYPT_FAILED`.
17. Tampered salt or IV → `DECRYPT_FAILED`.
18. Unsupported envelope version → `UNSUPPORTED_VERSION`.
19. Invalid format → `INVALID_FORMAT`.
20. Passphrase shorter than 8 characters → `PASSPHRASE_TOO_WEAK`.
21. Two encryptions of the same document produce different salt/IV/payload.
22. A 1,000-lot document round-trips.
23. Missing WebCrypto → `CRYPTO_UNAVAILABLE`.

### Schema v2/v3 additions

24. v1 → v2 preserves all entities and settings; `cashUsd: '0'`, `prices: []`, `valuationAsOf` from the latest snapshot.
25. v1 without snapshots uses the date portion of the injected migration `now`.
26. v1 migration does not mutate the input.
27. Invalid v1 → `INVALID_DOCUMENT`.
28. Duplicate price `instrumentId` → `INVALID_DOCUMENT`.
29. Price for an unknown instrument → `INVALID_DOCUMENT`.
30. Price currency mismatch → `INVALID_DOCUMENT`.
31. Price date after `valuationAsOf` → `INVALID_DOCUMENT`.
32. Negative `cashUsd` → `INVALID_DOCUMENT`.
33. Zero price is accepted.
34. An encrypted v1 plaintext decrypts to a migrated current document.
35. v2 �+' v3 preserves platform FX and snapshots, adds `globalFx: null`, and does not mutate the input.
36. Invalid `globalFx` (zero, negative, malformed, or bad date) �+' `INVALID_DOCUMENT`.

## Task split

### Phase A — schema and document

- [x] `src/storage/errors.ts`
- [x] `src/storage/types.ts`
- [x] `src/storage/schema.ts`
- [x] `src/storage/index.ts` (partial)
- [x] `tests/storage-schema.test.ts`
- [x] Add `zod` dependency.
- [x] Run `npm run check`.

### Phase B — crypto and envelope

- [x] `src/storage/base64.ts`
- [x] `src/storage/crypto.ts`
- [x] `src/storage/cartera.ts`
- [x] `src/storage/index.ts` (complete)
- [x] `tests/storage-crypto.test.ts`
- [x] Run `npm run check`.

### Schema v5 additions

37. v1–v4 → v5 adds `payouts: []` and `cashAsOf = valuationAsOf` without changing dashboard figures.
38. Plain and encrypted round trips keep payouts and cash amounts.
39. Invalid payouts (duplicate id, unknown reference, non-positive amount, missing ARS rate, rate on USD) → `INVALID_DOCUMENT`.

Each phase stays under the review budget. The engine is already large; do not add UI or adapters here.

## Known hardening follow-ups

Phase A schema audit found no blockers. The detailed list lives in `04-backlog.md` under "Storage hardening watch items". No crypto parameter was relaxed: the AAD, iteration bounds, passphrase policy, and tamper-to-`DECRYPT_FAILED` mapping are locked.
