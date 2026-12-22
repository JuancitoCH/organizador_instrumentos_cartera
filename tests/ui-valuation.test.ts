import { TEST_PASSPHRASE } from './support/passphrase';
import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  createEmptyCartera,
  decryptCartera,
  validateCarteraDocument,
  type CarteraDocument,
} from '../src/infrastructure/persistence/cartera-file';
import { buildDashboard } from '../src/application/queries/dashboard';
import { applyOperation, type OperationInput } from '../src/application/use-cases/operations';
import { CarteraSession } from '../src/presentation/session';
import {
  applyValuation,
  buildValuationDraft,
  ValuationInputError,
  type ValuationInput,
  type ValuationOptions,
} from '../src/application/use-cases/valuation';

const CREATED_AT = '2026-10-20T12:00:00.000Z';
const TODAY = '2026-10-28';
const NOW = '2026-10-28T12:00:00.000Z';
const PASSPHRASE = TEST_PASSPHRASE;
const OPTS: ValuationOptions = { today: TODAY, now: NOW };

const NEW_IOL = { kind: 'new', name: 'IOL' } as const;
const NEW_AAPL = {
  kind: 'new',
  ticker: 'AAPL',
  name: 'Apple CEDEAR',
  type: 'cedear',
  currency: 'ARS',
  quoteBasis: 'per_unit',
} as const;

function createDocument(): CarteraDocument {
  return createEmptyCartera(CREATED_AT);
}

function arsBuy(overrides: Partial<OperationInput> = {}): OperationInput {
  return {
    kind: 'buy',
    platform: NEW_IOL,
    instrument: NEW_AAPL,
    date: '2026-10-20',
    quantity: '10',
    price: '20000',
    fxRate: '1000',
    ...overrides,
  };
}

function usdBuy(overrides: Partial<OperationInput> = {}): OperationInput {
  return {
    kind: 'buy',
    platform: { kind: 'new', name: 'Bull' },
    instrument: {
      kind: 'new',
      ticker: 'MSFT',
      name: 'Microsoft',
      type: 'stock_us',
      currency: 'USD',
      quoteBasis: 'per_unit',
    },
    date: '2026-10-20',
    quantity: '10',
    price: '100',
    ...overrides,
  };
}

/** First ARS buy on 2026-10-20 with mark price 20000 and FX 1000. */
function firstArsDocument(): CarteraDocument {
  return applyOperation(createDocument(), arsBuy(), {
    today: '2026-10-20',
    now: CREATED_AT,
  }).document;
}

function firstUsdDocument(): CarteraDocument {
  return applyOperation(createDocument(), usdBuy(), {
    today: '2026-10-20',
    now: CREATED_AT,
  }).document;
}

function validInput(overrides: Partial<ValuationInput> = {}): ValuationInput {
  return {
    date: '2026-10-27',
    prices: { 'inst-aapl': '24200' },
    fxRates: { 'plat-iol': '1100' },
    ...overrides,
  };
}

function expectInputError(action: () => unknown): ValuationInputError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ValuationInputError);
    return error as ValuationInputError;
  }
  throw new Error('Expected a ValuationInputError');
}

