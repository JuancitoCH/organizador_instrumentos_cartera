/**
 * Operations and payouts as one CSV for Excel in es-AR: `;` separator, comma
 * decimals, UTF-8 BOM, RFC 4180 quoting and no live formulas.
 */

import Decimal from 'decimal.js';
import { payoutAmountUsd } from '../../domain/payout';
import { nativeValueDecimal, valueUsdDecimal } from '../../domain/units';
import type { CarteraDocument } from '../../domain/document/types';
import type { PayoutKind } from '../../domain/types';

const HEADER = [
  'Fecha',
  'Tipo',
  'Ticker',
  'Nombre',
  'Plataforma',
  'Cantidad',
  'Precio',
  'Moneda',
  'Comisiones',
  'Tipo de cambio',
  'Monto',
  'Monto USD',
  'Notas',
];

const PAYOUT_LABELS: Record<PayoutKind, string> = {
  dividend: 'Dividendo',
  interest: 'Renta o interés',
  amortization: 'Amortización',
};

/** A leading quote stops spreadsheets from evaluating the cell. */
function textCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function numberCell(value: Decimal.Value | undefined): string {
  return value === undefined ? '' : new Decimal(value).toFixed().replace('.', ',');
}

function money(value: Decimal | undefined): string {
  return numberCell(value?.toDecimalPlaces(2));
}

function dateCell(iso: string): string {
  const [year = '', month = '', day = ''] = iso.split('-');
  return `${day}/${month}/${year}`;
}

/** One row per lot and payout, oldest first. Only the header when there are none. */
export function buildMovementsCsv(document: CarteraDocument): string {
  const instruments = new Map(document.instruments.map((item) => [item.id, item] as const));
  const platforms = new Map(document.platforms.map((item) => [item.id, item.name] as const));
  const positions = new Map(document.positions.map((item) => [item.id, item] as const));
  const rows: { date: string; cells: string[] }[] = [];

  for (const lot of document.lots) {
    const position = positions.get(lot.positionId);
    const instrument = position && instruments.get(position.instrumentId);
    if (position === undefined || instrument === undefined) continue;
    const gross = nativeValueDecimal(new Decimal(lot.quantity), new Decimal(lot.price), instrument.quoteBasis);
    const fees = new Decimal(lot.fees ?? '0');
    // What was paid on a buy, what was received on a sale.
    const total = lot.side === 'buy' ? gross.plus(fees) : gross.minus(fees);
    const fx = lot.currency === 'ARS' && lot.fxRate !== undefined ? new Decimal(lot.fxRate) : undefined;
    const totalUsd =
      lot.currency === 'USD' || fx !== undefined ? valueUsdDecimal(total, lot.currency, fx) : undefined;

    rows.push({
      date: lot.date,
      cells: [
        dateCell(lot.date),
        lot.side === 'buy' ? 'Compra' : 'Venta',
        textCell(instrument.ticker),
        textCell(instrument.name),
        textCell(platforms.get(position.platformId) ?? ''),
        numberCell(lot.quantity),
        numberCell(lot.price),
        lot.currency,
        numberCell(lot.fees),
        numberCell(lot.fxRate),
        money(total),
        money(totalUsd),
        textCell(lot.notes ?? ''),
      ],
    });
  }

  for (const payout of document.payouts) {
    const instrument = instruments.get(payout.instrumentId);
    rows.push({
      date: payout.date,
      cells: [
        dateCell(payout.date),
        PAYOUT_LABELS[payout.kind],
        textCell(instrument?.ticker ?? ''),
        textCell(instrument?.name ?? ''),
        textCell(platforms.get(payout.platformId) ?? ''),
        '',
        '',
        payout.currency,
        '',
        numberCell(payout.fxRate),
        money(new Decimal(payout.amount)),
        money(payoutAmountUsd(payout)),
        textCell(payout.notes ?? ''),
      ],
    });
  }

  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return `\uFEFF${[HEADER, ...rows.map((row) => row.cells)].map((cells) => cells.join(';')).join('\r\n')}\r\n`;
}
