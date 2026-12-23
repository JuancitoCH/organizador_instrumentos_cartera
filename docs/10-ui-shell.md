# UI Shell

Status: first-run create, encrypted open/save, dirty close, the real dashboard, buy/sell operation entry, inline operation edit/delete, manual valuation editing with cash and snapshots, global/per-platform ARS/USD resolution, a Data912 ticker catalog, live market refresh with MEP/CCL references, and a configurable stale-price policy are wired through storage, encryption, engine, and dashboard; File System Access, auto-lock, and Excel import remain absent.
Last updated: 2026-11-04.

## Scope

This slice builds the UI of the portfolio app:

- The ledger-style workspace, masthead, and ruled rail.
- Empty, demo, and real states; the demo keeps its deterministic five-holding portfolio.
- First-run “Crear cartera”: file name plus passphrase confirmation creates an empty v3 session in memory that starts dirty.
- Real `.cartera` open, passphrase unlock, save/download, and close flows.
- A dashboard built by `buildDashboard` from validated v3 documents, including holdings, totals, composition, TWR from operations and snapshots (D25), and global/per-platform FX resolution.
- A real “Nueva operación” drawer that records buys and sells, creates platform and instrument inline, and writes the first manual mark plus ARS FX.
- An inline operations ledger below holdings that lists lots newest first and edits or deletes them in place.
- A valuation drawer with an editable USD cash balance, manual prices, global FX, and per-platform FX.
- A Data912 ticker catalog that loads live panel symbols on demand and infers instrument type, currency, and quote basis. Data912 does not expose names, so the name stays editable.
- A market rail action that refreshes Data912 quotes and MEP/CCL references, keeps missing quotes, and records a snapshot.
- A persisted stale-price threshold (default 7 days) applied to the dashboard markers.
- Operation and settings drawers, theme handling, toasts, focus management, and the responsive layout.
- A verified single-file production build.

File System Access, auto-lock, and Excel import are **not** part of this slice. The UI imports storage/encryption, the engine-backed dashboard model, the pure operation/valuation/market-refresh builders, the in-memory session, and the Data912 client on demand.

## Stack

- Vanilla TypeScript, no UI framework, no CSS framework, no icon package.
- Vite 8 with `vite-plugin-singlefile` 2.x.
- `decimal.js` for demo totals and the operation preview; no float arithmetic for money. `src/presentation/demo.ts` uses a cloned Decimal constructor and never calls `Decimal.set`, so the engine remains the owner of the global decimal.js configuration. `demoDashboard` reuses the same demo Decimals.
- `happy-dom` for DOM tests; `node:crypto` WebCrypto is injected when the DOM environment lacks `crypto.subtle`.
- Inline SVG icons only. No external fonts or images. Network calls happen only on demand: the Data912 ticker catalog and the market refresh (quotes plus MEP/CCL).
- Brand mark: a “C” with a rising arrow (`icons.brand`), repeated as an inline SVG tab icon in `index.html` so the build stays a single file.
- `src/presentation/app.ts` owns mount, effects, and actions (state shape in `src/presentation/state.ts`); `src/presentation/views.ts` holds the pure section markup; `src/presentation/session.ts` orchestrates create/decrypt/save; `src/application/use-cases/operations.ts` builds the next validated document from one buy; `src/application/queries/dashboard.ts` builds the read-only view model; `src/infrastructure/persistence/cartera-file/download.ts` creates the encrypted download. The split keeps markup, state, storage, calculation, and document mutation separate.
- `tsconfig.json` adds `DOM` and `DOM.Iterable` to `lib` and includes `vite.config.ts`; strict flags stay enabled.

Commands:

```text
npm run dev        # Vite dev server
npm run check      # tsc --noEmit + vitest
npm run build:ui   # vite build + single-file verification
```

`npm run build:ui` must leave exactly `dist/index.html`. The verifier fails when the page contains an external `<script src>` or `<link href>`, or when any extra file is emitted. Data URIs are allowed.

## Design direction

The visual metaphor is a working ledger on a cool desk, not a SaaS dashboard. The sheet is the hero; the rail is a ruled margin, not a stack of cards.

- One bold element: the summary and holdings table.
- Instrument cells pair a bold ticker with the name and a small neutral type chip; the platform is a separate neutral chip.
- No gradients, card grids, soft-shadow stacks, decorative eyebrows, or mixed meta strings.
- Numbered markers appear only in “Cómo empezar”, which is a real sequence.
- Table headers are the only all-caps text. Status chips and labels use sentence case.
- Line lengths stay under 80 characters where the content is prose.

### Tokens

Light theme:

