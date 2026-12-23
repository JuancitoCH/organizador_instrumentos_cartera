import { describe, expect, it } from 'vitest';
import { buildDashboard } from '../src/application/queries/dashboard';
import { buildPerformanceView } from '../src/application/queries/performance';
import { defaultMovesCash } from '../src/application/use-cases/cash';
import {
  applyOperation,
  buildOperationCatalog,
  buildOperationDraft,
  deleteOperation,
  OperationInputError,
  updateOperation,
  type OperationInput,
} from '../src/application/use-cases/operations';
import {
  applyPayout,
  buildPayoutCatalog,
  buildPayoutDraft,
  buildPayoutLedger,
  deletePayout,
  PayoutInputError,
  updatePayout,
  type PayoutInput,
} from '../src/application/use-cases/payouts';
import { applyValuation } from '../src/application/use-cases/valuation';
import {
  createEmptyCartera,
  decryptCartera,
  encryptCartera,
  migrateCarteraDocument,
  parsePlainCartera,
  serializePlainCartera,
  validateCarteraDocument,
  type CarteraDocument,
} from '../src/infrastructure/persistence/cartera-file';
import { CarteraSession } from '../src/presentation/session';
import { TEST_PASSPHRASE } from './support/passphrase';

const D1 = '2027-01-05';
const D2 = '2027-01-09';
const D3 = '2027-01-12';
const at = (today: string) => ({ today, now: `${today}T12:00:00.000Z` });

const bondBuy: OperationInput = {
  kind: 'buy',
  platform: { kind: 'new', name: 'IOL' },
  instrument: {
    kind: 'new',
    ticker: 'AL30',
    name: 'Bonar 2030',
    type: 'bond',
    currency: 'ARS',
    quoteBasis: 'per_100_vn',
  },
  date: D1,
  quantity: '1000',
  price: '90000',
  fxRate: '1500',
};

function empty(): CarteraDocument {
  return createEmptyCartera('2027-01-01T12:00:00.000Z');
}

function value(
  document: CarteraDocument,
  date: string,
  price: string,
  cashUsd?: string,
): CarteraDocument {
  const instrumentId = document.instruments[0]?.id;
  return applyValuation(
    document,
    {
      date,
      prices: instrumentId === undefined ? {} : { [instrumentId]: price },
      fxRates: {},
      globalFx: '1500',
      ...(cashUsd === undefined ? {} : { cashUsd }),
    },
    at(date),
  ).document;
}

function held(): CarteraDocument {
  return value(applyOperation(empty(), bondBuy, at(D1)).document, D1, '90000');
}

function payoutInput(
  document: CarteraDocument,
  overrides: Partial<PayoutInput> = {},
): PayoutInput {
  return {
    kind: 'amortization',
    instrumentId: document.instruments[0]!.id,
    platformId: document.platforms[0]!.id,
    date: D2,
    amount: '80',
    currency: 'USD',
    movesCash: false,
    ...overrides,
  };
}

function caught<T>(action: () => unknown, type: new (...args: never[]) => T): T {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(type);
    return error as T;
  }
  throw new Error('Expected an error');
}

function withoutStamps(document: CarteraDocument) {
  const { updatedAt: _u, valuationAsOf: _v, ...rest } = document;
  return rest;
}

describe('D27 bond example', () => {
  it('reads an amortization as capital returned', () => {
    const start = held();
    const paid = applyPayout(start, payoutInput(start), at(D2)).document;
    const dashboard = buildDashboard(value(paid, D2, '78000'));
    expect(dashboard.twrPct?.toFixed()).toBe('0');
    expect(dashboard.totalCostUsd.toFixed()).toBe('520');
    expect(dashboard.unrealizedPnlUsd.toFixed()).toBe('0');
    expect(dashboard.totalPnlUsd.toFixed()).toBe('0');
    expect(dashboard.incomeUsd.toFixed()).toBe('0');
  });

  it('reads interest as income', () => {
    const start = held();
    const paid = applyPayout(start, payoutInput(start, { kind: 'interest' }), at(D2)).document;
    const dashboard = buildDashboard(value(paid, D2, '78000'));
    expect(dashboard.twrPct?.toFixed()).toBe('0');
    expect(dashboard.totalCostUsd.toFixed()).toBe('600');
    expect(dashboard.unrealizedPnlUsd.toFixed()).toBe('-80');
    expect(dashboard.incomeUsd.toFixed()).toBe('80');
    expect(dashboard.holdings[0]?.incomeUsd.toFixed()).toBe('80');
    expect(dashboard.totalPnlUsd.toFixed()).toBe('0');
    expect(buildPerformanceView(dashboard, 'all').results.incomeUsd.toFixed()).toBe('80');
  });
});