describe('buildValuationDraft', () => {
  it('describes the instruments and platforms of a first ARS buy', () => {
    const document = firstArsDocument();
    const draft = buildValuationDraft(document);

    expect(draft.date).toBe('2026-10-20');
    expect(draft.instruments).toEqual([
      {
        id: 'inst-aapl',
        ticker: 'AAPL',
        name: 'Apple CEDEAR',
        platformNames: ['IOL'],
        currency: 'ARS',
        unitLabel: 'CEDEARs',
        currentPrice: '20000',
      },
    ]);
    expect(draft.platforms).toEqual([
      { id: 'plat-iol', name: 'IOL', requiresFx: true, currentFxRate: '1000' },
    ]);
    expect(draft.platforms.every((platform) => platform.requiresFx)).toBe(true);
    expect(draft.globalFx).toBeNull();
  });

  it('does not prefill a platform override that loses to a newer global rate', () => {
    const document = validateCarteraDocument({
      ...firstArsDocument(),
      valuationAsOf: TODAY,
      fxRates: [
        { date: '2026-10-20', platformId: 'plat-iol', arsPerUsd: '1000', source: 'manual' },
      ],
      globalFx: { date: '2026-10-27', arsPerUsd: '1600', source: 'manual' },
    });

    const draft = buildValuationDraft(document);

    expect(draft.platforms[0]?.currentFxRate).toBeNull();
    expect(draft.globalFx).toEqual({
      rate: '1600',
      date: '2026-10-27',
      source: 'manual',
    });
  });

  it('lists platforms sharing one instrument once with per-platform FX needs', () => {
    const document = firstArsDocument();
    document.platforms.push({ id: 'plat-bull', name: 'Bull' });
    document.positions.push({
      id: 'pos-aapl-bull',
      instrumentId: 'inst-aapl',
      platformId: 'plat-bull',
    });
    const draft = buildValuationDraft(document);

    expect(draft.instruments).toHaveLength(1);
    expect(draft.instruments[0]?.id).toBe('inst-aapl');
    expect(draft.platforms).toEqual([
      { id: 'plat-iol', name: 'IOL', requiresFx: true, currentFxRate: '1000' },
      { id: 'plat-bull', name: 'Bull', requiresFx: false, currentFxRate: null },
    ]);
    expect(draft.platforms.filter((platform) => platform.requiresFx)).toHaveLength(1);
  });

  it('keeps USD platforms out of the FX requirement', () => {
    const draft = buildValuationDraft(firstUsdDocument());

    expect(draft.instruments).toEqual([
      {
        id: 'inst-msft',
        ticker: 'MSFT',
        name: 'Microsoft',
        platformNames: ['Bull'],
        currency: 'USD',
        unitLabel: 'acciones',
        currentPrice: '100',
      },
    ]);
    expect(draft.platforms).toEqual([
      { id: 'plat-bull', name: 'Bull', requiresFx: false, currentFxRate: null },
    ]);
  });
});