| Token | Value |
|---|---|
| `--bg` | `#E7EBE4` |
| `--surface` | `#F7F8F2` |
| `--surface-raised` | `#FCFCF7` |
| `--surface-sunken` | `#EEF1E8` |
| `--ink` | `#18211C` |
| `--ink-soft` | `#4D5A52` |
| `--ink-faint` | `#5F6D64` |
| `--line` | `#C8D0C6` |
| `--line-strong` | `#A7B2A7` |
| `--accent` | `#2446A8` |
| `--accent-hover` | `#1B357F` |
| `--accent-soft` | `#DDE4F8` |
| `--positive` | `#1E6B55` |
| `--positive-soft` | `#D9E9E1` |
| `--negative` | `#8B3A3A` |
| `--negative-soft` | `#F0DEDC` |
| `--warning` | `#7D5616` |
| `--warning-soft` | `#F1E6C9` |

Dark theme values live under `[data-theme="dark"]` in `src/presentation/styles.css` and use the palette agreed for this slice. The dark `--ink-faint` is `#7F8D83`, chosen so small labels keep at least 4.5:1 contrast on the dark surfaces.

Type:

- Sans: `Aptos`, `Segoe UI Variable`, `Segoe UI`, system fallbacks.
- Numeric: `Cascadia Mono`, `SFMono-Regular`, `Consolas`, `Liberation Mono`, with tabular numerals.
- Body: `0.95rem`, line-height `1.55`.
- Portfolio total: `clamp(2rem, 4.5vw, 3.75rem)`, weight 600, tight tracking.
- Table numbers use the mono face; table headers are small and tracked.

