/** Saving an operation edit without touching anything changes only `updatedAt`. */
import { describe, expect, it } from 'vitest';
import {
  applyOperation,
  buildOperationDraft,
  updateOperation,
  type OperationInput,
} from '../src/application/use-cases/operations';
import { createEmptyCartera, type CarteraDocument } from '../src/infrastructure/persistence/cartera-file';

const CREATED = '2026-10-01T12:00:00.000Z';
const EDITED = '2026-11-05T12:00:00.000Z';
const OPTS = { today: '2026-11-05', now: EDITED };

function baseDocument(): CarteraDocument {
  const document = createEmptyCartera(CREATED);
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
  return document;
}

function trade(overrides: Partial<OperationInput> = {}): OperationInput {
  return {
    kind: 'buy',
    platform: { kind: 'existing', id: 'iol' },
    instrument: { kind: 'existing', id: 'inst-aapl' },
    date: '2026-10-05',
    quantity: '10',
    price: '20000',
    ...overrides,
  };
}

function record(document: CarteraDocument, input: OperationInput): CarteraDocument {
  return applyOperation(document, input, { today: '2026-10-10', now: CREATED }).document;
}

/** What the edit form submits when nothing is touched. */
function untouched(document: CarteraDocument, lotId: string): OperationInput {
  const draft = buildOperationDraft(document, lotId);
  if (draft === null) throw new Error('missing draft');
  return {
    kind: draft.side,
    platform: { kind: 'existing', id: draft.platformId },
    instrument: { kind: 'existing', id: draft.instrumentId },
    date: draft.date,
    quantity: draft.quantity,
    price: draft.price,
    ...(draft.fees === null ? {} : { fees: draft.fees }),
    ...(draft.fxRate === null ? {} : { fxRate: draft.fxRate }),
    ...(draft.notes === null ? {} : { notes: draft.notes }),
    movesCash: draft.movesCash,
  };
}

function expectNeutral(source: CarteraDocument, lotId: string): void {
  const result = updateOperation(source, lotId, untouched(source, lotId), OPTS);
  expect(result.document).toEqual({ ...source, updatedAt: EDITED });
  expect(result.lot.id).toBe(lotId);
}

describe('neutral operation edit', () => {
  it('keeps a legacy lot with its own ids, decimal strings and order', () => {
    const source = baseDocument();
    source.valuationAsOf = '2026-10-20';
    source.positions.push({ id: 'pos-legacy', instrumentId: 'inst-aapl', platformId: 'iol' });
    source.lots.push(
      {
        id: 'legacy-1',
        positionId: 'pos-legacy',
        side: 'buy',
        date: '2026-10-05',
        quantity: '10.00',
        price: '20000.50',
        currency: 'ARS',
        fxRate: '1000.0',
        fees: '0',
        notes: ' compra vieja ',
      },
      {
        id: 'legacy-2',
        positionId: 'pos-legacy',
        side: 'buy',
        date: '2026-10-06',
        quantity: '1',
        price: '21000',
        currency: 'ARS',
        fxRate: '1010',
      },
    );
    source.prices.push({
      instrumentId: 'inst-aapl',
      date: '2026-10-05',
      price: '20000.50',
      currency: 'ARS',
      source: 'manual',
      timestamp: CREATED,
    });

    expectNeutral(source, 'legacy-1');
  });

  it.each(['buy', 'sell'] as const)('keeps a same-day buy and sell when editing the %s', (side) => {
    let source = baseDocument();
    source = record(source, trade({ fxRate: '1000', movesCash: false }));
    source = record(source, trade({ kind: 'sell', price: '21000', fxRate: '1000' }));

    expectNeutral(source, source.lots.find((lot) => lot.side === side)!.id);
  });

  it('does not turn a global rate into a platform rate', () => {
    let source = baseDocument();
    source.globalFx = { date: '2026-10-05', arsPerUsd: '1000', source: 'manual' };
    source.cashUsd = '5000';
    source = record(source, trade({ movesCash: true }));
    source = {
      ...source,
      globalFx: { date: '2026-10-10', arsPerUsd: '1500', source: 'manual' },
    };

    expect(source.fxRates).toEqual([]);
    expectNeutral(source, source.lots[0]!.id);
  });

  it('keeps the platform rate a typed FX created', () => {
    let source = baseDocument();
    source = record(source, trade({ fxRate: '1000' }));

    expectNeutral(source, source.lots[0]!.id);
  });

  it('keeps the id and the place of a changed lot', () => {
    let source = baseDocument();
    source = record(source, trade({ fxRate: '1000' }));
    source = record(source, trade({ date: '2026-10-06', fxRate: '1000' }));
    const [first, second] = source.lots;

    const result = updateOperation(
      source,
      first!.id,
      { ...untouched(source, first!.id), quantity: '12' },
      OPTS,
    );

    expect(result.document.lots.map((lot) => lot.id)).toEqual([first!.id, second!.id]);
    expect(result.document.lots[0]!.quantity).toBe('12');
    expect(result.document.positions).toEqual(source.positions);
  });

  it('moves a typed rate with its trade but does not create one from a global rate', () => {
    let source = baseDocument();
    source = record(source, trade({ fxRate: '1000' }));
    const lotId = source.lots[0]!.id;
    const moved = updateOperation(
      source,
      lotId,
      { ...untouched(source, lotId), date: '2026-10-07' },
      OPTS,
    ).document;
    expect(moved.fxRates).toEqual([
      { date: '2026-10-07', platformId: 'iol', arsPerUsd: '1000', source: 'manual' },
    ]);

    let global = baseDocument();
    global.globalFx = { date: '2026-10-01', arsPerUsd: '900', source: 'manual' };
    global = record(global, trade());
    const globalLot = global.lots[0]!.id;
    const edited = updateOperation(
      global,
      globalLot,
      { ...untouched(global, globalLot), date: '2026-10-07' },
      OPTS,
    ).document;
    expect(edited.fxRates).toEqual([]);
  });
});
