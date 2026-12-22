import { TEST_PASSPHRASE } from './support/passphrase';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CarteraError,
  createEmptyCartera,
  decryptCartera,
  encryptCartera,
  type CarteraDocument,
} from '../src/infrastructure/persistence/cartera-file';
import { CarteraSession } from '../src/presentation/session';

const NOW = '2026-10-28T12:00:00.000Z';
const AS_OF = '2026-10-28';
const PASSPHRASE = TEST_PASSPHRASE;
const ITERATIONS = 100_000;

function makeDocument(): CarteraDocument {
  const document = createEmptyCartera(NOW);
  document.valuationAsOf = AS_OF;
  document.cashUsd = '500';
  document.platforms.push({ id: 'iol', name: 'IOL' });
  document.instruments.push({
    id: 'inst-aapl',
    ticker: 'AAPL',
    name: 'Apple CEDEAR',
    type: 'cedear',
    currency: 'ARS',
    unitKind: 'unit',
    unitLabel: 'CEDEARs',
    quoteBasis: 'per_unit',
    dataSource: 'manual',
  });
  document.positions.push({
    id: 'pos-aapl',
    instrumentId: 'inst-aapl',
    platformId: 'iol',
  });
  document.lots.push({
    id: 'lot-1',
    positionId: 'pos-aapl',
    side: 'buy',
    date: '2026-01-01',
    quantity: '10',
    price: '20000',
    currency: 'ARS',
    fxRate: '1000',
  });
  document.prices.push({
    instrumentId: 'inst-aapl',
    date: AS_OF,
    price: '28560',
    currency: 'ARS',
    source: 'manual',
    timestamp: '2026-10-28T12:00:00.000Z',
  });
  document.fxRates.push({
    date: AS_OF,
    platformId: 'iol',
    arsPerUsd: '1570',
    source: 'manual',
  });
  return document;
}

class MemoryStorage {
  private readonly items = new Map<string, string>();

  get length(): number {
    return this.items.size;
  }

  clear(): void {
    this.items.clear();
  }

  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.items.delete(key);
  }

  setItem(key: string, value: string): void {
    this.items.set(key, String(value));
  }
}

let fileText: string;