describe('applyValuation', () => {
  it('replaces the price and FX, advances valuation, and records one snapshot', () => {
    const first = firstArsDocument();
    const firstValuation = applyValuation(
      first,
      { date: '2026-10-20', prices: { 'inst-aapl': '20000' }, fxRates: { 'plat-iol': '1000' } },
      OPTS,
    );

    const result = applyValuation(firstValuation.document, validInput(), OPTS);
    const document = result.document;
    const dashboard = buildDashboard(document);

    expect(() => validateCarteraDocument(document)).not.toThrow();
    expect(document.valuationAsOf).toBe('2026-10-27');
    expect(document.updatedAt).toBe(NOW);
    expect(document.prices).toHaveLength(1);
    expect(document.prices[0]).toMatchObject({
      instrumentId: 'inst-aapl',
      date: '2026-10-27',
      price: '24200',
      currency: 'ARS',
      source: 'manual',
    });
    expect(
      document.fxRates.filter((rate) => rate.date === '2026-10-27'),
    ).toEqual([
      { date: '2026-10-27', platformId: 'plat-iol', arsPerUsd: '1100', source: 'manual' },
    ]);

    expect(
      document.snapshots.filter((entry) => entry.date === '2026-10-27'),
    ).toHaveLength(1);
    expect(result.snapshot.date).toBe('2026-10-27');
    expect(new Decimal(result.snapshot.totalValueUsd).toFixed(2)).toBe('220.00');

    expect(dashboard.holdings).toHaveLength(1);
    expect(dashboard.holdings[0]?.valueUsd.toFixed(2)).toBe('220.00');
    expect(dashboard.totalCostUsd.toFixed(2)).toBe('200.00');
    expect(dashboard.twrPct?.toFixed(2)).toBe('10.00');
    expect(dashboard.twrAsOf).toBe('2026-10-27');
  });

  it('uses the global ARS/USD rate when a platform FX is left blank', () => {
    const source = validateCarteraDocument({
      ...firstArsDocument(),
      globalFx: { date: '2026-10-20', arsPerUsd: '1500', source: 'manual' },
    });

    const result = applyValuation(
      source,
      { date: '2026-10-27', prices: { 'inst-aapl': '24200' }, fxRates: {} },
      OPTS,
    );

    expect(result.document.globalFx).toEqual({
      date: '2026-10-20',
      arsPerUsd: '1500',
      source: 'manual',
    });
    expect(result.document.fxRates).toEqual([]);
    expect(result.snapshot.fxByPlatform).toEqual({ 'plat-iol': '1500' });
    expect(new Decimal(result.snapshot.totalValueUsd).toFixed(2)).toBe('161.33');
  });

  it('lets an explicit platform FX override the global rate', () => {
    const source = validateCarteraDocument({
      ...firstArsDocument(),
      globalFx: { date: '2026-10-20', arsPerUsd: '1500', source: 'manual' },
    });

    const result = applyValuation(
      source,
      {
        date: '2026-10-27',
        prices: { 'inst-aapl': '24200' },
        fxRates: { 'plat-iol': '1200' },
        globalFx: '1600',
      },
      OPTS,
    );

    expect(result.document.globalFx?.arsPerUsd).toBe('1600');
    expect(result.document.fxRates).toContainEqual({
      date: '2026-10-27',
      platformId: 'plat-iol',
      arsPerUsd: '1200',
      source: 'manual',
    });
    expect(result.snapshot.fxByPlatform).toEqual({ 'plat-iol': '1200' });
  });

  it('stores the source of an explicitly selected online global FX rate', () => {
    const result = applyValuation(
      firstArsDocument(),
      validInput({ globalFx: '1600', globalFxSource: 'mep' }),
      OPTS,
    );

    expect(result.document.globalFx).toEqual({
      date: '2026-10-27',
      arsPerUsd: '1600',
      source: 'mep',
    });
  });

  it('records a net external flow and replaces it when the same date is revalued', () => {
    const dayOne = applyValuation(
      firstArsDocument(),
      {
        date: '2026-10-20',
        prices: { 'inst-aapl': '20000' },
        fxRates: { 'plat-iol': '1000' },
      },
      OPTS,
    );
    const dayTwo = applyValuation(
      dayOne.document,
      validInput({
        date: '2026-10-27',
        prices: { 'inst-aapl': '20000' },
        fxRates: { 'plat-iol': '1000' },
        cashUsd: '100',
        externalFlowUsd: '100',
        externalFlowNote: 'Aporte',
      }),
      OPTS,
    );

    expect(dayTwo.document.externalFlows).toEqual([
      {
        id: 'valuation-flow-2026-10-27',
        date: '2026-10-27',
        amountUsd: '100',
        note: 'Aporte',
      },
    ]);
    expect(new Decimal(dayTwo.snapshot.twr).toFixed(6)).toBe('0.000000');

    const corrected = applyValuation(
      dayTwo.document,
      validInput({ externalFlowUsd: '50' }),
      OPTS,
    );
    expect(corrected.document.externalFlows).toEqual([
      {
        id: 'valuation-flow-2026-10-27',
        date: '2026-10-27',
        amountUsd: '50',
      },
    ]);
  });

  it('shows the current global rate in the draft', () => {
    const source = validateCarteraDocument({
      ...firstArsDocument(),
      globalFx: { date: '2026-10-20', arsPerUsd: '1500', source: 'manual' },
    });

    expect(buildValuationDraft(source).globalFx).toEqual({
      rate: '1500',
      date: '2026-10-20',
      source: 'manual',
    });
  });

  it('rejects an invalid global ARS/USD rate', () => {
    const error = expectInputError(() =>
      applyValuation(firstArsDocument(), validInput({ globalFx: '0' }), OPTS),
    );

    expect(error.field).toBe('globalFx');
    expect(error.message).toBe('El ARS/USD global debe ser mayor a cero.');
  });

  it('applies a USD valuation without FX rows or FX metadata', () => {
    const source = firstUsdDocument();
    const result = applyValuation(
      source,
      { date: '2026-10-28', prices: { 'inst-msft': '120' }, fxRates: {} },
      OPTS,
    );

    expect(result.document.fxRates).toHaveLength(0);
    expect(result.snapshot.fxByPlatform).toEqual({});
    expect(result.snapshot.positions[0]?.fxSource).toBeUndefined();
    expect(result.snapshot.positions[0]?.fxStale).toBeUndefined();

    const dashboard = buildDashboard(result.document);
    expect(dashboard.holdings[0]?.fxRate).toBeNull();
    expect(dashboard.holdings[0]?.valueUsd.toFixed(2)).toBe('1200.00');
  });

  it('replaces the snapshot when the same date is applied again', () => {
    const first = firstArsDocument();
    const dayOne = applyValuation(
      first,
      { date: '2026-10-20', prices: { 'inst-aapl': '20000' }, fxRates: { 'plat-iol': '1000' } },
      OPTS,
    );
    const dayTwo = applyValuation(dayOne.document, validInput(), OPTS);
    const preserved = dayTwo.document.snapshots.find((entry) => entry.date === '2026-10-20');

    const reapplied = applyValuation(
      dayTwo.document,
      validInput({ prices: { 'inst-aapl': '25000' }, fxRates: { 'plat-iol': '1200' } }),
      OPTS,
    );

    expect(reapplied.document.snapshots.map((entry) => entry.date)).toEqual([
      '2026-10-20',
      '2026-10-27',
    ]);
    expect(
      reapplied.document.snapshots.filter((entry) => entry.date === '2026-10-27'),
    ).toHaveLength(1);
    expect(reapplied.document.snapshots.find((entry) => entry.date === '2026-10-20')).toEqual(
      preserved,
    );
    expect(new Decimal(reapplied.snapshot.totalValueUsd).toFixed(2)).toBe('208.33');
    expect(
      reapplied.document.prices.find((quote) => quote.instrumentId === 'inst-aapl')?.price,
    ).toBe('25000');
  });

  it('rejects missing, invalid, and zero prices without touching the source', () => {
    const source = firstArsDocument();
    const before = structuredClone(source);
    const cases: Array<{ name: string; input: ValuationInput }> = [
      { name: 'missing price', input: validInput({ prices: {} }) },
      { name: 'invalid price', input: validInput({ prices: { 'inst-aapl': 'abc' } }) },
      { name: 'zero price', input: validInput({ prices: { 'inst-aapl': '0' } }) },
    ];

    for (const { input } of cases) {
      const error = expectInputError(() => applyValuation(source, input, OPTS));
      expect(error.field).toBe('price:inst-aapl');
      expect(error.message).toBe('El precio de AAPL debe ser mayor a cero.');
      expect(source).toEqual(before);
      expect(source.snapshots).toHaveLength(0);
    }
  });

  it('rejects missing, invalid, and zero FX for ARS platforms', () => {
    const source = firstArsDocument();
    const before = structuredClone(source);
    const cases: Array<{ name: string; input: ValuationInput; message: string }> = [
      {
        name: 'missing FX',
        input: validInput({ fxRates: {} }),
        message: 'Ingresá el ARS/USD global o el tipo de cambio de IOL.',
      },
      {
        name: 'invalid FX',
        input: validInput({ fxRates: { 'plat-iol': 'abc' } }),
        message: 'El tipo de cambio de IOL debe ser mayor a cero.',
      },
      {
        name: 'zero FX',
        input: validInput({ fxRates: { 'plat-iol': '0' } }),
        message: 'El tipo de cambio de IOL debe ser mayor a cero.',
      },
    ];

    for (const { input, message } of cases) {
      const error = expectInputError(() => applyValuation(source, input, OPTS));
      expect(error.field).toBe('fx:plat-iol');
      expect(error.message).toBe(message);
      expect(source).toEqual(before);
      expect(source.snapshots).toHaveLength(0);
    }
  });

  it('rejects invalid, historical, and future valuation dates and negative cash', () => {
    const source = firstArsDocument();

    const invalid = expectInputError(() =>
      applyValuation(source, validInput({ date: '2026-02-30' }), OPTS),
    );
    expect(invalid.field).toBe('date');
    expect(invalid.message).toBe('Ingresá una fecha válida.');

    const historical = expectInputError(() =>
      applyValuation(source, validInput({ date: '2026-10-19' }), OPTS),
    );
    expect(historical.field).toBe('date');
    expect(historical.message).toBe(
      'La fecha no puede ser anterior a la última valuación.',
    );

    const future = expectInputError(() =>
      applyValuation(source, validInput({ date: '2026-10-29' }), OPTS),
    );
    expect(future.field).toBe('date');
    expect(future.message).toBe('La fecha no puede ser futura.');

    const cash = expectInputError(() =>
      applyValuation(source, validInput({ cashUsd: '-1' }), OPTS),
    );
    expect(cash.field).toBe('cash');
    expect(cash.message).toBe('El efectivo debe ser cero o mayor.');
  });

  it('values a cash-only portfolio', () => {
    const result = applyValuation(
      createDocument(),
      { date: '2026-10-27', cashUsd: '250', prices: {}, fxRates: {} },
      OPTS,
    );

    expect(result.document.cashUsd).toBe('250');
    expect(result.snapshot.totalValueUsd).toBe('250');
  });
});

