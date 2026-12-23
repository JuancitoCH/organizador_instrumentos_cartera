import { TEST_PASSPHRASE } from './support/passphrase';
import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/domain/types';
import {
  createEmptyCartera,
  decryptCartera,
  validateCarteraDocument,
  type CarteraDocument,
} from '../src/infrastructure/persistence/cartera-file';
import { buildDashboard } from '../src/application/queries/dashboard';
import {
  applyOperation,
  buildOperationCatalog,
  buildOperationDraft,
  buildOperationLedger,
  deleteOperation,
  deriveUnit,
  OperationInputError,
  parseDecimalInput,
  updateOperation,
  type OperationInput,
  type OperationOptions,
} from '../src/application/use-cases/operations';
import { CarteraSession } from '../src/presentation/session';

const CREATED_AT = '2026-10-20T12:00:00.000Z';
const TODAY = '2026-10-28';
const OPTS: OperationOptions = {
  today: TODAY,
  now: '2026-10-28T12:00:00.000Z',
};
const PASSPHRASE = TEST_PASSPHRASE;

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

function withoutFx(input: OperationInput): OperationInput {
  const copy: OperationInput = { ...input };
  delete copy.fxRate;
  return copy;
}

function expectError(action: () => unknown): OperationInputError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(OperationInputError);
    return error as OperationInputError;
  }
  throw new Error('Expected an OperationInputError');
}

function snapshot(date: string): Snapshot {
  return {
    date,
    totalValueUsd: '0',
    totalCostUsd: '0',
    realizedPnlUsd: '0',
    unrealizedPnlUsd: '0',
    twr: '0',
    fxByPlatform: {},
    positions: [],
  };
}

describe('parseDecimalInput', () => {
  it('accepts es-AR and plain decimals and rejects malformed input', () => {
    expect(parseDecimalInput('1.234,56')?.toFixed(2)).toBe('1234.56');
    expect(parseDecimalInput('10.5')?.toFixed(2)).toBe('10.50');
    expect(parseDecimalInput(' 42 ')?.toFixed()).toBe('42');
    // Dots in groups of three are es-AR thousands, never decimals.
    expect(parseDecimalInput('28.560')?.toFixed()).toBe('28560');
    expect(parseDecimalInput('1.234.567')?.toFixed()).toBe('1234567');
    expect(parseDecimalInput('26,804')?.toFixed()).toBe('26.804');
    expect(parseDecimalInput('0.125')?.toFixed()).toBe('0.125');
    expect(parseDecimalInput('1234.567')?.toFixed()).toBe('1234.567');
    expect(parseDecimalInput('1,234.56')).toBeNull();
    expect(parseDecimalInput('12.34,5')).toBeNull();
    expect(parseDecimalInput('')).toBeNull();
    expect(parseDecimalInput('abc')).toBeNull();
    expect(parseDecimalInput('1e3')).toBeNull();
  });
});

describe('deriveUnit', () => {
  it('maps instrument types and quote bases to units', () => {
    expect(deriveUnit('cedear', 'per_unit')).toEqual({ unitKind: 'unit', unitLabel: 'CEDEARs' });
    expect(deriveUnit('stock_ar', 'per_unit')).toEqual({
      unitKind: 'unit',
      unitLabel: 'acciones',
    });
    expect(deriveUnit('stock_us', 'per_unit')).toEqual({
      unitKind: 'unit',
      unitLabel: 'acciones',
    });
    expect(deriveUnit('bond', 'per_100_vn')).toEqual({ unitKind: 'vn', unitLabel: 'VN' });
    expect(deriveUnit('note', 'percent_of_par')).toEqual({ unitKind: 'vn', unitLabel: 'VN' });
    expect(deriveUnit('fci', 'per_cuotaparte')).toEqual({
      unitKind: 'cuotaparte',
      unitLabel: 'cuotapartes',
    });
    expect(deriveUnit('other', 'per_100_vn')).toEqual({ unitKind: 'vn', unitLabel: 'VN' });
    expect(deriveUnit('other', 'per_cuotaparte')).toEqual({
      unitKind: 'cuotaparte',
      unitLabel: 'cuotapartes',
    });
  });
});

