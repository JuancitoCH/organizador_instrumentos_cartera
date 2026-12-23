import { describe, expect, it } from 'vitest';
import type {
  ExternalFlow,
  FxRate,
  Instrument,
  Lot,
  Platform,
  Position,
  PriceQuote,
  Snapshot,
  SnapshotPosition,
} from '../src/domain/types';
import {
  CURRENT_SCHEMA_VERSION,
  CarteraError,
  createEmptyCartera,
  migrateCarteraDocument,
  parseCarteraDocument,
  serializeCartera,
  touchCartera,
  validateCarteraDocument,
  type CarteraDocument,
  type CarteraDocumentV1,
  type CarteraErrorCode,
} from '../src/infrastructure/persistence/cartera-file';

const NOW = '2026-10-28T12:00:00.000Z';
const LATER = '2026-10-28T13:00:00.000Z';

function makePlatform(overrides: Partial<Platform> = {}): Platform {
  return { id: 'plat-1', name: 'Broker', ...overrides };
}

function makeInstrument(overrides: Partial<Instrument> = {}): Instrument {
  return {
    id: 'inst-1',
    ticker: 'AAPL',
    name: 'Apple Inc.',
    type: 'stock_us',
    currency: 'USD',
    unitKind: 'unit',
    unitLabel: 'units',
    quoteBasis: 'per_unit',
    dataSource: 'manual',
    ...overrides,
  };
}

function makePosition(overrides: Partial<Position> = {}): Position {
  return { id: 'pos-1', instrumentId: 'inst-1', platformId: 'plat-1', ...overrides };
}

function makeLot(overrides: Partial<Lot> = {}): Lot {
  return {
    id: 'lot-1',
    positionId: 'pos-1',
    side: 'buy',
    date: '2026-01-02',
    quantity: '10',
    price: '100',
    currency: 'USD',
    ...overrides,
  };
}

function makeFxRate(overrides: Partial<FxRate> = {}): FxRate {
  return {
    date: '2026-01-02',
    platformId: 'plat-1',
    arsPerUsd: '1000',
    source: 'manual',
    ...overrides,
  };
}

function makeExternalFlow(overrides: Partial<ExternalFlow> = {}): ExternalFlow {
  return { id: 'flow-1', date: '2026-01-02', amountUsd: '100', ...overrides };
}

function makeSnapshotPosition(overrides: Partial<SnapshotPosition> = {}): SnapshotPosition {
  return {
    instrumentId: 'inst-1',
    platformId: 'plat-1',
    quantity: '10',
    priceNative: '100',
    currency: 'USD',
    valueUsd: '1000',
    costUsd: '900',
    weightPct: '100',
    unrealizedPnlUsd: '100',
    daysHeld: '10',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    date: '2026-01-03',
    totalValueUsd: '1000',
    totalCostUsd: '900',
    realizedPnlUsd: '0',
    unrealizedPnlUsd: '100',
    twr: '0',
    fxByPlatform: { 'plat-1': '1000' },
    positions: [],
    ...overrides,
  };
}

function makePriceQuote(overrides: Partial<PriceQuote> = {}): PriceQuote {
  return {
    instrumentId: 'inst-1',
    date: '2026-01-03',
    price: '100',
    currency: 'USD',
    source: 'manual',
    timestamp: NOW,
    ...overrides,
  };
}

function makeSettings(): CarteraDocument['settings'] {
  return {
    locale: 'es-AR',
    displayCurrency: 'USD',
    stalePriceDays: 7,
    theme: 'system',
  };
}

function validDocument(): CarteraDocument {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    createdAt: NOW,
    updatedAt: NOW,
    baseCurrency: 'USD',
    valuationAsOf: '2026-01-03',
    cashUsd: '500.25',
    cashAsOf: '2026-01-03',
    payouts: [],
    prices: [makePriceQuote()],
    globalFx: null,
    platforms: [makePlatform()],
    instruments: [makeInstrument()],
    positions: [makePosition()],
    lots: [makeLot()],
    fxRates: [makeFxRate()],
    externalFlows: [makeExternalFlow()],
    snapshots: [makeSnapshot()],
    settings: makeSettings(),
  };
}

function validV1Document(): CarteraDocumentV1 {
  return {
    schemaVersion: 1,
    createdAt: NOW,
    updatedAt: NOW,
    baseCurrency: 'USD',
    platforms: [makePlatform()],
    instruments: [makeInstrument()],
    positions: [makePosition()],
    lots: [makeLot()],
    fxRates: [makeFxRate()],
    externalFlows: [makeExternalFlow()],
    snapshots: [makeSnapshot()],
    settings: makeSettings(),
  };
}

