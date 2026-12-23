/** Markup of the payouts ("cobros") drawer and ledger section (D27). */

import Decimal from 'decimal.js';
import type { PayoutKind } from '../domain/types';
import type { OperationCatalog } from '../application/use-cases/operations';
import type {
  PayoutCatalogEntry,
  PayoutDraft,
  PayoutLedgerRow,
} from '../application/use-cases/payouts';
import { formatArs, formatDate, formatUsd, toInputNumber } from './format';
import { icons } from './icons';
import { defaultMovesCash } from '../application/use-cases/cash';
import { cashHintText, fxHintText, PAYOUT_FX_MISSING, payoutDefaults } from './payout-form';
import { escapeHtml } from './views';

export const PAYOUT_KIND_LABELS: Record<PayoutKind, string> = {
  dividend: 'Dividendo',
  interest: 'Renta o interés',
  amortization: 'Amortización',
};

function payoutError(field: string): string {
  return `<p class="field-error" id="real-pay-${field}-error" data-payout-error="${field}" role="alert"></p>`;
}

export function renderPayoutDrawer(
  holdings: readonly PayoutCatalogEntry[],
  catalog: OperationCatalog,
  today: string,
  draft: PayoutDraft | null,
): string {
  const selected =
    holdings.find(
      (item) =>
        item.instrumentId === draft?.instrumentId && item.platformId === draft.platformId,
    ) ?? holdings[0];
  if (selected === undefined) return '';

  const isEdit = draft !== null;
  const defaults = payoutDefaults(selected.type, selected.currency);
  const kind = draft?.kind ?? defaults.kind;
  const currency = draft?.currency ?? defaults.currency;
  const date = draft?.date ?? today;
  const moves =
    draft?.movesCash ??
    defaultMovesCash({
      date,
      cashAsOf: catalog.cashAsOf,
      cashUsd: catalog.cashUsd,
      direction: 'in',
    });
  const platform = catalog.platforms.find((item) => item.id === selected.platformId);
  const isArs = currency === 'ARS';

  const options = holdings
    .map(
      (item) =>
        `<option value="${escapeHtml(`${item.instrumentId}|${item.platformId}`)}" data-instrument="${escapeHtml(
          item.instrumentId,
        )}" data-platform="${escapeHtml(item.platformId)}" data-type="${item.type}" data-currency="${item.currency}"${
          item === selected ? ' selected' : ''
        }>${escapeHtml(`${item.ticker} · ${item.platform}`)}</option>`,
    )
    .join('');
  const kinds = (Object.entries(PAYOUT_KIND_LABELS) as Array<[PayoutKind, string]>)
    .map(
      ([value, label]) =>
        `<label class="seg-option"><input type="radio" name="kind" value="${value}"${
          value === kind ? ' checked' : ''
        } aria-describedby="real-pay-kind-hint real-pay-kind-error"><span>${label}</span></label>`,
    )
    .join('');

  return `<header class="drawer-head">
    <div>
      <h2 id="drawer-title" class="drawer-title">${isEdit ? 'Editar cobro' : 'Registrar cobro'}</h2>
      <p class="drawer-sub">${
        isEdit
          ? 'Corregí los datos del cobro y guardá los cambios.'
          : 'Dividendos, renta y amortizaciones que te pagaron.'
      }</p>
    </div>
    <button type="button" class="icon-btn" data-action="close-drawer" aria-label="Cerrar">${icons.close}</button>
  </header>
  <form id="real-payout-form" class="drawer-body" autocomplete="off" novalidate data-cash-usd="${escapeHtml(
    catalog.cashUsd,
  )}" data-cash-as-of="${escapeHtml(catalog.cashAsOf)}" data-old-delta="${escapeHtml(
    draft?.cashDeltaUsd ?? '',
  )}">
    <p class="field-hint field--wide" data-payout-phrase-status role="status"></p>
    <fieldset class="field field--wide">
      <legend class="field-label">Tipo</legend>
      <div class="segmented">${kinds}</div>
      <p class="field-hint" id="real-pay-kind-hint" data-kind-hint aria-live="polite">${escapeHtml(kindHint(kind))}</p>
      <p class="field-hint">Si el mismo día cobraste renta y amortización, cargalas por separado. El pago final de un bono o letra que vence se carga como venta.</p>
      ${payoutError('kind')}
    </fieldset>
    <div class="field field--wide">
      <label for="real-pay-holding">Tenencia</label>
      <select class="input" id="real-pay-holding" name="holding" aria-describedby="real-pay-holding-error" aria-invalid="false">${options}</select>
      ${payoutError('holding')}
    </div>
    <div class="field">
      <label for="real-pay-date">Fecha</label>
      <input class="input" id="real-pay-date" name="date" type="date" value="${escapeHtml(date)}" aria-describedby="real-pay-date-error" aria-invalid="false" />
      ${payoutError('date')}
    </div>
    <div class="field">
      <label for="real-pay-amount">Importe neto cobrado</label>
      <input class="input" id="real-pay-amount" name="amount" inputmode="decimal" value="${escapeHtml(
        toInputNumber(draft?.amount ?? ''),
      )}" placeholder="0" aria-describedby="real-pay-amount-error" aria-invalid="false" />
      ${payoutError('amount')}
    </div>
    <div class="field field--wide">
      <label for="real-pay-currency">Moneda</label>
      <select class="input" id="real-pay-currency" name="currency" aria-describedby="real-pay-currency-error" aria-invalid="false">
        <option value="ARS"${isArs ? ' selected' : ''}>ARS</option>
        <option value="USD"${isArs ? '' : ' selected'}>USD</option>
      </select>
      ${payoutError('currency')}
    </div>
    <div class="field field--wide" data-payout-fx-field${isArs ? '' : ' hidden'}>
      <label for="real-pay-fx">Dólar del cobro (ARS por USD) <span class="label-optional">(opcional)</span></label>
      <input class="input" id="real-pay-fx" name="fx" inputmode="decimal" value="${escapeHtml(
        toInputNumber(draft?.fxRate ?? ''),
      )}" placeholder="${escapeHtml(toInputNumber(platform?.latestFxRate ?? ''))}" aria-describedby="real-pay-fx-hint real-pay-fxRate-error" aria-invalid="false"${
        isArs ? '' : ' disabled'
      } />
      <p class="field-hint" id="real-pay-fx-hint" data-payout-fx-hint aria-live="polite">${escapeHtml(
        draft?.fxRate
          ? 'Se guarda como dólar de este cobro.'
          : fxHintText(
              platform?.latestFxSource ?? '',
              platform?.name ?? 'la plataforma',
              platform?.latestFxRate ?? '',
              platform?.latestFxDate ?? '',
              PAYOUT_FX_MISSING,
            ),
      )}</p>
      ${payoutError('fxRate')}
    </div>
    <div class="field--wide">
      <label class="check-row" for="real-pay-movesCash"><input type="checkbox" id="real-pay-movesCash" name="movesCash"${
        moves ? ' checked' : ''
      } aria-describedby="real-pay-movesCash-hint real-pay-cash-error" aria-invalid="false" /><span>Sumar al efectivo</span></label>
      <p class="field-hint" id="real-pay-movesCash-hint" data-cash-hint aria-live="polite">${escapeHtml(
        cashHintText(catalog.cashUsd, catalog.cashAsOf, date),
      )}</p>
      ${payoutError('cash')}
    </div>
    <div class="operation-preview field--wide" data-payout-preview aria-live="polite">
      <p class="preview-hint">Completá el importe para ver el total.</p>
    </div>
    <div class="field field--wide">
      <label for="real-pay-notes">Notas</label>
      <textarea class="input" id="real-pay-notes" name="notes" rows="2" placeholder="Opcional">${escapeHtml(draft?.notes ?? '')}</textarea>
    </div>
  </form>
  <footer class="drawer-foot">
    <p class="drawer-note" id="real-pay-save-note">El cobro se guarda en el archivo al presionar Guardar.</p>
    <button type="submit" form="real-payout-form" class="btn btn--primary" aria-describedby="real-pay-save-note">${
      isEdit ? 'Guardar cambios' : 'Guardar cobro'
    }</button>
  </footer>`;
}