describe('payout use cases', () => {
  it('requires a purchase on or before the date and validates the fields', () => {
    const start = held();
    const fail = (overrides: Partial<PayoutInput>) =>
      caught(() => applyPayout(start, payoutInput(start, overrides), at(D2)), PayoutInputError);
    expect(fail({ date: '2027-01-04' }).message).toBe('No tenías AL30 en IOL en esa fecha.');
    expect(fail({ date: D3 }).field).toBe('date');
    expect(fail({ amount: '0' }).field).toBe('amount');
    expect(fail({ currency: 'ARS', fxRate: '-1' }).field).toBe('fxRate');
    expect(fail({ instrumentId: 'nope' }).field).toBe('instrument');
    expect(fail({ platformId: 'nope' }).field).toBe('platform');
    expect(start.payouts).toEqual([]);
  });

  it('stores the ARS rate on the payout without creating prices or rates', () => {
    const start = held();
    const typed = applyPayout(
      start,
      payoutInput(start, { currency: 'ARS', amount: '1600', fxRate: '1600' }),
      at(D2),
    );
    expect(typed.payout.fxRate).toBe('1600');
    expect(typed.document.fxRates).toEqual(start.fxRates);
    expect(typed.document.prices).toEqual(start.prices);
    expect(typed.document.valuationAsOf).toBe(D2);
    const effective = applyPayout(start, payoutInput(start, { currency: 'ARS' }), at(D2));
    expect(effective.payout.fxRate).toBe('1500');
    const noRate = { ...start, globalFx: null, fxRates: [] };
    expect(
      caught(
        () => applyPayout(noRate, payoutInput(noRate, { currency: 'ARS' }), at(D2)),
        PayoutInputError,
      ).message,
    ).toBe('Ingresá el FX o configurá el ARS/USD global en Valuación.');
  });

  it('keeps the id on update and exposes draft, ledger and catalog', () => {
    const start = held();
    const first = applyPayout(start, payoutInput(start, { notes: ' cupón ' }), at(D2));
    const second = applyPayout(first.document, payoutInput(start, { kind: 'dividend' }), at(D2));
    const edited = updatePayout(
      second.document,
      first.payout.id,
      payoutInput(start, { amount: '90', date: D1 }),
      at(D2),
    );
    expect(edited.payout.id).toBe(first.payout.id);
    expect(edited.document.payouts).toHaveLength(2);
    expect(buildPayoutDraft(first.document, first.payout.id)).toEqual({
      kind: 'amortization',
      instrumentId: start.instruments[0]!.id,
      platformId: start.platforms[0]!.id,
      date: D2,
      amount: '80',
      currency: 'USD',
      fxRate: null,
      movesCash: false,
      cashDeltaUsd: null,
      notes: 'cupón',
    });
    expect(buildPayoutDraft(start, 'nope')).toBeNull();
    expect(buildPayoutLedger(edited.document).map((row) => [row.date, row.amountUsd])).toEqual([
      [D2, '80'],
      [D1, '90'],
    ]);
    expect(buildPayoutLedger(edited.document)[0]).toMatchObject({
      ticker: 'AL30',
      name: 'Bonar 2030',
      platform: 'IOL',
      kind: 'dividend',
      currency: 'USD',
      fxRate: null,
      notes: null,
    });
    expect(buildPayoutCatalog(start)).toEqual([
      {
        instrumentId: start.instruments[0]!.id,
        platformId: start.platforms[0]!.id,
        ticker: 'AL30',
        name: 'Bonar 2030',
        platform: 'IOL',
        type: 'bond',
        currency: 'ARS',
        firstBuyDate: D1,
      },
    ]);
  });

  it('protects the operations that payouts depend on', () => {
    const start = held();
    const paid = applyPayout(start, payoutInput(start), at(D2)).document;
    const lotId = paid.lots[0]!.id;
    const message = 'Hay cobros de AL30 que dependen de esta operación. Eliminalos primero.';
    expect(caught(() => deleteOperation(paid, lotId, at(D2)), OperationInputError).message).toBe(
      message,
    );
    const moved: OperationInput = {
      ...bondBuy,
      platform: { kind: 'existing', id: paid.platforms[0]!.id },
      instrument: { kind: 'existing', id: paid.instruments[0]!.id },
      date: '2027-01-10',
    };
    expect(
      caught(() => updateOperation(paid, lotId, moved, at(D3)), OperationInputError).message,
    ).toBe(message);
  });

  it('rebuilds later snapshots for a backdated payout and undoes it on delete', () => {
    let document = value(applyOperation(empty(), bondBuy, at(D1)).document, D1, '90000', '100');
    document = value(document, D2, '78000');
    document = value(document, D3, '78000');
    const result = applyPayout(document, payoutInput(document, { movesCash: true }), at(D3));
    const [s1, s2, s3] = result.document.snapshots;
    expect(s1).toEqual(document.snapshots[0]);
    expect(s2).toMatchObject({ totalCostUsd: '520', totalValueUsd: '620' });
    expect(s3).toMatchObject({ totalCostUsd: '520', totalValueUsd: '700' });
    expect(result.document.cashUsd).toBe('180');
    const removed = deletePayout(result.document, result.payout.id, at(D3)).document;
    expect(withoutStamps(removed)).toEqual(withoutStamps(document));
  });
});

