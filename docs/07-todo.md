# Current TODO Snapshot

Last updated: 2026-11-10.

## Done

- [x] Audit `Libro.xlsx`; save findings.
- [x] Research market-data APIs (Data912, Rava, IOL, Bull, Yahoo, dolarapi, BYMA).
- [x] Verify Data912 CORS from `file://` / `null` origin.
- [x] Decide Data912 as the MVP source; Rava deferred.
- [x] Decide single downloadable HTML + encrypted `.cartera` file.
- [x] Decide USD base + per-platform FX.
- [x] Decide purchases/sales + CPP default.
- [x] Decide Decimal.js and decimal strings.
- [x] Save backlog/risk register in Engram (`planning/cartera-backlog`).
- [x] Install and audit `frontend-design` skill.
- [x] Refresh `.atl\skill-registry.md`.
- [x] Create local `docs/` folder and write the design docs.

## Done — calculation engine

- [x] Scaffold TypeScript + Vitest + Decimal.js.
- [x] `src/engine/types.ts`, `errors.ts`, `decimal.ts`, `dates.ts`.
- [x] `src/engine/units.ts` — all four quote bases, ARS/USD, zero-price valuation.
- [x] `src/engine/cpp.ts` — CPP, quote-basis conversion, fees, oversell/negative-cost guards.
- [x] `src/engine/portfolio.ts` — aggregate positions, weights, cash, P&L, closed positions.
- [x] `src/engine/days.ts` — proportional lot consumption, full-close reset.
- [x] `src/engine/twr.ts` — start-of-day flows, chained TWR.
- [x] `src/engine/snapshot.ts` — snapshot building, stale flags, invalidation.
- [x] `src/engine/index.ts` — public exports.
- [x] `tests/` — 98 tests passing; `npm run check` runs typecheck + tests.
- [x] Fresh reliability reviews of Phase 1 and Phase 2a; the critical CPP 100x bug and the closed-position/`asOf` issues were fixed.
- [x] Phase 2b inline audit; added the `INVALID_SNAPSHOT_ORDER` guard.

## Done — .cartera storage

- [x] Phase A: versioned `CarteraDocument`, Zod validation, referential integrity, migration entry point, serialization.
- [x] Phase B: base64 helpers, PBKDF2-SHA256 + AES-256-GCM envelope, AAD header binding, typed errors.
- [x] `tests/storage-schema.test.ts` + `tests/storage-crypto.test.ts`; 144 tests total; `npm run check` green.
- [x] Inline security audit: AAD, iteration bounds, passphrase policy, salt/IV freshness, and tamper mapping verified.
- [x] Schema v2: `valuationAsOf`, `cashUsd`, and current `prices`; v1 migrates without inventing values; envelope stays v1.

## Done — Data912 adapter

- [x] D1. Live quotes: `fetchLive`, decimal normalization, typed errors, panel mapping.
- [x] D2a. Data912 FX references: `fetchMep`/`fetchCcl`, median references; manual price override in `resolvePriceQuotes`. Full D2 (dolarapi + per-platform FX) stays open.
- [x] D3. Historical: `fetchHistorical`, ISO validation, ascending sort, last-row-wins dedupe, `NO_DATA`.
- [x] `tests/data912.test.ts` with an injected fake `fetchImpl`; no network calls in tests.

## Done — UI shell

- [x] Vite 8 + `vite-plugin-singlefile` build with `scripts/check-single-file.mjs`.
- [x] Ledger layout, masthead, ruled rail, and light/dark design tokens.
- [x] Empty and demo states with Decimal demo totals and composition.
- [x] Operation drawer with live Decimal preview; no persistence yet.
- [x] Settings drawer with working theme persistence and read-only file facts.
- [x] `tests/ui-format.test.ts`, `tests/ui-demo.test.ts`, `tests/ui-render.test.ts` (happy-dom).
- [x] Real-browser QA with Edge headless at desktop and narrow widths: empty, demo, operation drawer, light/dark, and the stacked mobile table. No horizontal overflow at the narrow CSS viewport.
- [x] Hardening: demo Decimal clone instead of global mutation, implicit form submit blocked, fee validation, dynamic strings escaped, and small-text contrast raised to 4.5:1.
- [x] `npm run check` green; `npm run build:ui` produces one 79,158-byte `dist/index.html`.