export function kindHint(kind: PayoutKind): string {
  return kind === 'amortization'
    ? 'Es devolución de capital: baja el costo de la tenencia.'
    : 'Es ganancia: no cambia el costo.';
}

/** Rendered only when there are payouts. */
export function renderPayoutsSection(rows: readonly PayoutLedgerRow[], disabled: string): string {
  if (rows.length === 0) return '';
  const total = rows.reduce((sum, row) => sum.plus(row.amountUsd), new Decimal(0));

  const body = rows
    .map((row) => {
      const native = row.currency === 'ARS' ? formatArs(row.amount) : formatUsd(row.amount);
      const id = escapeHtml(row.id);
      return `<tr role="row">
        <td role="cell" data-label="Instrumento"><span class="ticker">${escapeHtml(row.ticker)}</span><span class="cell-sub">${escapeHtml(row.name)}</span></td>
        <td role="cell" data-label="Plataforma">${escapeHtml(row.platform)}</td>
        <td role="cell" data-label="Fecha">${formatDate(row.date)}</td>
        <td role="cell" data-label="Tipo">${PAYOUT_KIND_LABELS[row.kind]}</td>
        <td role="cell" class="num" data-label="Importe"><span class="cell-stack"><span class="cell-main">${native}</span>${
          row.currency === 'ARS' ? `<span class="cell-sub">${formatUsd(row.amountUsd)}</span>` : ''
        }</span></td>
        <td role="cell" class="num" data-label="Acciones">
          <button type="button" class="btn btn--quiet" data-action="edit-payout" data-payout="${id}"${disabled}>Editar</button>
          <button type="button" class="btn btn--quiet btn--danger" data-action="delete-payout" data-payout="${id}"${disabled}>Eliminar</button>
        </td>
      </tr>`;
    })
    .join('');

  return `<div class="ledger-sub" aria-labelledby="payouts-title" data-payouts>
    <header class="sheet-head sheet-head--sub">
      <div class="sheet-head-left">
        <h3 id="payouts-title" class="sheet-title sheet-title--sub">Cobros</h3>
        <span class="chip">${rows.length}</span>
      </div>
      <span class="rail-muted">Total cobrado: ${formatUsd(total)}</span>
    </header>
    <div class="table-wrap">
      <table class="holdings holdings--payouts" role="table">
        <caption class="sr-only">Cobros de la cartera</caption>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">Instrumento</th>
            <th role="columnheader" scope="col">Plataforma</th>
            <th role="columnheader" scope="col">Fecha</th>
            <th role="columnheader" scope="col">Tipo</th>
            <th role="columnheader" scope="col" class="num">Importe</th>
            <th role="columnheader" scope="col" class="num">Acciones</th>
          </tr>
        </thead>
        <tbody role="rowgroup">${body}</tbody>
      </table>
    </div>
  </div>`;
}