describe('applyOperation - first buy', () => {
  it('turns an empty document into a valid ARS holding', () => {
    const source = createDocument();
    const result = applyOperation(source, arsBuy(), OPTS);
    const document = result.document;

    expect(() => validateCarteraDocument(document)).not.toThrow();
    expect(document.valuationAsOf).toBe(TODAY);
    expect(source.valuationAsOf).toBe('2026-10-20');

    expect(document.platforms).toEqual([{ id: 'plat-iol', name: 'IOL' }]);
    expect(document.instruments).toHaveLength(1);
    expect(document.instruments[0]).toMatchObject({
      id: 'inst-aapl',
      ticker: 'AAPL',
      name: 'Apple CEDEAR',
      type: 'cedear',
      currency: 'ARS',
      unitKind: 'unit',
      unitLabel: 'CEDEARs',
      quoteBasis: 'per_unit',
      dataSource: 'data912',
      data912Panel: 'arg_cedears',
    });
    expect(document.positions).toEqual([
      { id: 'pos-inst-aapl-plat-iol', instrumentId: 'inst-aapl', platformId: 'plat-iol' },
    ]);

    const lot = document.lots[0];
    expect(lot).toMatchObject({
      positionId: 'pos-inst-aapl-plat-iol',
      side: 'buy',
      date: '2026-10-20',
      quantity: '10',
      price: '20000',
      currency: 'ARS',
      fxRate: '1000',
    });
    expect(lot?.id.startsWith('lot-')).toBe(true);

    expect(document.prices).toEqual([
      {
        instrumentId: 'inst-aapl',
        date: '2026-10-20',
        price: '20000',
        currency: 'ARS',
        source: 'manual',
        timestamp: '2026-10-28T12:00:00.000Z',
      },
    ]);
    expect(document.fxRates).toEqual([
      {
        date: '2026-10-20',
        platformId: 'plat-iol',
        arsPerUsd: '1000',
        source: 'manual',
      },
    ]);

    const dashboard = buildDashboard(document);
    expect(dashboard.holdings).toHaveLength(1);
    expect(dashboard.holdings[0]).toMatchObject({
      ticker: 'AAPL',
      platform: 'IOL',
      quantity: '10',
      price: '20000',
      currency: 'ARS',
      fxRate: '1000',
      unitLabel: 'CEDEARs',
    });
    expect(dashboard.holdings[0]?.valueUsd.toFixed(2)).toBe('200.00');
    expect(dashboard.holdings[0]?.costUsdDecimal.toFixed(2)).toBe('200.00');
  });

  it('links a new instrument to Data912 when the catalog panel is present', () => {
    const result = applyOperation(
      createDocument(),
      arsBuy({
        instrument: {
          ...NEW_AAPL,
          data912Panel: 'arg_cedears',
          data912Ticker: 'aapl',
        },
      }),
      OPTS,
    );

    expect(result.document.instruments[0]).toMatchObject({
      dataSource: 'data912',
      data912Panel: 'arg_cedears',
      data912Ticker: 'AAPL',
    });
  });

  it('uses the global ARS/USD rate when the operation FX is blank', () => {
    const source = validateCarteraDocument({
      ...createDocument(),
      globalFx: { date: '2026-10-20', arsPerUsd: '1000', source: 'manual' },
    });

    const result = applyOperation(source, withoutFx(arsBuy()), OPTS);
    const document = result.document;

    expect(document.lots[0]?.fxRate).toBe('1000');
    expect(document.fxRates).toEqual([]);
    expect(result.fxRate).toBeNull();
    expect(buildDashboard(document).holdings[0]?.valueUsd.toFixed(2)).toBe('200.00');
  });

  it('uses the effective platform FX when the operation FX is blank', () => {
    const first = applyOperation(createDocument(), arsBuy({ fxRate: '900' }), {
      today: '2026-10-20',
      now: '2026-10-20T12:00:00.000Z',
    });
    const source = validateCarteraDocument({
      ...first.document,
      fxRates: [
        { date: '2026-10-20', platformId: first.platform.id, arsPerUsd: '900', source: 'manual' },
        { date: '2026-10-27', platformId: first.platform.id, arsPerUsd: '1100', source: 'manual' },
      ],
      globalFx: { date: '2026-10-25', arsPerUsd: '1000', source: 'manual' },
    });

    const result = applyOperation(
      source,
      withoutFx(
        arsBuy({
          platform: { kind: 'existing', id: first.platform.id },
          instrument: { kind: 'existing', id: first.instrument.id },
          date: '2026-10-28',
        }),
      ),
      OPTS,
    );

    expect(result.document.lots[result.document.lots.length - 1]?.fxRate).toBe('1100');
    expect(result.document.fxRates).toHaveLength(2);
    expect(buildDashboard(result.document).holdings[0]?.fxRate).toBe('1100');
  });

  it('does not write an fxRate for a USD buy', () => {
    const result = applyOperation(createDocument(), usdBuy(), OPTS);
    const document = result.document;

    expect(document.instruments[0]).toMatchObject({
      currency: 'USD',
      unitKind: 'unit',
      unitLabel: 'acciones',
    });
    expect(document.lots[0]?.currency).toBe('USD');
    expect(document.lots[0]?.fxRate).toBeUndefined();
    expect(document.fxRates).toEqual([]);

    const dashboard = buildDashboard(document);
    expect(dashboard.holdings).toHaveLength(1);
    expect(dashboard.holdings[0]?.valueUsd.toFixed(2)).toBe('1000.00');
    expect(dashboard.holdings[0]?.fxRate).toBeNull();
  });

  it('uses the manual mark price for the quote and keeps the trade price on the lot', () => {
    const result = applyOperation(createDocument(), arsBuy({ markPrice: '25000' }), OPTS);

    expect(result.document.lots[0]?.price).toBe('20000');
    expect(result.document.prices[0]?.price).toBe('25000');
    expect(result.price.price).toBe('25000');
    expect(buildDashboard(result.document).holdings[0]?.valueUsd.toFixed(2)).toBe('250.00');
  });

  it('dates a blank-mark quote at the trade date instead of today', () => {
    const result = applyOperation(
      createDocument(),
      arsBuy({ date: '2026-10-01', price: '20000' }),
      OPTS,
    );

    expect(result.document.prices[0]).toMatchObject({
      date: '2026-10-01',
      price: '20000',
    });
    expect(result.document.valuationAsOf).toBe(TODAY);
    expect(buildDashboard(result.document).holdings[0]?.priceDate).toBe('2026-10-01');
  });

  it('canonicalizes es-AR numbers and omits blank optional fields', () => {
    const result = applyOperation(
      createDocument(),
      arsBuy({ quantity: '1,5', price: '20.000,50', fxRate: '1.000,00', fees: '0', notes: '  ' }),
      OPTS,
    );
    const lot = result.document.lots[0];

    expect(lot?.quantity).toBe('1.5');
    expect(lot?.price).toBe('20000.5');
    expect(lot?.fxRate).toBe('1000');
    expect(lot?.fees).toBe('0');
    expect(lot?.notes).toBeUndefined();
  });
});