## Done — real session UI

- [x] `View` includes `real`; `Drawer` includes `unlock`; `UiState` carries `dashboard`, `busy`, `unlockError`, and `pendingFileName`.
- [x] `demoDashboard` exposes the existing demo portfolio through the `Dashboard` shape; demo remains read-only and cannot be saved.
- [x] File open: 50 MiB guard, async `file.text()`, text kept only in a closure, passphrase drawer, decrypt, and real dashboard.
- [x] Explicit incomplete and error states with Spanish messages, issue list, no partial totals, and next-stage actions.
- [x] Save: re-encrypt, download `application/vnd.cartera+json`, refresh the dashboard/file name, and toast.
- [x] Close: dirty confirmation, cleared session/dashboard/file state, and a dirty-only `beforeunload` warning.
- [x] Real-mode “Nueva operación” was guarded; B2b replaced the placeholder toast with the real buy drawer. Data912 remains unconnected.
- [x] `tests/ui-session-render.test.ts`: encrypted v2 fixture, unlock, wrong passphrase, incomplete valuation, save/download, close, and the real operation drawer.
- [x] `npm run check` green; `npm run build:ui` produces one single-file `dist/index.html`.

## Done — first-run create (B2a)

- [x] Empty-state primary “Crear cartera” plus “Abrir cartera” and “Ver demo”; copy no longer promises operation loading.
- [x] Create drawer with file name (default `mi-cartera`), passphrase, and confirmation; Spanish field errors with `role="alert"`, `aria-invalid`, and `aria-describedby`.
- [x] `CarteraSession.create` wraps `createEmptyCartera`; the new session starts dirty with a normalized `.cartera` file name and a valid empty dashboard.
- [x] Save encrypts and downloads the empty portfolio, then clears dirty; close confirmation and `beforeunload` are reachable until that save succeeds.
- [x] Tests cover create/save round-trip, dirty transitions, empty dashboard, focus/Escape, validation, busy controls, and no storage; `npm run check` green; `npm run build:ui` produces one single-file `dist/index.html`.
- [x] Real Edge CDP QA: create `mi-cartera`, empty real dashboard, dirty `beforeunload`, save toast, clean state, and a 721-byte 600k-PBKDF2 envelope that decrypts to an empty v2 document.
- [x] Hardening: a failed download leaves the session dirty with the unload guard; opening another file while dirty asks first; >1024-character passphrases are rejected in the drawer; create uses the local calendar date.

## Done — real operation drawer (B2b)

- [x] Real `open-operation` opens `#real-operation-form` with the platform select focused; empty view toasts `Primero creá o abrí una cartera.`; demo keeps its prototype `#operation-form`.
- [x] Inline platform and instrument creation with existing catalog options, `__new__` defaults when the catalog is empty, and escaped labels.
- [x] Buy-only operation fields (Venta disabled), date defaulting to local today, quantity, price, fees, notes, optional mark price, and ARS-only FX with platform/instrument current-value prefill.
- [x] In-place section toggles and blank-only FX/mark prefill preserve typed values and focus; no full repaint while typing.
- [x] `OperationInputError` renders a Spanish `role="alert"` field error, sets `aria-invalid` on the mapped control, and focuses it; `CarteraError` maps to a toast without closing the form.
- [x] Success calls `session.recordOperation(input, { today })`, refreshes the dashboard, clears the catalog, syncs `beforeunload`, closes the drawer, restores focus, and toasts the save reminder.
- [x] Tests cover first buy, save/decrypt/reopen, validation focus/typed values, platform/instrument reuse without duplicates, and ARS/USD FX visibility.
- [x] `npm run check` green with 299 tests across 17 files; `npm run build:ui` produces one 229,948-byte `dist/index.html`.

## Done — manual valuation editor (B2c)