beforeAll(async () => {
  fileText = await encryptCartera(makeDocument(), {
    passphrase: PASSPHRASE,
    iterations: ITERATIONS,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openSession(
  fileName = 'cartera.cartera',
  passphrase = PASSPHRASE,
): Promise<CarteraSession> {
  return CarteraSession.open({ fileName, fileText, passphrase });
}

describe('CarteraSession.create', () => {
  it('creates a dirty empty v3 session with a normalized file name', () => {
    const now = {
      toISOString: (): string => '2026-10-30T02:30:00.000Z',
      getFullYear: (): number => 2026,
      getMonth: (): number => 9,
      getDate: (): number => 29,
    };
    const session = CarteraSession.create({
      fileName: 'mi-cartera',
      passphrase: PASSPHRASE,
      now,
    });
    const document = session.getDocument();
    const dashboard = session.getDashboard();

    expect(session.isDirty()).toBe(true);
    expect(session.getFileName()).toBe('mi-cartera.cartera');
    expect(document).toMatchObject({
      schemaVersion: 5, cashUsd: '0', globalFx: null, platforms: [], instruments: [], positions: [],
      lots: [], prices: [], fxRates: [], externalFlows: [], snapshots: [],
    });
    expect(document.createdAt).toBe('2026-10-30T02:30:00.000Z');
    expect(document.valuationAsOf).toBe('2026-10-29');
    expect(dashboard).toMatchObject({
      dirty: true, fileName: 'mi-cartera.cartera', holdings: [], composition: [],
      incomplete: [], error: null,
    });
    expect(dashboard.totalValueUsd.toFixed(2)).toBe('0.00');
  });

  it('saves a created empty session that decrypts back and clears dirty', async () => {
    const session = CarteraSession.create({
      fileName: 'mi-cartera.cartera',
      passphrase: PASSPHRASE,
    });

    const result = await session.save();

    expect(result.fileName).toBe('mi-cartera.cartera');
    expect(session.isDirty()).toBe(false);
    expect(session.getDashboard().dirty).toBe(false);
    const saved = await decryptCartera(result.text, PASSPHRASE);
    expect(saved).toEqual(session.getDocument());
    expect(saved.platforms).toEqual([]);
  });
});

describe('CarteraSession', () => {
  it('opens a v2 fixture, migrates it, and exposes a real dashboard', async () => {
    const session = await openSession();
    const dashboard = session.getDashboard();

    expect(session.isDirty()).toBe(false);
    expect(session.getFileName()).toBe('cartera.cartera');
    expect(session.getDocument().schemaVersion).toBe(5);
    expect(dashboard.fileName).toBe('cartera.cartera');
    expect(dashboard.dirty).toBe(false);
    expect(dashboard.holdings).toHaveLength(1);
    expect(dashboard.holdings[0]?.ticker).toBe('AAPL');
    expect(dashboard.holdings[0]?.priceUnitLabel).toBe('por CEDEARs');
    expect(dashboard.totalValueUsd.gt(0)).toBe(true);
  });

  it('updates and persists the stale-price threshold', async () => {
    const session = await openSession();

    const dashboard = session.setStalePriceDays(3);

    expect(dashboard.stalePriceDays).toBe(3);
    expect(session.getDocument().settings.stalePriceDays).toBe(3);
    expect(session.isDirty()).toBe(true);
    expect(() => session.setStalePriceDays(0)).toThrow(RangeError);
    expect(() => session.setStalePriceDays(366)).toThrow(RangeError);
    expect(() => session.setStalePriceDays(2.5)).toThrow(RangeError);
  });

  it('rejects a wrong passphrase with DECRYPT_FAILED', async () => {
    const error = await openSession('cartera.cartera', 'wrong horse battery staple').catch(
      (value: unknown) => value,
    );

    expect(error).toBeInstanceOf(CarteraError);
    expect((error as CarteraError).code).toBe('DECRYPT_FAILED');
  });

  it('saves an encrypted document that decrypts back to the session document', async () => {
    const session = await openSession();
    const originalUpdatedAt = session.getDocument().updatedAt;
    const savedAt = '2026-10-29T12:00:00.000Z';
    const clock = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue(savedAt);

    const result = await session.save();
    clock.mockRestore();

    expect(result.fileName).toBe('cartera.cartera');
    expect(result.text).not.toBe(fileText);
    await expect(decryptCartera(result.text, PASSPHRASE)).resolves.toEqual(
      session.getDocument(),
    );
    expect(session.getDocument().updatedAt).toBe(savedAt);
    expect(Date.parse(session.getDocument().updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(originalUpdatedAt),
    );
    expect(session.isDirty()).toBe(false);
    expect(session.getDashboard().dirty).toBe(false);
    expect(session.getDashboard().fileName).toBe(result.fileName);
  });

  it('appends .cartera when missing and preserves an existing extension', async () => {
    const withoutExtension = await openSession('mi-cartera');
    const appended = await withoutExtension.save();
    expect(appended.fileName).toBe('mi-cartera.cartera');
    expect(withoutExtension.getFileName()).toBe('mi-cartera.cartera');
    expect(withoutExtension.getDashboard().fileName).toBe('mi-cartera.cartera');

    const withExtension = await openSession('MiCartera.CARTERA');
    const preserved = await withExtension.save();
    expect(preserved.fileName).toBe('MiCartera.CARTERA');
    expect(withExtension.getFileName()).toBe('MiCartera.CARTERA');
    expect(withExtension.getDashboard().fileName).toBe('MiCartera.CARTERA');
  });

  it('never writes the document or passphrase to browser storage', async () => {
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('sessionStorage', session);

    const carteraSession = await openSession();
    await carteraSession.save();

    const created = CarteraSession.create({
      fileName: 'nueva',
      passphrase: PASSPHRASE,
    });
    await created.save();

    expect(local.length).toBe(0);
    expect(session.length).toBe(0);
    expect(local.getItem(PASSPHRASE)).toBeNull();
    expect(session.getItem(PASSPHRASE)).toBeNull();
  });
});

describe('CarteraSession protection', () => {
  it('creates, saves and reopens a plain session without a passphrase', async () => {
    const session = CarteraSession.create({ fileName: 'libre', passphrase: null });
    expect(session.isProtected()).toBe(false);

    const saved = await session.save();
    expect(JSON.parse(saved.text)).toMatchObject({ encryption: 'none', format: 'cartera' });
    expect(saved.text).not.toContain('passphrase');

    const reopened = await CarteraSession.open({ fileName: 'libre.cartera', fileText: saved.text });
    expect(reopened.isProtected()).toBe(false);
    expect(reopened.isDirty()).toBe(false);
  });

  it('requires a passphrase to open an encrypted file', async () => {
    await expect(
      CarteraSession.open({ fileName: 'x.cartera', fileText }),
    ).rejects.toBeInstanceOf(CarteraError);
  });

  it('adds a passphrase to a plain session and encrypts the next save', async () => {
    const session = CarteraSession.create({ fileName: 'libre', passphrase: null });
    expect(() => session.setPassphrase('short')).toThrow(CarteraError);
    expect(session.isProtected()).toBe(false);

    await session.save();
    expect(session.isDirty()).toBe(false);
    session.setPassphrase(PASSPHRASE);
    expect(session.isProtected()).toBe(true);
    expect(session.isDirty()).toBe(true);

    const saved = await session.save();
    expect(JSON.parse(saved.text)).toHaveProperty('kdf');
    await expect(decryptCartera(saved.text, PASSPHRASE)).resolves.toBeDefined();
  });

  it('removes the passphrase and saves a plain file', async () => {
    const session = await openSession();
    expect(session.isProtected()).toBe(true);
    session.removePassphrase();
    expect(session.isProtected()).toBe(false);
    expect(session.isDirty()).toBe(true);

    const saved = await session.save();
    expect(JSON.parse(saved.text).encryption).toBe('none');
  });
});