describe('applyOperation - reuse and cost bases', () => {
  it('reuses platform, instrument, and position for a second buy', () => {
    const first = applyOperation(createDocument(), arsBuy(), OPTS);
    const second = applyOperation(
      first.document,
      {
        kind: 'buy',
        platform: { kind: 'existing', id: first.platform.id },
        instrument: { kind: 'existing', id: first.instrument.id },
        date: '2026-10-21',
        quantity: '5',
        price: '21000',
        fxRate: '1050',
        markPrice: '21000',
      },
      OPTS,
    );
    const document = second.document;

    expect(document.platforms).toHaveLength(1);
    expect(document.instruments).toHaveLength(1);
    expect(document.positions).toHaveLength(1);
    expect(document.lots).toHaveLength(2);
    expect(new Set(document.lots.map((lot) => lot.id)).size).toBe(2);
    expect(document.prices).toHaveLength(1);
    expect(document.prices[0]?.price).toBe('21000');

    const dashboard = buildDashboard(document);
    expect(dashboard.holdings[0]?.quantity).toBe('15');
    expect(dashboard.holdings[0]?.costUsdDecimal.toFixed(2)).toBe('300.00');
  });

  it('creates a second position on a new platform while sharing the instrument price', () => {
    const first = applyOperation(createDocument(), arsBuy(), OPTS);
    const second = applyOperation(
      first.document,
      arsBuy({
        platform: { kind: 'new', name: 'Bull' },
        instrument: { kind: 'existing', id: first.instrument.id },
      }),
      OPTS,
    );
    const document = second.document;

    expect(document.platforms).toHaveLength(2);
    expect(document.instruments).toHaveLength(1);
    expect(document.positions).toHaveLength(2);
    expect(document.prices).toHaveLength(1);
    expect(document.fxRates).toHaveLength(2);
    expect(new Set(document.positions.map((position) => position.instrumentId))).toEqual(
      new Set([first.instrument.id]),
    );

    const dashboard = buildDashboard(document);
    expect(dashboard.holdings).toHaveLength(2);
    expect(dashboard.holdings.map((holding) => holding.platform)).toEqual(['IOL', 'Bull']);
    expect(dashboard.holdings[0]?.price).toBe(dashboard.holdings[1]?.price);
  });

  it('computes per_100_vn cost', () => {
    const result = applyOperation(
      createDocument(),
      {
        kind: 'buy',
        platform: NEW_IOL,
        instrument: {
          kind: 'new',
          ticker: 'AL30',
          name: 'Bonar 2030',
          type: 'bond',
          currency: 'ARS',
          quoteBasis: 'per_100_vn',
        },
        date: '2026-10-20',
        quantity: '10000',
        price: '15700',
        fxRate: '1570',
      },
      OPTS,
    );

    expect(result.document.instruments[0]?.unitLabel).toBe('VN');
    expect(buildDashboard(result.document).holdings[0]?.costUsdDecimal.toFixed(2)).toBe('1000.00');
    expect(buildDashboard(result.document).holdings[0]?.priceUnitLabel).toBe('por 100 VN');
  });

  it('computes percent_of_par cost', () => {
    const result = applyOperation(
      createDocument(),
      {
        kind: 'buy',
        platform: { kind: 'new', name: 'Bull' },
        instrument: {
          kind: 'new',
          ticker: 'BBA27',
          name: 'Bono BBA27',
          type: 'note',
          currency: 'USD',
          quoteBasis: 'percent_of_par',
        },
        date: '2026-10-20',
        quantity: '5000',
        price: '106',
      },
      OPTS,
    );

    expect(result.document.instruments[0]?.unitLabel).toBe('VN');
    expect(buildDashboard(result.document).holdings[0]?.costUsdDecimal.toFixed(2)).toBe('5300.00');
    expect(buildDashboard(result.document).holdings[0]?.priceUnitLabel).toBe(
      '% del valor nominal',
    );
  });
});