- [x] Data layer: `buildValuationDraft` and `applyValuation` update one manual price per open instrument and ARS-platform FX, advance `valuationAsOf`, replace the same-date snapshot, compute TWR, and validate atomically.
- [x] Real rail and incomplete-state actions open `#valuation-form`; the drawer prefills latest prices/FX, defaults the date to local today, and hides FX for USD-only holdings.
- [x] Submit calls `session.applyValuation(input, { today })`, refreshes the dashboard, clears the draft, syncs `beforeunload`, restores focus, and toasts the save reminder.
- [x] `ValuationInputError` maps date/price/FX failures to `role="alert"` field errors with `aria-invalid` and focus, without wiping typed values; engine/storage failures keep the drawer open.
- [x] Tests cover the pure apply path and UI open/edit/submit/dirty/save/decrypt/reopen, validation focus with typed FX preserved, incomplete-state opening, and USD without FX.
- [x] Real Edge CDP QA: opened a saved operation, updated AAPL `ARS 28.560 → 30.000` and IOL FX `1.570 → 1.100`, dashboard became `USD 272,73` / `+USD 145,28`, dirty and `beforeunload` active; save produced a 2,557-byte 600k-PBKDF2 envelope that reopened with the same price/FX and totals.
- [x] `npm run check` green with 312 tests across 18 files; `npm run build:ui` produces one 241,611-byte `dist/index.html`.

## Done — global ARS/USD with optional platform overrides (B3a)

- [x] Schema v3 adds `globalFx: { date, arsPerUsd, source } | null`; v2 migrates without inventing a rate and keeps existing platform FX as overrides.
- [x] Shared resolver: platform override on/before the date wins; otherwise the global rate fills the platform; rates after the valuation date are ignored.
- [x] Dashboard and valuation snapshots use the effective map, so ARS holdings no longer require a per-platform rate when a global exists.
- [x] Valuation drawer exposes one global ARS/USD input and optional per-platform FX; a blank platform field removes its overrides and falls back to global. A global field error maps to `globalFx`.
- [x] Operation drawer treats FX as optional: blank uses the global rate on/before the trade date and does not create a platform override; an explicit value still writes one.
- [x] Tests cover v2→v3 migration, global fallback, platform precedence, override clearing, operation/global flow, and a save/reopen UI flow.
- [x] `npm run check` green with 319 tests across 18 files; `npm run build:ui` produces one 243,851-byte `dist/index.html`.

## Done — sells and operation ledger (B3b)

- [x] The operation drawer enables Compra/Venta; sells create a lot in the existing position and reject a missing position or a chronological oversell on `quantity`.
- [x] `updateOperation` replaces one lot, removes orphan positions, preserves the current quote unless a mark price is entered, and invalidates snapshots from the earlier of the old and new dates.
- [x] `deleteOperation` removes the lot and its empty position and invalidates snapshots from the deleted lot's date.
- [x] `buildOperationLedger` and `buildOperationDraft` expose newest-first rows and editable form values; the rail opens a ledger drawer with Editar/Eliminar actions.
- [x] Delete asks for confirmation; edit reuses `#real-operation-form`, prefilled with the lot's side, platform, instrument, date, quantity, price, fees, FX, and notes.
- [x] `fieldValue` reads the checked radio for `side`, so a real Venta click is not silently recorded as Compra.
- [x] Tests cover sells, oversell guards, edit/delete atomicity, snapshot invalidation, quote preservation, ledger ordering, drafts, session methods, and the DOM sell/edit/delete flow.
- [x] `npm run check` green with 332 tests across 18 files; `npm run build:ui` produces one 251,145-byte `dist/index.html`.

## Done — inline operations, cash, and Data912 catalog (B3c)