function documentWith(mutate: (draft: CarteraDocument) => void): unknown {
  const draft = JSON.parse(JSON.stringify(validDocument())) as CarteraDocument;
  mutate(draft);
  return draft;
}

function captureCarteraError(fn: () => unknown): CarteraError {
  try {
    fn();
  } catch (error) {
    if (error instanceof CarteraError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the function to throw a CarteraError.');
}

function expectErrorCode(fn: () => unknown, code: CarteraErrorCode): CarteraError {
  const error = captureCarteraError(fn);
  expect(error.code).toBe(code);
  return error;
}

describe('createEmptyCartera', () => {
  it('produces a valid v3 document with empty collections', () => {
    const document = createEmptyCartera(NOW);

    expect(document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(document.createdAt).toBe(NOW);
    expect(document.updatedAt).toBe(NOW);
    expect(document.baseCurrency).toBe('USD');
    expect(document.valuationAsOf).toBe('2026-10-28');
    expect(document.cashUsd).toBe('0');
    expect(document.prices).toEqual([]);
    expect(document.platforms).toEqual([]);
    expect(document.instruments).toEqual([]);
    expect(document.positions).toEqual([]);
    expect(document.lots).toEqual([]);
    expect(document.fxRates).toEqual([]);
    expect(document.externalFlows).toEqual([]);
    expect(document.snapshots).toEqual([]);
    expect(document.settings).toEqual({
      locale: 'es-AR',
      displayCurrency: 'USD',
      stalePriceDays: 7,
      theme: 'system',
    });
    expect(() => validateCarteraDocument(document)).not.toThrow();
  });
});

describe('serialization', () => {
  it('round-trips a v3 document through serialize and parse', () => {
    const document = validDocument();

    expect(parseCarteraDocument(serializeCartera(document))).toEqual(document);
  });

  it('serializes compact JSON', () => {
    expect(serializeCartera(validDocument())).not.toContain('\n');
  });

  it('rejects malformed JSON with INVALID_DOCUMENT', () => {
    const error = expectErrorCode(
      () => parseCarteraDocument('{not json'),
      'INVALID_DOCUMENT',
    );
    expect(error.details.issues).toContain('invalid JSON');
  });

  it('migrates a v1 document parsed from JSON', () => {
    const migrated = parseCarteraDocument(JSON.stringify(validV1Document()));

    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.globalFx).toBeNull();
    expect(migrated.valuationAsOf).toBe('2026-01-03');
  });
});

describe('referential integrity', () => {
  it('rejects duplicate IDs', () => {
    const input = documentWith((draft) => {
      draft.instruments.push(makeInstrument({ id: 'inst-1', ticker: 'DUPLICATE' }));
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('instruments.1.id');
  });

  it('rejects a position referencing a missing instrument', () => {
    const input = documentWith((draft) => {
      const position = draft.positions[0];
      if (position !== undefined) {
        position.instrumentId = 'missing-instrument';
      }
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('positions.0.instrumentId');
  });

  it('rejects a position referencing a missing platform', () => {
    const input = documentWith((draft) => {
      const position = draft.positions[0];
      if (position !== undefined) {
        position.platformId = 'missing-platform';
      }
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('positions.0.platformId');
  });

  it('rejects a lot referencing a missing position', () => {
    const input = documentWith((draft) => {
      const lot = draft.lots[0];
      if (lot !== undefined) {
        lot.positionId = 'missing-position';
      }
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('lots.0.positionId');
  });

  it('rejects an FX rate referencing a missing platform', () => {
    const input = documentWith((draft) => {
      const fxRate = draft.fxRates[0];
      if (fxRate !== undefined) {
        fxRate.platformId = 'missing-platform';
      }
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('fxRates.0.platformId');
  });

  it('rejects snapshot positions referencing missing entities', () => {
    const input = documentWith((draft) => {
      const snapshot = draft.snapshots[0];
      if (snapshot !== undefined) {
        snapshot.positions = [
          makeSnapshotPosition({
            instrumentId: 'missing-instrument',
            platformId: 'missing-platform',
          }),
        ];
      }
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('snapshots.0.positions.0.instrumentId');
    expect(error.details.issues).toContain('snapshots.0.positions.0.platformId');
  });

  it('rejects duplicate (instrumentId, platformId) position pairs', () => {
    const input = documentWith((draft) => {
      draft.positions.push(makePosition({ id: 'pos-2' }));
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('positions.1');
    expect(error.details.issues).toContain('duplicate position');
  });

  it('rejects duplicate snapshot dates', () => {
    const input = documentWith((draft) => {
      draft.snapshots.push(makeSnapshot({ date: '2026-01-03' }));
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('snapshots.1.date');
    expect(error.details.issues).toContain('duplicate snapshot date');
  });
});

describe('lot rules', () => {
  it('rejects an ARS lot without fxRate', () => {
    const input = documentWith((draft) => {
      draft.instruments[0] = makeInstrument({ currency: 'ARS' });
      draft.lots[0] = makeLot({ currency: 'ARS' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('lots.0.fxRate');
    expect(error.details.issues).toContain('fxRate is required for ARS lots');
  });

  it('rejects a lot currency different from the instrument currency', () => {
    const input = documentWith((draft) => {
      draft.lots[0] = makeLot({ currency: 'ARS', fxRate: '1000' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('lots.0.currency');
    expect(error.details.issues).toContain('does not match instrument currency');
  });
});

describe('field validation', () => {
  it.each(['1e3', '0x10', 'abc'])('rejects the decimal %s', (value) => {
    const input = documentWith((draft) => {
      draft.lots[0] = makeLot({ quantity: value });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('lots.0.quantity');
  });

  it('rejects an impossible ISO date', () => {
    const input = documentWith((draft) => {
      draft.lots[0] = makeLot({ date: '2026-02-30' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('lots.0.date');
  });

  it('rejects a non-positive quantity', () => {
    const input = documentWith((draft) => {
      draft.lots[0] = makeLot({ quantity: '0' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('lots.0.quantity');
  });

  it('rejects a non-positive price', () => {
    const input = documentWith((draft) => {
      draft.lots[0] = makeLot({ price: '0' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('lots.0.price');
  });
});

describe('v2 valuation rules', () => {
  it('accepts a zero price quote', () => {
    const input = documentWith((draft) => {
      draft.prices[0] = makePriceQuote({ price: '0' });
    });

    expect(() => validateCarteraDocument(input)).not.toThrow();
  });

  it('rejects a negative cash balance', () => {
    const input = documentWith((draft) => {
      draft.cashUsd = '-1';
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('cashUsd');
  });

  it('rejects a negative price', () => {
    const input = documentWith((draft) => {
      draft.prices[0] = makePriceQuote({ price: '-1' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('prices.0.price');
  });

  it('rejects duplicate price instrument IDs', () => {
    const input = documentWith((draft) => {
      draft.prices.push(makePriceQuote());
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('prices.1.instrumentId');
    expect(error.details.issues).toContain('duplicate price');
  });

  it('rejects a price for an unknown instrument', () => {
    const input = documentWith((draft) => {
      draft.prices[0] = makePriceQuote({ instrumentId: 'missing-instrument' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('prices.0.instrumentId');
    expect(error.details.issues).toContain('unknown instrument');
  });

  it('rejects a price currency different from the instrument currency', () => {
    const input = documentWith((draft) => {
      draft.prices[0] = makePriceQuote({ currency: 'ARS' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('prices.0.currency');
    expect(error.details.issues).toContain('does not match instrument currency');
  });

  it('rejects a price dated after valuationAsOf', () => {
    const input = documentWith((draft) => {
      draft.prices[0] = makePriceQuote({ date: '2026-01-04' });
    });

    const error = expectErrorCode(() => validateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('prices.0.date');
    expect(error.details.issues).toContain('after valuation date');
  });

  it('does not accept v1 documents as v2', () => {
    expectErrorCode(() => validateCarteraDocument(validV1Document()), 'INVALID_DOCUMENT');
  });
});

describe('migration', () => {
  it('migrates v1 to v3 preserving entities and settings', () => {
    const input = validV1Document();

    const migrated = migrateCarteraDocument(input, LATER);

    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.globalFx).toBeNull();
    expect(migrated.platforms).toEqual(input.platforms);
    expect(migrated.instruments).toEqual(input.instruments);
    expect(migrated.positions).toEqual(input.positions);
    expect(migrated.lots).toEqual(input.lots);
    expect(migrated.fxRates).toEqual(input.fxRates);
    expect(migrated.externalFlows).toEqual(input.externalFlows);
    expect(migrated.snapshots).toEqual(input.snapshots);
    expect(migrated.settings).toEqual(input.settings);
    expect(migrated.cashUsd).toBe('0');
    expect(migrated.prices).toEqual([]);
    expect(migrated.valuationAsOf).toBe('2026-01-03');
  });

  it('uses the latest snapshot date for valuationAsOf', () => {
    const input = validV1Document();
    input.snapshots = [
      makeSnapshot({ date: '2026-01-03' }),
      makeSnapshot({ date: '2026-05-09' }),
    ];

    const migrated = migrateCarteraDocument(input, '2030-12-31T23:59:59.000Z');

    expect(migrated.valuationAsOf).toBe('2026-05-09');
  });

  it('uses the date portion of now when there are no snapshots', () => {
    const input = validV1Document();
    input.snapshots = [];

    expect(migrateCarteraDocument(input, LATER).valuationAsOf).toBe('2026-10-28');
  });

  it('does not mutate the input', () => {
    const input = validV1Document();
    const before = JSON.parse(JSON.stringify(input)) as CarteraDocumentV1;

    migrateCarteraDocument(input, LATER);

    expect(input).toEqual(before);
  });

  it('rejects an invalid v1 document with INVALID_DOCUMENT', () => {
    const input = validV1Document();
    input.positions[0] = makePosition({ instrumentId: 'missing-instrument' });

    const error = expectErrorCode(() => migrateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('positions.0.instrumentId');
  });
});

describe('versioning', () => {
  it('rejects schemaVersion 6 with UNSUPPORTED_VERSION', () => {
    const input = { ...validDocument(), schemaVersion: 6 };

    const error = expectErrorCode(
      () => migrateCarteraDocument(input),
      'UNSUPPORTED_VERSION',
    );
    expect(error.details.schemaVersion).toBe('6');
    expect(error.details.supportedVersion).toBe('5');
  });

  it('migrates v3 to the current version without changing any entity', () => {
    const current = validDocument();
    const { payouts: _payouts, cashAsOf: _cashAsOf, ...shared } = current;
    const v3 = { ...shared, schemaVersion: 3 };

    const migrated = migrateCarteraDocument(v3);

    expect(migrated).toEqual({ ...current, schemaVersion: 5 });
  });

  it('accepts an FCI linked to an ArgentinaDatos fund', () => {
    const document = validDocument();
    const fci = {
      id: 'inst-fci', ticker: 'MERCADO-A', name: 'Mercado Fondo - Clase A', type: 'fci',
      currency: 'ARS', unitKind: 'cuotaparte', unitLabel: 'cuotapartes', quoteBasis: 'per_cuotaparte',
      dataSource: 'argentinadatos', fciFund: 'Mercado Fondo - Clase A',
    };

    const result = migrateCarteraDocument({ ...document, instruments: [...document.instruments, fci] });

    expect(result.instruments.at(-1)?.fciFund).toBe('Mercado Fondo - Clase A');
  });

  it('rejects an ArgentinaDatos instrument without a fund or with a non-FCI type', () => {
    const document = validDocument();
    const base = {
      id: 'inst-fci', ticker: 'X', name: 'X', type: 'fci', currency: 'ARS', unitKind: 'cuotaparte',
      unitLabel: 'cuotapartes', quoteBasis: 'per_cuotaparte', dataSource: 'argentinadatos',
    };

    const missingFund = expectErrorCode(
      () => migrateCarteraDocument({ ...document, instruments: [...document.instruments, base] }),
      'INVALID_DOCUMENT',
    );
    expect(missingFund.details.issues).toContain('fciFund');

    const wrongType = expectErrorCode(
      () =>
        migrateCarteraDocument({
          ...document,
          instruments: [...document.instruments, { ...base, type: 'bond', fciFund: 'X' }],
        }),
      'INVALID_DOCUMENT',
    );
    expect(wrongType.details.issues).toContain('dataSource');
  });

  it('rejects schemaVersion 0 with INVALID_DOCUMENT', () => {
    const input = { ...validDocument(), schemaVersion: 0 };

    const error = expectErrorCode(() => migrateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('schemaVersion');
  });

  it('rejects a missing schemaVersion with INVALID_DOCUMENT', () => {
    const input = JSON.parse(JSON.stringify(validDocument())) as Record<string, unknown>;
    delete input.schemaVersion;

    const error = expectErrorCode(() => migrateCarteraDocument(input), 'INVALID_DOCUMENT');
    expect(error.details.issues).toContain('schemaVersion');
  });

  it('returns v3 documents unchanged', () => {
    const document = validDocument();

    expect(migrateCarteraDocument(document)).toEqual(document);
  });

  it('migrates v2 to v3 without inventing a global FX rate', () => {
    const { globalFx: _globalFx, payouts: _payouts, cashAsOf: _cashAsOf, ...base } =
      validDocument();
    const input = { ...base, schemaVersion: 2 as const };

    const migrated = migrateCarteraDocument(input);

    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.globalFx).toBeNull();
    expect(migrated.fxRates).toEqual(input.fxRates);
    expect(migrated.payouts).toEqual([]);
    expect(migrated.snapshots).toEqual(input.snapshots);
  });
});

describe('touchCartera', () => {
  it('updates updatedAt without mutating the input', () => {
    const document = validDocument();
    const touched = touchCartera(document, LATER);

    expect(touched.updatedAt).toBe(LATER);
    expect(touched.createdAt).toBe(NOW);
    expect(document.updatedAt).toBe(NOW);
    expect(touched).not.toBe(document);
    expect(touched).toEqual({ ...document, updatedAt: LATER });
  });
});