describe('applyOperation - validation', () => {
  it('rejects a blank platform name', () => {
    const error = expectError(() =>
      applyOperation(createDocument(), arsBuy({ platform: { kind: 'new', name: '   ' } }), OPTS),
    );

    expect(error.field).toBe('platform');
    expect(error.message).toBe('Ingresá un nombre de plataforma.');
  });

  it('rejects a duplicate platform name case-insensitively', () => {
    const first = applyOperation(createDocument(), arsBuy(), OPTS);
    const error = expectError(() =>
      applyOperation(
        first.document,
        arsBuy({
          platform: { kind: 'new', name: 'iol' },
          instrument: {
            kind: 'new',
            ticker: 'MSFT',
            name: 'Microsoft',
            type: 'stock_us',
            currency: 'USD',
            quoteBasis: 'per_unit',
          },
        }),
        OPTS,
      ),
    );

    expect(error.field).toBe('platform');
    expect(error.message).toBe('Ya existe una plataforma con ese nombre.');
  });

  it('rejects a blank ticker', () => {
    const error = expectError(() =>
      applyOperation(
        createDocument(),
        arsBuy({
          instrument: {
            kind: 'new',
            ticker: '   ',
            name: 'Apple',
            type: 'cedear',
            currency: 'ARS',
            quoteBasis: 'per_unit',
          },
        }),
        OPTS,
      ),
    );

    expect(error.field).toBe('instrument');
    expect(error.message).toBe('Ingresá el ticker.');
  });

  it('rejects a duplicate ticker case-insensitively', () => {
    const first = applyOperation(createDocument(), arsBuy(), OPTS);
    const error = expectError(() =>
      applyOperation(
        first.document,
        arsBuy({
          platform: { kind: 'new', name: 'Bull' },
          instrument: {
            kind: 'new',
            ticker: 'aapl',
            name: 'Apple duplicated',
            type: 'cedear',
            currency: 'ARS',
            quoteBasis: 'per_unit',
          },
        }),
        OPTS,
      ),
    );

    expect(error.field).toBe('instrument');
    expect(error.message).toBe('Ya existe un instrumento con ese ticker.');
  });

  it('rejects unknown existing references', () => {
    const platformError = expectError(() =>
      applyOperation(
        createDocument(),
        arsBuy({ platform: { kind: 'existing', id: 'missing' } }),
        OPTS,
      ),
    );
    expect(platformError.field).toBe('platform');

    const instrumentError = expectError(() =>
      applyOperation(
        createDocument(),
        arsBuy({ instrument: { kind: 'existing', id: 'missing' } }),
        OPTS,
      ),
    );
    expect(instrumentError.field).toBe('instrument');
  });

  const invalidInputs: Array<{
    name: string;
    build: (base: OperationInput) => OperationInput;
    field: string;
    message: string;
  }> = [
    {
      name: 'quantity 0',
      build: (base) => ({ ...base, quantity: '0' }),
      field: 'quantity',
      message: 'La cantidad debe ser mayor a cero.',
    },
    {
      name: 'quantity -1',
      build: (base) => ({ ...base, quantity: '-1' }),
      field: 'quantity',
      message: 'La cantidad debe ser mayor a cero.',
    },
    {
      name: 'quantity abc',
      build: (base) => ({ ...base, quantity: 'abc' }),
      field: 'quantity',
      message: 'La cantidad debe ser mayor a cero.',
    },
    {
      name: 'price 0',
      build: (base) => ({ ...base, price: '0' }),
      field: 'price',
      message: 'El precio debe ser mayor a cero.',
    },
    {
      name: 'price abc',
      build: (base) => ({ ...base, price: 'abc' }),
      field: 'price',
      message: 'El precio debe ser mayor a cero.',
    },
    {
      name: 'negative fees',
      build: (base) => ({ ...base, fees: '-1' }),
      field: 'fees',
      message: 'Las comisiones no pueden ser negativas.',
    },
    {
      name: 'invalid fees',
      build: (base) => ({ ...base, fees: 'abc' }),
      field: 'fees',
      message: 'Las comisiones deben ser un número válido.',
    },
    {
      name: 'ARS without FX',
      build: (base) => withoutFx(base),
      field: 'fxRate',
      message: 'Ingresá el FX o configurá el ARS/USD global en Valuación.',
    },
    {
      name: 'FX 0',
      build: (base) => ({ ...base, fxRate: '0' }),
      field: 'fxRate',
      message: 'El FX debe ser mayor a cero.',
    },
    {
      name: 'FX abc',
      build: (base) => ({ ...base, fxRate: 'abc' }),
      field: 'fxRate',
      message: 'El FX debe ser mayor a cero.',
    },
    {
      name: 'invalid date',
      build: (base) => ({ ...base, date: '2026-02-30' }),
      field: 'date',
      message: 'Ingresá una fecha válida.',
    },
    {
      name: 'future date',
      build: (base) => ({ ...base, date: '2026-10-29' }),
      field: 'date',
      message: 'La fecha no puede ser futura.',
    },
    {
      name: 'mark price 0',
      build: (base) => ({ ...base, markPrice: '0' }),
      field: 'markPrice',
      message: 'El precio de referencia debe ser mayor a cero.',
    },
  ];

  it.each(invalidInputs)('rejects $name', ({ build, field, message }) => {
    const error = expectError(() =>
      applyOperation(createDocument(), build(arsBuy()), OPTS),
    );

    expect(error.field).toBe(field);
    expect(error.message).toBe(message);
  });

  it('explains when the global FX is later than the trade date', () => {
    const source = validateCarteraDocument({
      ...createDocument(),
      globalFx: { date: '2026-10-25', arsPerUsd: '1000', source: 'manual' },
    });

    const error = expectError(() =>
      applyOperation(source, withoutFx(arsBuy({ date: '2026-10-20' })), OPTS),
    );

    expect(error.field).toBe('fxRate');
    expect(error.message).toBe(
      'El FX disponible es posterior a la fecha de la operación. Ingresá el FX de ese día o corregí la fecha.',
    );
  });
});