- [x] The operations ledger moved from a drawer into a real-view subsection below Tenencias; `paint()` rebuilds its newest-first rows, and Editar/Eliminar stay inline.
- [x] The rail no longer exposes “Ver operaciones”; the `operations` drawer state and action were removed.
- [x] `ValuationInput.cashUsd`, the valuation draft, and an “Efectivo (USD)” field make cash editable. Cash-only portfolios can be valued; negative cash fails on the `cash` field.
- [x] `fetchData912Catalog` merges six live panels, dedupes tickers, and infers type/currency/quote basis. The ticker datalist loads on demand and keeps names editable because Data912 has no names.
- [x] Tests cover cash-only valuation, negative cash, the Data912 catalog merge, and inline edit/delete.
- [x] `npm run check` green with 334 tests across 18 files; `npm run build:ui` produces one 259,572-byte `dist/index.html`.

## Done — Data912 refresh and stale policy (B3d)

- [x] New CEDEAR, ARS stock, bond, and note instruments infer their Data912 panel; catalog selections store the exact panel/ticker, and `stock_us` still requires the catalog.
- [x] “Actualizar mercado” fetches quoted panels plus MEP/CCL in parallel, merges valid quotes, keeps previous prices for missing symbols, advances the valuation date, records a snapshot, and reports the missing count.
- [x] The market rail lists each refreshed instrument with its ticker and formatted price, so the fetched Data912 values are visible without opening the valuation drawer.
- [x] `settings.stalePriceDays` (default 7, 1–365) persists through the session and drives the dashboard price-stale marker; the settings input rebuilds the dashboard immediately.
- [x] Partial panel failures are non-fatal; invalid/stale refresh dates and total failures map to Spanish errors without mutating the document.
- [x] Tests cover quote grouping/partial failures, refresh application, missing quotes, stale thresholds, session persistence, and automatic panel inference.
- [x] `npm run check` green with 349 tests across 19 files; `npm run build:ui` produces the single-file build.

## Done — Operation-form Data912 price autocomplete

- [x] "Usar precio de Data912" next to the price input fills the transaction price from the live quote, for existing instruments or a new one synthesized from the form's ticker, type, currency, and hidden panel.
- [x] For ARS instruments with a blank FX it also fills the MEP reference; a typed FX is never overwritten. A status hint under the field shows the formatted quote and the MEP used.
- [x] Panel-less instruments and missing tickers report in the hint without touching the form; the button disables while loading and aborts if the drawer closes mid-fetch.
- [x] `fetchInstrumentQuotes`/`resolvePriceQuotes` accept a narrow `Data912QuoteTarget` (id, ticker, currency, type, panel) so unsaved form instruments can be quoted.
- [x] `npm run check` green with 350 tests across 19 files; `npm run build:ui` produces the single-file build.

## Done — Operation, FX, and days bug batch

- [x] A new operation starts with a blank mark price; a blank mark generates its quote at the trade date so a backdated buy is valued with the entered price, while an explicit mark keeps the valuation-date quote.
- [x] New operations start with a blank FX input; the placeholder shows the effective rate (platform override or global). The platform-change prefill keeps using the effective rate.
- [x] FX resolution is date-aware: the later of the platform override and the global rate wins, with ties keeping the platform override. The operation catalog exposes `latestFxSource`.
- [x] The valuation form prefills a platform FX only when the override wins, so a prefilled value cannot shadow a newer global rate.
- [x] Days held render as whole es-AR numbers in Tenencias; stored values keep full precision.
- [x] `npm run check` green with 364 tests across 20 files; `npm run build:ui` produces one 271,578-byte `dist/index.html`.

## Done — FCI prices, guided tour, slate dark theme

- [x] FCI prices from ArgentinaDatos with fund search (D19, schema v4).
- [x] driver.js guided tour, auto first run + Help button (D20).
- [x] Dark theme moved to neutral slate (D20).
- [x] Audited skills vendored in `.agents/skills/`; `AGENTS.md` for agent context.
- [x] `npm run check`: 395 tests across 22 files; `dist/index.html` 357,610 bytes.

## Done — instrument directory and name search (D21)

- [x] Bundled directory of 1,518 symbols with names; search "amazon" → AMZN, AMZND, AMZNC, US share.
- [x] MEP/cable series typed as USD (was ARS).
- [x] Combobox replaces the datalist and the "Cargar lista" step.

## In progress — optional passphrase and portfolio vocabulary (D24)