## Layout

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ mark  Cartera          [file stamp]  28 OCT 2026  Abrir Guardar + Nueva  │
│       Libro de tenencias                                  [tema] [ajustes]│
├───────────────────────────────────────────────┬──────────────────────────┤
│ Tenencias                          [Demo]     │ Archivo                  │
│                                               │ Demo / No guardado       │
│ Valor de cartera                              │ Datos de ejemplo...      │
│ USD 15.350,53                                 │                          │
│ ─────────────────────────────────────────     │ Composición              │
│ Costo    │ Resultado │ Efectivo │ Rendimiento│ ███████████████████      │
│ ...      │ ...       │ ...      │ 7,42 %     │ legend                   │
│ ─────────────────────────────────────────     │                          │
│ table of holdings / empty state               │ Mercado                  │
│                                               │ Data912  Sin consultar   │
│                                               │ MEP / CCL —              │
└───────────────────────────────────────────────┴──────────────────────────┘
```

- Max width 1440px, 24px workspace gap.
- Desktop workspace: `minmax(0, 1fr) 320px`.
- Rail: transparent, one left rule, sections separated by horizontal rules.
- Ledger: one surface, 4px radius, one border, no decorative shadow.
- Background: flat.
- Mobile below 1000px: one column, rail below.
- Mobile below 720px: two-column summary, stacked table cards with `data-label` pseudo-elements, full-width drawers.

## State and interaction

```ts
interface UiState {
  view: 'empty' | 'demo' | 'real';
  theme: 'light' | 'dark' | 'system';
  drawer: 'operation' | 'payout' | 'valuation' | 'settings' | 'unlock' | 'create' | null;
  selectedFileName: string | null;
  dashboard: Dashboard | null;
  operationCatalog: OperationCatalog | null;
  instrumentSuggestions: Data912CatalogEntry[];
  market: MarketState;
  operationLedger: OperationLedgerRow[] | null;
  operationDraft: OperationDraft | null;
  operationEditLotId: string | null;
  payoutCatalog: PayoutCatalogEntry[] | null;
  payoutLedger: PayoutLedgerRow[] | null;
  payoutDraft: PayoutDraft | null;
  payoutEditId: string | null;
  valuationDraft: ValuationDraft | null;
  busy: boolean;
  unlockError: string | null;
  pendingFileName: string | null;
  createFileName: string;
  createError: { field: 'fileName' | 'passphrase' | 'passphraseConfirm'; message: string } | null;
}
```

`operationCatalog` holds the serializable platform/instrument options for the open real operation drawer. `instrumentSuggestions` caches the Data912 ticker catalog for the session. `market` holds the refresh status, last result, MEP/CCL values, and the guard epoch; it resets on open, create, close, clear, manual valuation, and every operation write. `operationLedger` holds the newest-first rows rendered below Tenencias; `paint()` rebuilds it for every real-view render. `operationDraft` and `operationEditLotId` hold the lot being edited; they are cleared by close, view changes, and successful submit so stale references cannot survive a session change.

`renderApp(state, today)` returns a complete HTML string. `mountApp(root)` owns the side effects:

- One delegated `click`, one `input`, one `change`, and one `submit` listener.
- One document `keydown` listener for Escape and the focus trap.
- One `matchMedia('(prefers-color-scheme: dark)')` change listener re-applies the
  theme while the preference is Sistema; it is removed on `destroy`.
- Re-render only on state changes; typing inside the demo operation form updates the preview in place, and the real operation form updates its new-platform/new-instrument/FX sections in place without repainting or losing focus.
- Operation, create, and settings drawers return focus to the button that opened them. The unlock drawer does not return focus to the hidden file trigger; it focuses the passphrase field on open and after an error. The create drawer focuses the file name on open and after a file-name error. The real operation drawer focuses the platform select on open and the offending control after a validation error.
- `beforeunload` is registered only while the open session is dirty; the listener is removed on `destroy` and whenever the session becomes clean.
- `pendingFileText` holds the encrypted file text until the unlock succeeds; decryption produces the document. The document and passphrase live only in the in-memory session; neither is written to `localStorage` or `sessionStorage`.

Masthead behavior:

- `Sin archivo` uses the warning token; `Demo` uses the accent token; a real session shows `Abierto: <name>` in the accent token.
- “Abrir” opens a hidden `.cartera` / JSON file picker. The UI rejects files larger than 50 MiB before reading them.
- Open, save, new operation, and the file input are disabled while a read, decrypt, or save is in progress.
- The theme icon cycles light, dark, and system.
- “Guardar” requests an encrypted download and is a no-op with a toast when no session is open.

Create flow:

1. The empty ledger offers “Crear cartera” (`data-action="create-file"`) as the primary action, with “Abrir cartera” and “Ver demo” as secondary actions. The copy no longer promises operation loading.
2. The create drawer asks for a file name (default `mi-cartera`), a passphrase, and the repeated passphrase. It validates a non-empty trimmed name, at least 8 trimmed passphrase characters, at most 1024 characters, and an exact match before any session exists. Each offending field gets a Spanish `role="alert"` message, `aria-invalid="true"`, and `aria-describedby`.
3. Success calls `CarteraSession.create`, which wraps `createEmptyCartera()` in a dirty in-memory session with the normalized `.cartera` file name and a valid empty dashboard. The app switches to the real view, shows `Abierto: <name>`, keeps zero totals with “No hay tenencias abiertas.”, enables Guardar, and toasts that the file must be saved/downloaded to keep it.
4. The created session registers `beforeunload` immediately. Closing asks “Hay cambios sin guardar. ¿Cerrar la cartera igual?” until a save succeeds.
5. Save prepares and encrypts the empty document, initiates the download, and only then commits the clean session; the file name ends in `.cartera` and close no longer asks. A failed download leaves the session dirty.
6. Escape and the close control return focus to the “Crear cartera” trigger when not busy. The passphrase is never written to storage or left in the DOM after creation.

Real session flow:

1. `change` on the file input reads `file.text()`, resets the input value, and opens the “Abrir cartera” drawer with the file name escaped. If the read rejects, the busy state clears, a toast reports the failure, and focus returns to the open-file control.
2. Submitting the passphrase prevents the default submit, rejects an empty/whitespace value locally, and calls `CarteraSession.open`.
3. An epoch token invalidates a stale resolve after a cancel, a reset path, or a newer attempt; closing the drawer, switching views, and closing the file all bump it. An in-flight decrypt cannot be cancelled while busy: Escape and the close controls are inert until it resolves, and the epoch drops the result if the session was reset meanwhile. A wrong passphrase or tampered file keeps the drawer open and the previous session intact. If the current session is dirty, a successful open first asks “Hay cambios sin guardar. ¿Abrir otra cartera igual?”; cancelling keeps the current session.
4. Success sets `view = 'real'`, stores the dashboard and file name, restores body scroll, paints, and toasts “Cartera abierta.”.
5. Save calls `session.prepareSave()`, downloads the encrypted envelope with `downloadCartera`, then calls `session.commitSave()`, refreshes the dashboard, and toasts “Cartera guardada.”. If the download cannot be initiated, the session stays dirty and the unload guard remains active; a toast reports the failure.
6. Close asks for confirmation only when `session.isDirty()`, then clears the session, dashboard, file name, pending file, drawer, body scroll, and input value. Closing a demo clears to the empty state; closing empty shows a toast.

`CarteraError` codes map to Spanish copy: `DECRYPT_FAILED`, `PASSPHRASE_TOO_WEAK`, `UNSUPPORTED_VERSION`, `INVALID_FORMAT`, `INVALID_DOCUMENT`, `FILE_TOO_LARGE`, `CRYPTO_UNAVAILABLE`, `INVALID_KDF`, `INVALID_CIPHER`, and `INVALID_PAYLOAD`. Raw DOM exceptions never reach the UI.

Valuation states:

- Summary metrics use `state.dashboard`. If the dashboard is missing, incomplete, or in error, every money metric and TWR renders `—`; zero totals are never presented as a valuation.
- `incomplete` replaces the table with a “Valuación incompleta” warning panel, the issue list, and the “Cargar valuación” action, which opens the manual valuation drawer. No partial totals are shown.
- `error` replaces the table with an error panel containing the mapped Spanish message and the code. No raw error is rendered.
- A valid dashboard with no open positions shows “No hay tenencias abiertas.” while cash stays in the summary.
- Composition renders the dashboard entries directly: session cash appears as “Efectivo”, a cash-only portfolio shows “Efectivo 100,0 %”, and “Sin posiciones” appears only for a valid, empty composition.
- Demo and real views share the same holding row. Stale prices append their date to the price subline; stale platform FX appears in the platform subline and title.

Operation drawer:

- The demo keeps its prototype `#operation-form`: Compra/Venta, demo instrument, platform, date, quantity, price, currency, FX, fees, and notes, with a live Decimal preview. Its primary “Guardar operación” button remains disabled; the demo is read-only.
- In the empty state “Nueva operación” does not open a form and toasts `Primero creá o abrí una cartera.`
- In a real session the action opens `#real-operation-form` inside the drawer and focuses the platform select. The catalog comes from `buildOperationCatalog`: existing platform and instrument options, plus “Nueva plataforma…” and “Nuevo instrumento…”. When the catalog is empty those new options are selected by default and their input sections are visible.
- New platform inline fields: name. New instrument inline fields: ticker, name, type, currency, and quote basis. Platform and instrument errors share one pre-rendered `role="alert"` slot per field.
- The ticker field offers a Data912-backed `<datalist>`. “Buscar tickers en Data912” fetches the six live panels in parallel, dedupes by ticker, and caches the entries in `instrumentSuggestions`; selecting a ticker fills type, currency, quote basis, and the name only when blank. Data912 has no instrument names, so the name remains editable.
- Operation fields: date (defaults to the app's local today), quantity, price, fees, and notes. Compra and Venta are both selectable; a sell needs an existing position and cannot exceed the chronological quantity available at its date.
- “Usar precio de Data912” sits next to the price input. It fetches the live quote for the selected instrument — an existing instrument from the document, or a new one synthesized from the form's ticker, type, currency, and hidden panel — and fills the price input as an explicit user choice. Data912 refreshes its feed every 20 seconds and does not provide per-symbol last-trade timestamps; the response time is not proof of a recent trade. For ARS instruments with a blank FX the action also fills the MEP reference; a typed FX is never overwritten. Instruments without a Data912 panel or with no quote report it without touching the form.
- Initial valuation: an optional mark price and an FX field shown only for ARS instruments. Blank FX resolves the latest effective platform/global rate on or before the operation date, with an explicit input taking precedence. The hint and placeholder update when the selected platform or operation date changes. Explicit FX is recorded on the trade date; it cannot change current valuation FX when the trade is backdated. A blank mark preserves an existing current quote; without one it falls back to the transaction price.
- Platform, instrument, and instrument-currency changes toggle the new-platform/new-instrument sections and the FX field in place. Selecting an existing instrument or platform only fills an empty mark or FX input, so typed values are never overwritten.
- Submit reads an `OperationInput`. A new operation calls `session.recordOperation(input, { today })`; an edit calls `session.updateOperation(lotId, input, { today })`. Success refreshes the dashboard, syncs the dirty-only `beforeunload` guard, closes the drawer, restores focus, and toasts either “Operación agregada…” or “Operación actualizada…”. The session stays dirty until Guardar.
- `OperationInputError` renders its Spanish message in the field slot, sets `aria-invalid="true"` on the offending control, and focuses that control without repainting: typed values stay and the dashboard is unchanged. The focus map is platform → platform name when `__new__` else platform select; instrument → ticker when `__new__` else instrument select; `fxRate` → FX; `markPrice` → mark price; any other field → its matching input. `CarteraError` becomes the existing mapped toast and keeps the form open.
- Catalog option labels are escaped with `escapeHtml`.

Inline operations ledger:

- The real view renders an “Operaciones” subsection directly below Tenencias, not a drawer. It lists lots newest first with ticker/name, platform, date, signed quantity, native price, and Editar/Eliminar buttons.
- Editar reopens `#real-operation-form` prefilled with the lot's side, platform, instrument, date, quantity, price, fees, FX, and notes. The mark price stays empty and the current quote is preserved unless a new mark is entered.
- Editar replaces the lot; Eliminar asks `window.confirm` first. Both remove an orphan position, reject any resulting chronological oversell, and rebuild snapshots from the affected date (D25). After either change, `paint()` rebuilds the inline ledger.

Payouts and automatic cash (D27):

- The operation drawer has a `movesCash` checkbox before the preview: “Descontar del efectivo” for a buy, “Sumar al efectivo” for a sell. The hint shows the available balance and, for dates before `cashAsOf`, says that balance already includes them. A new operation follows `defaultMovesCash` on every side or date change (typed or filled by a phrase) until the user clicks the box; an edit starts from the stored value and never changes by itself. The preview adds “Efectivo después” (replacing the old amount on edits), in the loss tone when negative. Error field `cash` focuses the checkbox.
- “Registrar cobro” in the Operaciones header opens `#real-payout-form`: kind, holding, date, net amount, currency, FX (ARS only; blank records the effective rate), the cash checkbox, a preview and notes. Kind and currency defaults come from the instrument type (`src/presentation/payout-form.ts`) and stop following the holding once chosen by hand.
- A “Cobros” section appears below operations when there are payouts, with a count, “Total cobrado”, and edit/delete (delete confirms).
- Holdings show “Cobros +USD X” under Resultado, and the performance results add “Dividendos y renta cobrados”; both only when non-zero.
- Typing a different balance in the valuation drawer makes it the new starting point for automatic cash.

Valuation drawer (B2c):

- The real rail and the incomplete-state panel expose “Actualizar valuación” / “Cargar valuación”; the empty and demo views keep the guard toast. Opening a real session builds a `ValuationDraft` from the document and focuses the first price input (or the date when there are no rows).
- The drawer shows a valuation date defaulting to the app's local today, an editable “Efectivo (USD)” balance, one price input per open instrument (prefilled from the latest quote), a global ARS/USD input, and one optional FX input per platform that holds ARS instruments (prefilled only from a platform override; blank falls back to the global rate, “ARS por 1 USD”). USD-only holdings render no FX field. A cash-only portfolio can be valued.
- “Consultar MEP” and “Consultar CCL” fetch the current Data912 reference only when the valuation date is today. The user explicitly applies the result to global FX, can edit it (which changes the source to manual), and sees the consultation timestamp. The valuation date cannot precede the last snapshot: historical quote backfill is unsupported, so neither a current online rate nor a historical manual price can silently replace current portfolio data.
- The drawer records a net external USD flow for its date (positive contribution, negative withdrawal) separately from purchases and sales. A blank input preserves existing flows for that date; entering zero removes them, and entering an amount replaces that date's flow to avoid double counting. The flow is a record only: the return comes from the trades and ignores cash (D25). Operations and payouts move cash only when their checkbox is ticked (D27).
- Submit reads `ValuationInput`, calls `session.applyValuation(input, { today })`, refreshes the dashboard, syncs `beforeunload`, closes the drawer, restores focus to the trigger, and toasts “Valuación actualizada. Guardá el archivo para conservarla.” A successful write marks the session dirty and replaces the same-date snapshot; older snapshots stay.
- `ValuationInputError` renders a Spanish `role="alert"` field error for `date`, `cash`, `globalFx`, `price:<id>`, or `fx:<id>`, sets `aria-invalid`, focuses the matching control, and does not repaint, so typed values survive. Engine/storage failures map to a toast and keep the drawer open.
- The data layer rejects non-positive prices/FX, negative cash, invalid, historical, or future dates, and marks the snapshot at `max(document.valuationAsOf, input.date)`. Empty holdings are valid when cash is present. A blank platform FX removes that platform's overrides and uses `globalFx`; an explicit platform FX keeps precedence. If neither exists, submission fails on `fx:<id>`. Quotes are one-per-instrument and snapshots are one-per-date; there is no snapshot-history UI or historical quote backfill yet.

Market rail:

- “Actualizar mercado” is enabled only in the real view with open Data912-backed holdings. It runs `fetchInstrumentQuotes` and the MEP/CCL fetches in parallel, then applies valid quotes to the session. Data912 refreshes its feed every 20 seconds; it does not promise real-time prices or expose a last-trade time for each symbol.
- The rail shows the refresh status (idle, loading, success, or error), the updated and missing counts, the MEP/CCL median references formatted in ARS, and one row per refreshed instrument with its ticker, formatted price, and Data912 consultation time. The timestamp is not a last-trade time; an illiquid symbol can still have an older upstream close. A missing quote keeps the previous price and is reported in the toast.
- Legacy manual CEDEAR, ARS stock, bond, and note instruments are linked to Data912 on their first successful quote, so existing portfolios become refreshable without recreating operations.
- A refresh date before `valuationAsOf`, an invalid date, or a total quote failure maps to a Spanish error and does not mutate the document. Partial panel failures are not fatal.
- A successful refresh advances the valuation date, replaces the current prices, records a snapshot, rebuilds the dashboard and ledger, and leaves the session dirty until Guardar.

Settings drawer:

- Theme segmented control works immediately, persists under `cartera.theme` with `try/catch`, and follows `prefers-color-scheme` in Sistema mode.
- Display currency is fixed to USD; ARS is visibly disabled with “Próximamente”.
- Stale-price days default to 7 and persist in `document.settings.stalePriceDays` (integer 1–365). Changing the value rebuilds the dashboard immediately and marks the session dirty.
- File information shows the open file name, valuation date (or `—`), AES-256-GCM encryption, and the passphrase policy. “Cerrar cartera” clears the session; “Borrar datos locales” is disabled.
- About lines are separate: version, local engine, no telemetry.

## Demo data

`src/presentation/demo.ts` builds five holdings with Decimal math:

| Instrument | Platform | Quantity | Native price | Basis | FX | Cost USD | Days held |
|---|---|---|---:|---|---|---:|---:|
| AAPL CEDEAR | IOL | 120 | ARS 28,560 | per unit | 1,570 | 1,980 | 412 |
| GGAL | Bull | 300 | ARS 6,200 | per unit | 1,564.31 | 1,050 | 210 |
| AL30 | IOL | 10,000 VN | ARS 84,920 per 100 VN | per 100 VN | 1,570 | 5,100 | 180 |
| BBA27 | Bull | 5,000 VN | USD 106.00 | % of par | — | 5,150 | 95 |
| FCI Balanz Capital Ahorro | Balanz | 25 cuotapartes | ARS 1,234.56 | per cuotaparte | 1,570 | 18.50 | 60 |

Cash is USD 1,250 and appears only in totals and composition. Demo totals:

- Portfolio value: USD 15,350.53
- Cost: USD 13,298.50
- Unrealized result: USD 802.03
- Position weight: 91.86% (displayed 91.9%)
- Cash weight: 8.14% (displayed 8.1%)
- TWR: 7.42%

Weights are computed against total value including cash and sum to 100% within the test tolerance. The demo table is static; there is no sorting or row action in this slice. `demoDashboard` exposes the same data through the `Dashboard` shape so the demo and real views share rendering code. The demo is never saved.

## Real vs prototype

| Area | Real now | Still absent |
|---|---|---|
| Layout and theme | Complete; CSS tokens and persisted preference | — |
| Demo portfolio | Decimal computation, totals, weights, composition, read-only `demoDashboard` | Saving demo data |
| Real dashboard | `CarteraSession` + `buildDashboard`: holdings, totals, composition, TWR (D25), incomplete/error states | — |
| New file | “Crear cartera” drawer, local validation, `CarteraSession.create`, dirty session, empty real dashboard | File System Access |
| File open | `.cartera` picker, 50 MiB guard, passphrase drawer, decrypt/validation errors, stale-resolve guard | File System Access API |
| File save | Re-encrypt, download `application/vnd.cartera+json`, update file name and dashboard | File System Access API |
| Close session | Dirty confirmation, clear state, `beforeunload` warning | Auto-lock |
| Operation form | Real buy/sell drawer, inline platform/instrument creation, initial mark/FX, engine validation, dirty/save round-trip; demo prototype unchanged | — |
| Performance tab | “Rendimiento”: value vs invested capital by range (1M/3M/1A/Todo), last change, gains by instrument, realized/unrealized result, composition by type, platform and currency; keyboard and pointer chart reading, data table | Backfill of past days |
| Operations ledger | Newest-first lots, edit with prefilled form, delete with confirmation, oversell guards, snapshot rebuild | Bulk actions, filters |
| Valuation | Manual price/FX drawer, same-date snapshot replacement, TWR refresh, dirty/save round-trip | Snapshot history, MEP/CCL prefill |
| Settings | Theme, real file facts, valuation date, encryption facts, persisted stale-day threshold, close session | Platform/FX configuration |
| Market | Data912 quote refresh, MEP/CCL references, missing-quote report, snapshot write, stale-price markers | Automatic scheduling, historical backfill |
| Engine | Real valuation through `buildDashboard`, operation writes through `applyOperation`, and snapshot writes through `applyValuation` | Historical snapshot editing |
| Storage | Complete `.cartera` decrypt, validate, and encrypt | — |

## Accessibility

- Visible `:focus-visible` ring using `--accent`.
- Icon-only buttons have `aria-label` and `title`.
- Drawers use `role="dialog"`, `aria-modal="true"`, and a labelled title.
- Focus moves into the dialog on open. Operation, valuation, create, and settings dialogs return focus to their trigger on close; the unlock dialog does not restore focus to the hidden file trigger, and instead focuses the passphrase field on open and after an error.
- Tab and Shift+Tab wrap inside the dialog; Escape closes it and cancels a pending file without replacing the current session, but only when not busy. While busy, Escape is ignored and the drawer close controls are disabled.
- The unlock, create, real operation, and valuation errors use `role="alert"`; the offending input sets `aria-invalid` and references its error through `aria-describedby`. Operation and valuation errors keep the drawer open and focus the mapped control.
- Toast uses `role="status"` and `aria-live="polite"`.
- `prefers-reduced-motion` disables the single ledger reveal and drawer transitions.
- The mobile table keeps the same column labels through `data-label` pseudo-elements.
- Native controls, `color-scheme`, and token contrast are kept legible in both themes. Small-text tokens (`--ink-faint`, `--warning`) meet at least 4.5:1 against their surfaces.

## Tests and build

Coverage:

- `tests/ui-format.test.ts` — USD, signed USD, ARS, native price, percent, quantity, date.
- `tests/ui-demo.test.ts` — row count, native basis values, totals, P&L, weights, TWR.
- `tests/performance.test.ts` — return from trades, history rebuild, corrections of price and FX.
- `tests/ui-performance.test.ts`, `tests/ui-performance-render.test.ts` — performance model, axis labels, tab, ranges, chart keyboard and pointer.
- `tests/ui-dashboard.test.ts` — real dashboard holdings, incomplete/error states, stale prices/FX, the configurable stale threshold, closed positions, TWR selection.
- `tests/ui-session.test.ts` — in-memory session open/save, file name, and no browser storage; create produces a dirty empty v3 session whose saved envelope decrypts back to an empty document and clears dirty; `recordOperation` applies a buy, rejects invalid input without mutation, and survives save/reopen; `setStalePriceDays` validates and persists the threshold.
- `tests/ui-operations.test.ts` — decimal parsing, unit derivation, first-buy document updates, automatic Data912 panel inference, platform/instrument reuse, quote bases, validation messages, catalog snapshots, sells and oversell guards, edit/delete atomicity, ledger ordering, drafts, and session record/update/delete/save/reopen.
- `tests/ui-payouts.test.ts` — cash checkbox defaults and preview, payout record/edit/delete, type defaults, totals, escaping, and state reset.
- `tests/ui-fx.test.ts` — date-aware platform/global FX precedence, ties, target-date filtering, and source reporting.
- `tests/market-refresh.test.ts` — open-instrument selection, quote replacement, snapshot write, missing-quote retention, legacy manual-instrument linking, ignored closed/manual/unknown instruments, and validation errors.
- `tests/ui-valuation.test.ts` — valuation draft grouping, one price per instrument, ARS-only FX rows, manual apply, same-date snapshot replacement, TWR, USD without FX, empty holdings, and atomic session failures/save/reopen.
- `tests/ui-session-render.test.ts` — happy-dom real flows: encrypted v2 fixture, file-input change, unlock drawer, real ticker/totals, wrong passphrase, incomplete valuation and its valuation drawer, save/download, close, the real operation drawer (first buy, save/reopen, validation focus/typed values, platform/instrument reuse, ARS/USD FX visibility, sell, ledger edit/delete); the market rail refresh (fetch wiring, MEP/CCL display, legacy instrument linking, save/reopen); plus valuation open/edit/save/reopen, price validation focus with typed FX preserved, no FX for USD, create drawer focus/Escape, field validation (including the 1024-character maximum), empty real dashboard, dirty `beforeunload`/close confirmation, clean close after save, failed-download dirty preservation, and dirty-open cancellation.
- `tests/ui-hardening.test.ts` — file size guard, error copy, real edge states (cash-only composition, stale prices, engine error, null TWR), settings/storage boundaries, close paths, busy controls (including create and panels), read-error focus, unlock/create accessibility, and file-read epochs.
- `tests/ui-render.test.ts` — happy-dom mount, empty-state create CTA and operation guard, demo switch, create/operation/settings drawers, Escape/focus return, implicit-submit blocking, fee validation, file-name escaping, and no network.

Results at the end of the slice:

- `npm run check`: typecheck clean; 364 tests passing across 20 files.
- `npm run build:ui`: `dist/index.html`, 271,578 bytes; single-file verification passed.

## Real-browser QA

On 2026-10-29, Edge headless (via CDP, real time) opened a real encrypted v2 fixture (100,000 PBKDF2 iterations) through the actual file input and passphrase drawer.

- Desktop 1440×1000: AAPL/IOL, 10 CEDEARs, value `USD 681,91`, cost `USD 200,00`, result `-USD 18,09` (`-9,04 %`), cash `USD 500,00`, TWR `7,42 %`; composition AAPL 26,7 % / Efectivo 73,3 %; no demo rows, no error, no horizontal overflow.
- Mobile 500×1100: same data; ledger stacks with `data-label` rows; the rail stacks below; `documentElement.scrollWidth === clientWidth === 500` after removing the temporary QA log.
- The real flow completed `importKey` → `deriveKey` → `decrypt` successfully. The screenshots live in the temp QA directory.
- In a follow-up Edge session on 2026-10-30, “Guardar” produced a 1,945-byte `application/vnd.cartera+json` Blob with PBKDF2-SHA256 600,000 iterations. Decrypting the captured envelope with `decryptCartera` returned the fixture document (AAPL, cash 500, valuation 2026-10-28), so the browser save payload is valid.
- Also on 2026-10-30, the built `dist/index.html` first-run flow was exercised end to end in Edge: empty state → “Crear cartera” → default name/passphrase → `Abierto: mi-cartera.cartera`, zero totals, no error, save enabled. The passphrase was absent from the body, `localStorage`/`sessionStorage` stayed empty, and `beforeunload` was dirty; after Guardar the toast appeared, dirty cleared, and the captured 721-byte envelope (600k PBKDF2) decrypted to an empty v2 document.
- On 2026-11-03, the built `dist/index.html` valuation flow ran in Edge via CDP: opened `operacion-saved.cartera`, “Actualizar valuación” prefilled AAPL at `ARS 28.560` and IOL FX at `1.570` with today's date focused on the price, and submitted `ARS 30.000` / `1.100`. The dashboard moved to `USD 272,73`, `+USD 145,28`, `+113,98 %`, valuation `03 NOV 2026`, dirty and `beforeunload` active; Guardar cleared dirty and produced a 2,557-byte `application/vnd.cartera+json` Blob (600k PBKDF2, payload 2,328). Reopening that captured envelope restored `ARS 30.000` / `1.100` and the same totals with no error. TWR stays `—` because that file has only the new snapshot.
- Sell, edit, and delete were verified through the happy-dom integration tests and the single-file build, not a manual Edge session. The remaining browser check is visual: the ledger table inside the drawer at desktop and narrow widths.
- File delivery is still a manual check: this Edge/CDP environment did not write a download file even for a direct `<a download>` to a static text file. That is a harness limitation, not evidence that the app’s anchor fails in a normal user session.
- Harness note: Edge headless with `--virtual-time-budget` leaves PBKDF2 `deriveKey` pending during crypto QA. That is a test-harness limitation, not a product failure; use CDP with real time for this flow. `deriveBits` resolves under virtual time, which is why the isolated crypto probe can be misleading.

## Next slice

1. Add File System Access and auto-lock UX.
2. Add snapshot-history and instrument-detail views.
3. Add historical quote backfill with correct same-date quote retention and TWR recomputation.
4. Excel opening-lot import and reconciliation.

## Guided tour and Help (D20)

- `src/presentation/tour.ts` defines 9 steps: welcome, holdings, new operation, market refresh, valuation, file, theme/settings, Help, and the start buttons.
- Anchors: `data-tour="holdings|new-operation|market|valuation|file|preferences|help|start"`.
- First visit: auto-start from the start screen over the demo; closing or finishing sets `localStorage["cartera.tour.v1"]` and returns to the start screen.
- Help (`data-action="start-tour"`, "?" icon) reopens it in any view; drawers close first. Focus returns to Help on close. Escape, the ×, and the overlay close it; arrow keys navigate.
- Popover is themed with app tokens (`.tour-popover`); motion is off under `prefers-reduced-motion`.

## Dark theme tokens (D20)

Slate night: `--bg #11141b`, `--surface #161a22`, `--surface-raised #1c212b`, `--ink #e6e9ef`, `--ink-soft #a7aebc`, `--ink-faint #8a92a2`, `--accent #93a8ff`. Green (`--positive #74c7a4`) only marks gains.