describe('applyOperation - document updates', () => {
  it('preserves the current quote when adding a backdated operation without a mark', () => {
    const first = applyOperation(createDocument(), arsBuy({ markPrice: '25000' }), OPTS);
    const result = applyOperation(
      first.document,
      arsBuy({
        platform: { kind: 'existing', id: first.platform.id },
        instrument: { kind: 'existing', id: first.instrument.id },
        date: '2026-10-21',
        price: '19000',
        fxRate: '950',
      }),
      OPTS,
    );

    expect(result.document.prices).toEqual(first.document.prices);
    expect(result.document.prices[0]).toMatchObject({ date: TODAY, price: '25000' });
    expect(buildDashboard(result.document).holdings[0]?.price).toBe('25000');
  });

  it('upserts price and FX, advances valuation, rebuilds snapshots, and preserves data', () => {
    const first = applyOperation(
      createDocument(),
      arsBuy({ date: '2026-10-20', markPrice: '21000' }),
      { today: '2026-10-20', now: '2026-10-20T12:00:00.000Z' },
    );

    const source = first.document;
    source.cashUsd = '123.45';
    source.settings.theme = 'dark';
    source.externalFlows.push({ id: 'flow-1', date: '2026-10-02', amountUsd: '50' });
    source.snapshots = [snapshot('2026-10-01'), snapshot('2026-10-20'), snapshot('2026-10-27')];
    source.fxRates.push(
      { date: '2026-10-01', platformId: first.platform.id, arsPerUsd: '900', source: 'manual' },
      { date: '2026-10-28', platformId: first.platform.id, arsPerUsd: '950', source: 'manual' },
    );

    const before = JSON.parse(JSON.stringify(source)) as CarteraDocument;
    const result = applyOperation(
      source,
      arsBuy({
        platform: { kind: 'existing', id: first.platform.id },
        instrument: { kind: 'existing', id: first.instrument.id },
        date: '2026-10-20',
        quantity: '1',
        price: '200',
        fxRate: '1000',
        markPrice: '250',
      }),
      OPTS,
    );
    const document = result.document;

    expect(JSON.parse(JSON.stringify(source))).toEqual(before);

    expect(document.valuationAsOf).toBe(TODAY);
    expect(document.updatedAt).toBe('2026-10-28T12:00:00.000Z');
    expect(document.prices).toHaveLength(1);
    expect(document.prices[0]).toMatchObject({ date: TODAY, price: '250' });
    expect(document.fxRates).toHaveLength(3);
    expect(
      document.fxRates.find((rate) => rate.date === TODAY)?.arsPerUsd,
    ).toBe('950');
    expect(
      document.fxRates.find((rate) => rate.date === '2026-10-01')?.arsPerUsd,
    ).toBe('900');
    expect(
      document.fxRates.find((rate) => rate.date === '2026-10-20')?.arsPerUsd,
    ).toBe('1000');

    expect(document.snapshots.map((entry) => entry.date)).toEqual([
      '2026-10-01',
      '2026-10-20',
      '2026-10-27',
    ]);
    expect(document.cashUsd).toBe('123.45');
    expect(document.settings.theme).toBe('dark');
    expect(document.externalFlows).toEqual([
      { id: 'flow-1', date: '2026-10-02', amountUsd: '50' },
    ]);
  });

  it('keeps more than one FX date but only one rate per mark date', () => {
    const first = applyOperation(createDocument(), arsBuy(), {
      today: '2026-10-20',
      now: '2026-10-20T12:00:00.000Z',
    });
    const second = applyOperation(
      first.document,
      arsBuy({
        platform: { kind: 'existing', id: first.platform.id },
        instrument: { kind: 'existing', id: first.instrument.id },
        date: '2026-10-25',
        fxRate: '1100',
      }),
      OPTS,
    );

    expect(second.document.fxRates).toHaveLength(2);
    expect(second.document.fxRates.map((rate) => rate.date).sort()).toEqual([
      '2026-10-20',
      '2026-10-25',
    ]);
  });
});