- [x] Plain envelope v2 + session/UI to create, open, protect and unprotect.
- [x] Parser context: holdings, inferred platform, "vendí todo", series by holdings, nicknames, spoken tickers.
- [x] `speechPhrases` keyword list for on-device `SpeechRecognition.phrases`.
- [ ] Test real dictation with the end client's phrases; tune boosts.

## In progress — voice/phrase operation entry v1 (D23)

- [x] Spanish phrase parser `src/application/assistant/parse.ts` + tests.
- [x] "Cargar con una frase" box and on-device dictation in the operation drawer.
- [ ] Test with the end client; collect real phrases (anonymized) for a corpus.
- [ ] v1.1: Gemini Nano (Chrome Prompt API) for phrases the parser cannot resolve.

## Done — GitHub Pages deployment (D22)

- [x] `.github/workflows/pages.yml`: check + build on PRs, deploy on `main`.
- [x] Actions pinned by SHA; Dependabot for actions and npm (monthly, one grouped PR each); `.nvmrc` = 24.
- [ ] One-time: Settings → Pages → Source: GitHub Actions (repository owner).

## In progress — performance section (D25)

- [x] Return computed from operations; purchases are no longer gains.
- [x] Changing an operation rebuilds history instead of dropping it.
- [x] "Rendimiento" tab: chart, last change, gains by instrument, composition.
- [ ] Fill past days from Data912 history where it exists.
- [ ] Holdings table overflows at 1440 px after a refresh; compact mobile holdings.

## In progress — layered architecture (D26)

- [x] Move the code into `domain`, `application`, `infrastructure` and `presentation`; behaviour unchanged.
- [x] `tests/architecture.test.ts` enforces the direction of imports.
- [x] Record dividends, bond coupons and amortizations, and move cash with operations (D27). AL30 and GD30 pay on 2027-01-09.
- [x] Record payouts from the phrase assistant ("cobré 25 de AL30"): it pre-fills the payout form (D30).
- [x] Saving an untouched operation edit is neutral: the lot is replaced in place, keeps its id, and its stored rate does not become a platform rate.
- [ ] Ports `PortfolioRepository`, `PriceProvider` and `FxProvider`, wired in `main.ts`; `session.ts` and `app.ts` stop using infrastructure directly. Autosave on top.
- [ ] Split `app.ts` by screen.

## Done — save in place and MEP refresh

- [x] "Guardar" writes back to the opened file where the File System Access API exists; Ctrl+S / Cmd+S saves (D28).
- [x] "Actualizar" also sets the global ARS/USD from the MEP (D29).
- [ ] Check the real pickers and the write permission prompt in Chrome and Edge, from Pages and from `file://`.

## Done — sorting, composition groups, CSV export, payout phrases (D30)

- [x] Holdings sort by instrument, value, weight, result and days; a select on narrow screens.
- [x] "Composición" groups by instrument, type, platform or currency.
- [x] "Exportar CSV" in Ajustes (operations and payouts, unencrypted).
- [x] Payout phrases open the payout form, never saved on their own.
- [ ] Open the exported CSV in Excel es-AR and check dates, decimals and accents.
- [ ] Check the four features in the browser, desktop and mobile, both themes.

## Done — usability review (D31)

- [x] es-AR thousands in every form; refreshing or closing no longer loses typed data; today's date follows the clock.
- [x] First steps for a blank portfolio, operations filter (six or more), pesos next to the total, result over the cost.
- [x] "Guardar" stands out with unsaved changes; "Actualizar precios" sits next to the total; passphrases can be shown.
- [x] Demo and start screen offer only what works there; dead settings removed.
- [x] Browser check at 1440×900 and 375×812, light and dark, including a live refresh with the form open.
- [ ] Undo after deleting an operation or a payout.

## Next

1. Auto-lock and passphrase UX.
2. Snapshot history and instrument detail views (U2/U4).
3. Prefill valuation FX from the latest MEP/CCL reference.
4. dolarapi.com as FX fallback; ONs from Data912 `arg_corp` (also add them to the directory).
5. Refresh `instrument-directory.json` periodically (`npm run build:directory`).
6. Excel migration: import the holdings as opening lots, reconcile totals.