describe('automatic cash', () => {
  const funded = () => value(empty(), '2027-01-02', '0', '1000');
  const msftBuy: OperationInput = {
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
    date: D1,
    quantity: '10',
    price: '50',
    fees: '1',
    movesCash: true,
  };
  const again = (document: CarteraDocument, input: OperationInput): OperationInput => ({
    ...input,
    platform: { kind: 'existing', id: document.platforms[0]!.id },
    instrument: { kind: 'existing', id: document.instruments[0]!.id },
  });

  it('moves the balance exactly for buys, sells and payouts in both currencies', () => {
    const bought = applyOperation(funded(), msftBuy, at(D1));
    expect(bought.lot.cashDeltaUsd).toBe('-501');
    expect(bought.document.cashUsd).toBe('499');
    const sold = applyOperation(
      bought.document,
      again(bought.document, { ...msftBuy, kind: 'sell', quantity: '5' }),
      at(D1),
    );
    expect(sold.lot.cashDeltaUsd).toBe('249');
    expect(sold.document.cashUsd).toBe('748');
    const usd = applyPayout(
      sold.document,
      payoutInput(sold.document, { amount: '2.5', movesCash: true }),
      at(D2),
    );
    expect(usd.payout.cashDeltaUsd).toBe('2.5');
    const ars = applyPayout(
      usd.document,
      payoutInput(usd.document, { amount: '100', currency: 'ARS', movesCash: true }),
      at(D2),
    );
    expect(ars.payout.cashDeltaUsd).toBe('0.0666666667');
    expect(ars.document.cashUsd).toBe('750.5666666667');
    expect(deletePayout(ars.document, ars.payout.id, at(D2)).document.cashUsd).toBe('750.5');

    const arsBuy = applyOperation(funded(), { ...bondBuy, quantity: '1', price: '10000', movesCash: true }, at(D1));
    expect(arsBuy.lot.cashDeltaUsd).toBe('-0.0666666667');
    expect(deleteOperation(arsBuy.document, arsBuy.lot.id, at(D1)).document.cashUsd).toBe('1000');
  });

  it('reverses the old amount on edit and delete', () => {
    const bought = applyOperation(funded(), msftBuy, at(D1));
    expect(buildOperationDraft(bought.document, bought.lot.id)?.movesCash).toBe(true);
    const input = again(bought.document, msftBuy);
    const edited = updateOperation(
      bought.document,
      bought.lot.id,
      { ...input, quantity: '19' },
      at(D1),
    );
    expect(edited.document.cashUsd).toBe('49');
    const unticked = updateOperation(
      edited.document,
      edited.lot.id,
      { ...input, movesCash: false },
      at(D1),
    );
    expect(unticked.document.cashUsd).toBe('1000');
    expect(unticked.lot.cashDeltaUsd).toBeUndefined();
    expect(buildOperationDraft(unticked.document, unticked.lot.id)?.movesCash).toBe(false);
    expect(deleteOperation(bought.document, bought.lot.id, at(D1)).document.cashUsd).toBe('1000');
  });

  it('never moves cash for operations without a stored amount', () => {
    const legacy = applyOperation(funded(), { ...msftBuy, movesCash: false }, at(D1));
    expect(legacy.document.cashUsd).toBe('1000');
    expect(deleteOperation(legacy.document, legacy.lot.id, at(D1)).document.cashUsd).toBe('1000');
  });

  it('rejects a change that leaves the balance below zero', () => {
    const start = funded();
    const before = structuredClone(start);
    const error = caught(
      () => applyOperation(start, { ...msftBuy, quantity: '100' }, at(D1)),
      OperationInputError,
    );
    expect(error.field).toBe('cash');
    expect(error.message).toBe(
      'El efectivo disponible (USD 1.000,00) no alcanza. Actualizalo o destildá la opción de efectivo.',
    );
    expect(start).toEqual(before);

    const bought = applyOperation(start, { ...msftBuy, movesCash: false }, at(D1));
    const sold = applyOperation(
      bought.document,
      again(bought.document, { ...msftBuy, kind: 'sell' }),
      at(D1),
    );
    const spent = applyOperation(
      sold.document,
      again(sold.document, { ...msftBuy, quantity: '29' }),
      at(D1),
    );
    const deletion = caught(
      () => deleteOperation(spent.document, sold.lot.id, at(D1)),
      OperationInputError,
    );
    expect(deletion.field).toBe('cash');
    expect(deletion.message).toBe(
      'Al eliminar esta operación el efectivo quedaría en negativo. Actualizá primero el efectivo en la valuación.',
    );
  });

  it('never shows a negative available balance on an edit', () => {
    const bought = applyOperation(funded(), { ...msftBuy, movesCash: false }, at(D1));
    const sold = applyOperation(
      bought.document,
      again(bought.document, { ...msftBuy, kind: 'sell' }),
      at(D1),
    );
    // The sale added 499; 1400 of the 1499 balance is then spent.
    const spent = applyOperation(
      sold.document,
      again(sold.document, { ...msftBuy, quantity: '28', fees: '0' }),
      at(D1),
    );
    const error = caught(
      () =>
        updateOperation(spent.document, sold.lot.id, again(spent.document, msftBuy), at(D1)),
      OperationInputError,
    );
    expect(error.message).toBe(
      'El efectivo disponible (USD 0,00) no alcanza. Actualizalo o destildá la opción de efectivo.',
    );
  });

  it('settles when a different balance is typed', () => {
    const bought = applyOperation(funded(), msftBuy, at(D1));
    const paid = applyPayout(
      bought.document,
      payoutInput(bought.document, { movesCash: true, date: D1 }),
      at(D1),
    ).document;
    const same = value(paid, D2, '50', '579,00');
    expect(same.cashAsOf).toBe('2027-01-02');
    expect(same.lots[0]?.cashDeltaUsd).toBe('-501');
    expect(value(paid, D2, '50', '').cashAsOf).toBe('2027-01-02');

    const settled = value(paid, D2, '50', '300');
    expect(settled.cashAsOf).toBe(D2);
    expect(settled.cashUsd).toBe('300');
    expect(settled.lots[0]?.cashDeltaUsd).toBeUndefined();
    expect(settled.payouts[0]?.cashDeltaUsd).toBeUndefined();
    expect(deleteOperation({ ...settled, payouts: [] }, bought.lot.id, at(D2)).document.cashUsd).toBe('300');
    expect(buildOperationCatalog(settled)).toMatchObject({ cashUsd: '300', cashAsOf: D2 });
  });

  it('keeps current snapshot total equal to holdings plus balance', () => {
    const first = value(applyOperation(empty(), bondBuy, at(D1)).document, D1, '90000', '100');
    const second = value(first, D2, '90000');
    const result = applyPayout(second, payoutInput(second, { movesCash: true }), at(D2));
    expect(result.document.snapshots[0]).toEqual(second.snapshots[0]);
    expect(result.document.snapshots[1]?.totalValueUsd).toBe('780');
    expect(buildDashboard(result.document).totalValueUsd.toFixed()).toBe('780');
  });

  it('ticks the box by date, direction and balance', () => {
    const base = { cashAsOf: D2, cashUsd: '10' };
    expect(defaultMovesCash({ ...base, date: D2, direction: 'out' })).toBe(true);
    expect(defaultMovesCash({ ...base, date: D1, direction: 'in' })).toBe(false);
    expect(defaultMovesCash({ ...base, cashUsd: '0', date: D3, direction: 'out' })).toBe(false);
    expect(defaultMovesCash({ ...base, cashUsd: '0', date: D3, direction: 'in' })).toBe(true);
  });
});