describe('buildOperationCatalog', () => {
  it('returns serializable platforms and instruments with current price and FX', () => {
    const result = applyOperation(createDocument(), arsBuy(), OPTS);
    const catalog = buildOperationCatalog(result.document);

    expect(catalog.platforms).toEqual([
      {
        id: 'plat-iol',
        name: 'IOL',
        label: 'IOL',
        latestFxRate: '1000',
        latestFxDate: '2026-10-20',
        latestFxSource: 'platform',
      },
    ]);
    expect(catalog.instruments).toEqual([
      {
        id: 'inst-aapl',
        ticker: 'AAPL',
        name: 'Apple CEDEAR',
        label: 'AAPL · Apple CEDEAR',
        type: 'cedear',
        currency: 'ARS',
        quoteBasis: 'per_unit',
        unitKind: 'unit',
        unitLabel: 'CEDEARs',
        latestPrice: '20000',
        latestPriceDate: '2026-10-20',
      },
    ]);
    expect(catalog.globalFxRate).toBeNull();
    expect(catalog.globalFxDate).toBeNull();
    expect(JSON.parse(JSON.stringify(catalog))).toEqual(catalog);
  });
});

describe('CarteraSession.recordOperation', () => {
  it('applies a buy, marks the session dirty, and survives save/reopen', async () => {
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

    const dashboard = session.recordOperation(arsBuy(), OPTS);

    expect(session.isDirty()).toBe(true);
    expect(dashboard.dirty).toBe(true);
    expect(dashboard.fileName).toBe('mi-cartera.cartera');
    expect(dashboard.holdings).toHaveLength(1);
    expect(dashboard.holdings[0]?.ticker).toBe('AAPL');
    expect(dashboard.holdings[0]?.valueUsd.toFixed(2)).toBe('200.00');

    const documentBeforeFailure = session.getDocument();
    const dashboardBeforeFailure = session.getDashboard();
    expect(() =>
      session.recordOperation(arsBuy({ quantity: '0' }), OPTS),
    ).toThrow(OperationInputError);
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
    expect(reopened.getDocument()).toEqual(session.getDocument());
    expect(reopened.getDashboard().holdings).toHaveLength(1);
    expect(reopened.getDashboard().holdings[0]?.ticker).toBe('AAPL');
  });
});