describe('CarteraSession.applyValuation', () => {
  it('marks dirty, survives validation failures, and round-trips snapshot, TWR, and holdings', async () => {
    const clock = {
      toISOString: (): string => CREATED_AT,
      getFullYear: (): number => 2026,
      getMonth: (): number => 9,
      getDate: (): number => 20,
    };
    const session = CarteraSession.create({
      fileName: 'mi-cartera',
      passphrase: PASSPHRASE,
      now: clock,
    });

    session.recordOperation(arsBuy(), { today: '2026-10-20', now: CREATED_AT });
    session.applyValuation(
      { date: '2026-10-20', prices: { 'inst-aapl': '20000' }, fxRates: { 'plat-iol': '1000' } },
      OPTS,
    );
    const dashboard = session.applyValuation(validInput(), OPTS);

    expect(session.isDirty()).toBe(true);
    expect(dashboard.dirty).toBe(true);
    expect(dashboard.fileName).toBe('mi-cartera.cartera');
    expect(dashboard.holdings).toHaveLength(1);
    expect(dashboard.holdings[0]?.ticker).toBe('AAPL');
    expect(dashboard.holdings[0]?.valueUsd.toFixed(2)).toBe('220.00');
    expect(session.getDocument().snapshots).toHaveLength(2);

    const documentBeforeFailure = session.getDocument();
    const dashboardBeforeFailure = session.getDashboard();
    expect(() =>
      session.applyValuation(validInput({ prices: { 'inst-aapl': '0' } }), OPTS),
    ).toThrow(ValuationInputError);
    expect(session.getDocument()).toBe(documentBeforeFailure);
    expect(session.getDashboard()).toBe(dashboardBeforeFailure);
    expect(session.isDirty()).toBe(true);

    const saved = await session.save();
    expect(session.isDirty()).toBe(false);

    const decrypted = await decryptCartera(saved.text, PASSPHRASE);
    expect(decrypted).toEqual(session.getDocument());

    const reopened = await CarteraSession.open({
      fileName: saved.fileName,
      fileText: saved.text,
      passphrase: PASSPHRASE,
    });
    const reopenedDashboard = reopened.getDashboard();

    expect(reopened.getDocument()).toEqual(session.getDocument());
    expect(reopened.getDocument().snapshots.map((entry) => entry.date)).toEqual([
      '2026-10-20',
      '2026-10-27',
    ]);
    expect(reopenedDashboard.holdings[0]?.valueUsd.toFixed(2)).toBe('220.00');
    expect(reopenedDashboard.twrPct?.toFixed(2)).toBe('10.00');
    expect(reopenedDashboard.twrAsOf).toBe('2026-10-27');
  });
});
