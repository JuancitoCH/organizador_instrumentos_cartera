import { describe, expect, it } from 'vitest';
import { buildMovementsCsv } from '../src/application/queries/export-csv';
import { createEmptyCartera, type CarteraDocument } from '../src/infrastructure/persistence/cartera-file';

function document(): CarteraDocument {
  return {
    ...createEmptyCartera('2027-01-01T00:00:00.000Z'),
    platforms: [{ id: 'iol', name: 'IOL; "local"' }],
    instruments: [
      {
        id: 'al30', ticker: 'AL30', name: '=HYPERLINK("x")', type: 'bond', currency: 'ARS',
        unitKind: 'vn', unitLabel: 'VN', quoteBasis: 'per_100_vn', dataSource: 'manual',
      },
    ],
    positions: [{ id: 'pos', instrumentId: 'al30', platformId: 'iol' }],
    lots: [
      {
        id: 'l1', positionId: 'pos', side: 'buy', date: '2027-01-02', quantity: '1000',
        price: '75000', currency: 'ARS', fxRate: '1500', fees: '1500', notes: '-nota\nsegunda',
      },
      {
        id: 'l2', positionId: 'pos', side: 'sell', date: '2027-01-05', quantity: '100',
        price: '80000', currency: 'ARS', fxRate: '1600', fees: '1600',
      },
    ],
    payouts: [
      {
        id: 'p1', instrumentId: 'al30', platformId: 'iol', kind: 'interest', date: '2027-01-03',
        amount: '12.5', currency: 'USD', notes: '@cupón',
      },
    ],
  };
}

describe('buildMovementsCsv', () => {
  const csv = buildMovementsCsv(document());
  const rows = csv.slice(1).split('\r\n');

  it('starts with a BOM and a header, one row per movement, oldest first', () => {
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(rows[0]).toBe(
      'Fecha;Tipo;Ticker;Nombre;Plataforma;Cantidad;Precio;Moneda;Comisiones;Tipo de cambio;Monto;Monto USD;Notas',
    );
    expect(rows).toHaveLength(5);
    expect(rows[4]).toBe('');
    expect(rows.slice(1, 4).map((row) => row.split(';').slice(0, 2).join(' '))).toEqual([
      '02/01/2027 Compra',
      '03/01/2027 Renta o interés',
      '05/01/2027 Venta',
    ]);
  });

  it('writes comma decimals, fees in the total and USD through the stored FX', () => {
    // 1000 VN at 75000 per 100 = 750000 + 1500 fees; /1500 = 501 USD
    expect(rows[1]).toContain(';1000;75000;ARS;1500;1500;751500;501;');
    // sale: 80000 - 1600 = 78400 ARS; /1600 = 49 USD
    expect(rows[3]).toContain(';100;80000;ARS;1600;1600;78400;49;');
    expect(rows[2]).toContain(';;;USD;;;12,5;12,5;');
  });

  it('quotes per RFC 4180 and neutralizes formulas in text fields', () => {
    expect(rows[1]).toContain(`;"'=HYPERLINK(""x"")";"IOL; ""local""";`);
    expect(rows[1]!.endsWith(`"'-nota\nsegunda"`)).toBe(true);
    expect(rows[2]!.endsWith(";'@cupón")).toBe(true);
  });

  it('neutralizes leading plus, tab and carriage return', () => {
    for (const start of ['+', '\t', '\r']) {
      const source = document();
      source.payouts[0]!.notes = `${start}1`;
      expect(buildMovementsCsv(source)).toContain(`'${start}1`);
    }
  });
});