describe('applyOperation - sells', () => {
  function buy(): CarteraDocument {
    return applyOperation(createDocument(), arsBuy(), {
      today: '2026-10-20',
      now: '2026-10-20T12:00:00.000Z',
    }).document;
  }

  function sell(overrides: Partial<OperationInput> = {}): OperationInput {
    const source = buy();
    return {
      kind: 'sell',
      platform: { kind: 'existing', id: source.platforms[0]!.id },
      instrument: { kind: 'existing', id: source.instruments[0]!.id },
      date: '2026-10-25',
      quantity: '4',
      price: '21000',
      fxRate: '1000',
      ...overrides,
    };
  }

  it('records a sell and reduces the holding', () => {
    const source = buy();
    const result = applyOperation(source, sell(), OPTS);

    expect(result.lot.side).toBe('sell');
    expect(result.document.lots).toHaveLength(2);
    expect(result.document.positions).toHaveLength(1);
    expect(buildDashboard(result.document).holdings[0]?.quantity).toBe('6');
  });

  it('rejects a sell without an existing position', () => {
    const error = expectError(() =>
      applyOperation(
        createDocument(),
        {
          ...arsBuy(),
          kind: 'sell',
          date: '2026-10-20',
        },
        OPTS,
      ),
    );

    expect(error.field).toBe('instrument');
  });

  it('rejects an oversell at the trade date', () => {
    const error = expectError(() =>
      applyOperation(
        buy(),
        sell({ date: '2026-10-19' }),
        OPTS,
      ),
    );

    expect(error.field).toBe('quantity');
  });

  it('rejects a sell larger than the available quantity', () => {
    const error = expectError(() =>
      applyOperation(buy(), sell({ quantity: '11' }), OPTS),
    );

    expect(error.field).toBe('quantity');
  });
});

describe('updateOperation', () => {
  it('replaces a lot, preserves the current quote, and rebuilds snapshots', () => {
    const first = applyOperation(
      createDocument(),
      arsBuy({ markPrice: '21000' }),
      { today: '2026-10-20', now: '2026-10-20T12:00:00.000Z' },
    );
    const source = first.document;
    source.snapshots = [
      snapshot('2026-10-01'),
      snapshot('2026-10-20'),
      snapshot('2026-10-27'),
    ];
    const lotId = source.lots[0]!.id;

    const result = updateOperation(
      source,
      lotId,
      {
        ...arsBuy({
          platform: { kind: 'existing', id: first.platform.id },
          instrument: { kind: 'existing', id: first.instrument.id },
          date: '2026-10-19',
          quantity: '5',
          price: '19000',
        }),
      },
      OPTS,
    );

    expect(result.document.lots).toHaveLength(1);
    expect(result.document.lots[0]).toMatchObject({
      id: lotId,
      date: '2026-10-19',
      quantity: '5',
      price: '19000',
    });
    expect(result.document.positions).toHaveLength(1);
    expect(result.document.prices[0]?.price).toBe('21000');
    expect(result.document.snapshots.map((entry) => entry.date)).toEqual([
      '2026-10-01',
      '2026-10-20',
      '2026-10-27',
    ]);
  });

  it('rejects an edit that leaves an oversell and keeps the source intact', () => {
    const bought = applyOperation(createDocument(), arsBuy(), {
      today: '2026-10-20',
      now: '2026-10-20T12:00:00.000Z',
    });
    const sold = applyOperation(
      bought.document,
      {
        kind: 'sell',
        platform: { kind: 'existing', id: bought.platform.id },
        instrument: { kind: 'existing', id: bought.instrument.id },
        date: '2026-10-25',
        quantity: '6',
        price: '21000',
        fxRate: '1000',
      },
      OPTS,
    );
    const buyLotId = sold.document.lots.find((lot) => lot.side === 'buy')!.id;
    const before = JSON.parse(JSON.stringify(sold.document)) as CarteraDocument;

    expect(() =>
      updateOperation(
        sold.document,
        buyLotId,
        {
          ...arsBuy({
            platform: { kind: 'existing', id: bought.platform.id },
            instrument: { kind: 'existing', id: bought.instrument.id },
            quantity: '5',
          }),
        },
        OPTS,
      ),
    ).toThrow(OperationInputError);
    expect(sold.document).toEqual(before);
  });

  it('can change a buy into a sell when the position covers it', () => {
    const first = applyOperation(createDocument(), arsBuy(), {
      today: '2026-10-20',
      now: '2026-10-20T12:00:00.000Z',
    });
    const second = applyOperation(
      first.document,
      arsBuy({
        platform: { kind: 'existing', id: first.platform.id },
        instrument: { kind: 'existing', id: first.instrument.id },
        date: '2026-10-25',
        quantity: '2',
        price: '21000',
      }),
      OPTS,
    );
    const lotId = second.document.lots[1]!.id;

    const result = updateOperation(
      second.document,
      lotId,
      arsBuy({
        kind: 'sell',
        platform: { kind: 'existing', id: first.platform.id },
        instrument: { kind: 'existing', id: first.instrument.id },
        date: '2026-10-25',
        quantity: '2',
        price: '21000',
      }),
      OPTS,
    );

    expect(result.document.lots.map((lot) => lot.side)).toEqual(['buy', 'sell']);
    expect(buildDashboard(result.document).holdings[0]?.quantity).toBe('8');
  });
});

