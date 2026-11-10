# Excel Audit — `Libro.xlsx`

File: `C:\Users\CJuan\Dev\personal\organizador_cartera\Libro.xlsx`
Sheet: `Hoja1`
Audited: 2026-10-28.

## Structure

- Rows 2–15: holdings.
  Columns: Ticker, Descripción, Nominales, Precio, % tenencia, Precio promedio de compra, Valor actual, Valor inicial, Rendimiento, Porcentaje de rendimiento, Días promedio de tenencia, unnamed column L.
- Row 16: totals for columns E, G, H, I and total return in J.
- Rows 21–44: daily broker balances for BULL and IOL, with USD, ARS, and implied FX per broker, plus daily variation rows.

## Verified numbers

- Current value (sum of `Nominales × Precio`): **83,191.96**
- Cost basis (sum of `Nominales × Precio promedio de compra`): **74,551.09**
- P&L: **+8,640.87**
- Return: **+11.59%**
- Sum of `% tenencia`: **74.30%** (not 100%)
- Daily tracker total on 2026-10-28: **153,193 USD** / **240,367,000 ARS** (implied FX 1,569.05)

## Findings

1. `% tenencia` is hardcoded. It sums to 74.30% and implies a portfolio total of roughly 114k, not the 83.2k shown by the holdings. It is stale or computed against a different universe.
2. Column L is junk. `L1 = K17 + 1` (a date) while `L2:L15 = K + 1` (numbers). There is no header.
3. The K1 header is corrupted in the file itself: `D�as promedio de tenencia` (mojibake, not an openpyxl display issue).
4. `K17` holds an orphan date (2026-10-28) with no label; it exists only to feed `L1`.
5. The daily tracker does not reconcile with the holdings block: 153,193 vs 83,192. It likely includes bonds/cash or other assets not listed.
6. The daily tracker is a manually repeated 5-row block per date. Adding a day means inserting rows and rewriting formulas. The last date has no variation row.
7. Brokers show different implied FX: BULL 1,564.31 vs IOL 1,570.65 on 2026-10-28.
8. No Excel tables, freeze panes, data validation, conditional formatting, or explicit ARS/USD currency labels.
9. No lot history. `Precio promedio de compra` and `Días promedio de tenencia` are hardcoded results, not formulas. There is nothing to reverse-engineer for FIFO/CPP.

## What to keep

- The field set is a good starting point: ticker, description, nominales, price, average cost, current value, cost, P&L, return, days held.
- The daily broker balance idea is useful; it becomes a snapshot table.
- The per-broker implied FX is a real requirement, not a detail.

## What the app must fix

- Explicit currency and unit per instrument.
- Dynamic portfolio weights.
- Lot-level purchases and sales.
- Computed average cost and days held.
- Immutable daily snapshots instead of manual repeated blocks.
- One base currency (USD) for the global portfolio.