## Notes

- 364 tests across 20 files. `npm run check` is the gate; sells, inline operation edits/deletes, cash valuation, the Data912 ticker catalog and refresh, the stale-price threshold, the operation-form price autocomplete, schema v3, global FX precedence, and the operation-form mark/FX prefill have coverage.
- The B2c valuation drawer exceeded the original ~400-line review budget; treat it as a review slice, not a single PR. Quotes are one-per-instrument and snapshots one-per-date; there is no snapshot-history UI yet.
- Real-browser save QA captured and decrypted the Edge-generated envelope (valid v2 payload, 600k PBKDF2); the CDP harness did not persist a download even for a direct anchor, so the final file-picker/download persistence still needs a manual browser check. This is a harness gap, not a failing test.
- The engine is roughly 1,100 source lines plus 1,300 test lines; the storage layer is another ~1,000 source lines; the adapter is ~400 source lines. Review in slices, not as one PR.
- The UI lives in `src/presentation/` and imports storage/encryption, the in-memory session, the engine-backed dashboard model, the pure operation and valuation builders, the download helper, and the Data912 catalog adapter. The catalog is the only network call and runs on demand.
- The first Phase B `sdd-apply` launch failed with `EPROTO: The TLS handshake failed`; the retry completed and audited the already-written files.
- KDF decision: PBKDF2-SHA256 600,000 iterations (100k-2M bounds); Argon2id is deferred because WebCrypto has no Argon2id and a WASM dependency enlarges the single-HTML surface.
- PowerShell 5.1 `Get-Content -Raw` reads UTF-8 as ANSI by default. When copying `dist/index.html` for visual QA, use `[System.IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)`; otherwise the copy shows mojibake that is not in the build.

## UI polish watch items

- The market “Actualizar” button stays enabled while `state.busy`. It only shows the next-stage toast and cannot mutate the session, so this is a consistency gap rather than a data-safety defect.
- The real operation drawer has no busy-aware disabled state. Its masthead trigger is disabled while `state.busy`, so it is unreachable in that window; add busy-aware controls as defense-in-depth if the drawer becomes reachable. The demo save button stays disabled.
- “Procesando…” is inserted only while busy. Consider a persistent live region if screen-reader announcement of long opens/saves becomes a requirement.

## Storage hardening watch items

Phase A schema audit found no blockers; tighten these before or during the UI slice:

- [ ] Reject negative `quantity`, `priceNative`, `valueUsd`, `costUsd`, `weightPct`, and `daysHeld` in snapshots; keep genuinely signed fields signed.
- [ ] Reject duplicate `(platformId, date)` FX rates or define last-write-wins explicitly.
- [ ] Validate `snapshot.fxByPlatform` keys against `platforms`.
- [ ] Enforce non-empty `ticker`, `name`, and `unitLabel`.
- [ ] Require `data912Panel`/`data912Ticker` when `dataSource === 'data912'`.
- [ ] Enforce `createdAt <= updatedAt`.
- [ ] Cap decimal string length.
- [ ] Revisit the `WidenOptionalDeep` cast if Zod/TS optional semantics change.

## Blocked

- [!] `skillspector` CLI not found on PATH. The `skill-inspector` skill is installed, but the scanner binary is missing. Manual review is the fallback. Confirm whether the user installed the skill only or the CLI somewhere else.

## Open decisions

- Days held: proportional lot consumption (current spec) vs FIFO. Current spec uses proportional, consistent with CPP.
- CEDEAR ratio source: manual metadata initially; no Data912 field.
- FCI: automatic via ArgentinaDatos (D19); manual still possible.
- Corporate actions: manual adjustment in the MVP; automatic detection later.

## MVP scope

In: instruments, lots (buys/sells), CPP, FX per platform, USD valuation, weights, P&L, days held, daily snapshots, TWR, encrypted file, Data912 live + historical, manual override.

Out: FIFO, IOL import, Rava proxy, corporate actions automation, multi-user sync, cloud storage, mobile app, FCI API.