describe('deleteOperation', () => {
  it('removes the lot and its empty position, preserves the quote, and rebuilds snapshots', () => {
    const first = applyOperation(
      createDocument(),
      arsBuy({ markPrice: '21000' }),
      { today: '2026-10-20', now: '2026-10-20T12:00:00.000Z' },
    );
    const source = first.document;
    source.snapshots = [
      snapshot('2026-10-01'),
      snapshot('2026-10-20'),
      snapshot('2026-10-27'),
    ];
    const lotId = source.lots[0]!.id;

    const result = deleteOperation(source, lotId, OPTS);

    expect(result.positionRemoved).toBe(true);
    expect(result.document.lots).toHaveLength(0);
    expect(result.document.positions).toHaveLength(0);
    expect(result.document.prices).toHaveLength(1);
    expect(result.document.snapshots.map((entry) => entry.date)).toEqual([
      '2026-10-01',
      '2026-10-20',
      '2026-10-27',
    ]);
  });

  it('rejects deleting a buy that would leave a later oversell', () => {
    const first = applyOperation(createDocument(), arsBuy(), {
      today: '2026-10-20',
      now: '2026-10-20T12:00:00.000Z',
    });
    const second = applyOperation(
      first.document,
      {
        kind: 'sell',
        platform: { kind: 'existing', id: first.platform.id },
        instrument: { kind: 'existing', id: first.instrument.id },
        date: '2026-10-25',
        quantity: '4',
        price: '21000',
        fxRate: '1000',
      },
      OPTS,
    );
    const buyLotId = second.document.lots.find((lot) => lot.side === 'buy')!.id;

    expect(() => deleteOperation(second.document, buyLotId, OPTS)).toThrow(
      OperationInputError,
    );
  });
});

describe('operation ledger and edit draft', () => {
  it('lists operations newest first and exposes editable values', () => {
    const first = applyOperation(createDocument(), arsBuy({ date: '2026-10-20' }), {
      today: '2026-10-20',
      now: '2026-10-20T12:00:00.000Z',
    });
    const second = applyOperation(
      first.document,
      arsBuy({
        platform: { kind: 'existing', id: first.platform.id },
        instrument: { kind: 'existing', id: first.instrument.id },
        date: '2026-10-25',
        quantity: '3',
        price: '21000',
      }),
      OPTS,
    );
    const ledger = buildOperationLedger(second.document);

    expect(ledger).toHaveLength(2);
    expect(ledger[0]?.date).toBe('2026-10-25');
    expect(ledger[0]).toMatchObject({
      side: 'buy',
      ticker: 'AAPL',
      platform: 'IOL',
      quantity: '3',
      price: '21000',
      currency: 'ARS',
    });

    const draft = buildOperationDraft(second.document, ledger[0]!.id);
    expect(draft).toMatchObject({
      side: 'buy',
      platformId: first.platform.id,
      instrumentId: first.instrument.id,
      date: '2026-10-25',
      quantity: '3',
      price: '21000',
      fxRate: '1000',
    });
    expect(buildOperationDraft(second.document, 'missing')).toBeNull();
  });
});

describe('CarteraSession.updateOperation and deleteOperation', () => {
  it('updates and deletes lots atomically and keeps failed attempts untouched', () => {
    const session = CarteraSession.create({
      fileName: 'mi-cartera',
      passphrase: PASSPHRASE,
      now: {
        toISOString: (): string => CREATED_AT,
        getFullYear: (): number => 2026,
        getMonth: (): number => 9,
        getDate: (): number => 20,
      },
    });
    session.recordOperation(arsBuy(), OPTS);

    const document = session.getDocument();
    const platform = document.platforms[0]!;
    const instrument = document.instruments[0]!;
    const lotId = document.lots[0]!.id;

    const updated = session.updateOperation(
      lotId,
      arsBuy({
        platform: { kind: 'existing', id: platform.id },
        instrument: { kind: 'existing', id: instrument.id },
        quantity: '8',
      }),
      OPTS,
    );
    expect(updated.holdings[0]?.quantity).toBe('8');
    expect(session.isDirty()).toBe(true);

    const beforeFailure = session.getDocument();
    expect(() =>
      session.updateOperation(
        lotId,
        arsBuy({
          platform: { kind: 'existing', id: platform.id },
          instrument: { kind: 'existing', id: instrument.id },
          quantity: '0',
        }),
        OPTS,
      ),
    ).toThrow(OperationInputError);
    expect(session.getDocument()).toBe(beforeFailure);

    const deleted = session.deleteOperation(lotId, OPTS);
    expect(deleted.holdings).toHaveLength(0);
    expect(session.getDocument().lots).toHaveLength(0);
    expect(session.getDocument().positions).toHaveLength(0);
  });
});