describe('payout persistence and session', () => {
  function paid(): CarteraDocument {
    const start = held();
    return applyPayout(
      start,
      payoutInput(start, { movesCash: true, currency: 'ARS', amount: '1000' }),
      at(D2),
    ).document;
  }

  it('round-trips plain and encrypted files', async () => {
    const document = paid();
    expect(parsePlainCartera(serializePlainCartera(document))).toEqual(document);
    const text = await encryptCartera(document, { passphrase: TEST_PASSPHRASE, iterations: 100_000 });
    expect(await decryptCartera(text, TEST_PASSPHRASE)).toEqual(document);
  });

  it('validates payouts', () => {
    const document = paid();
    const [entry] = document.payouts;
    const invalid = [
      [entry, entry],
      [{ ...entry, instrumentId: 'x' }],
      [{ ...entry, platformId: 'x' }],
      [{ ...entry, amount: '0' }],
      [{ ...entry, fxRate: undefined }],
      [{ ...entry, currency: 'USD' }],
      [{ ...entry, cashDeltaUsd: '1e3' }],
    ];
    for (const payouts of invalid) {
      expect(() => validateCarteraDocument({ ...document, payouts })).toThrow();
    }
  });

  it('migrates every older version without changing a figure', () => {
    const current = value(held(), D2, '78000', '50');
    const { payouts: _p, cashAsOf: _c, ...v4 } = current;
    const expected = buildDashboard(current);
    const { globalFx, ...rest } = v4;
    const fxRates = current.platforms.map((platform) => ({
      date: D2,
      platformId: platform.id,
      arsPerUsd: globalFx!.arsPerUsd,
      source: 'manual' as const,
    }));
    for (const version of [4, 3]) {
      const migrated = migrateCarteraDocument({ ...v4, schemaVersion: version });
      expect(migrated).toEqual({ ...current, cashAsOf: current.valuationAsOf });
      expect(buildDashboard(migrated)).toEqual(expected);
    }
    const v2 = migrateCarteraDocument({ ...rest, fxRates, schemaVersion: 2 });
    expect(buildDashboard(v2).totalValueUsd).toEqual(expected.totalValueUsd);
    expect(v2).toMatchObject({ payouts: [], cashAsOf: v2.valuationAsOf });
    const { valuationAsOf: _a, cashUsd: _b, prices: _q, ...v1 } = rest;
    const fromV1 = migrateCarteraDocument({ ...v1, fxRates, schemaVersion: 1 });
    expect(fromV1.lots).toEqual(current.lots);
    expect(fromV1.snapshots).toEqual(current.snapshots);
    expect(fromV1).toMatchObject({ payouts: [], cashUsd: '0', cashAsOf: D2 });
  });

  it('records, updates and deletes payouts atomically in a session', async () => {
    const session = await CarteraSession.open({
      fileName: 'a.cartera',
      fileText: serializePlainCartera(held()),
    });
    expect(() =>
      session.recordPayout(payoutInput(session.getDocument() as CarteraDocument, { amount: '' }), at(D2)),
    ).toThrow(PayoutInputError);
    expect(session.isDirty()).toBe(false);
    const input = payoutInput(session.getDocument() as CarteraDocument, { kind: 'dividend' });
    expect(session.recordPayout(input, at(D2)).incomeUsd.toFixed()).toBe('80');
    const id = session.getDocument().payouts[0]!.id;
    expect(session.updatePayout(id, { ...input, amount: '5' }, at(D2)).incomeUsd.toFixed()).toBe('5');
    expect(session.deletePayout(id, at(D2)).incomeUsd.toFixed()).toBe('0');
    expect(session.isDirty()).toBe(true);
  });
});
