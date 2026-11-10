# Backlog, Risks, and Future Work

Status legend: `[ ]` pending, `[~]` in progress, `[x]` done, `[!]` blocked.

## [Datos] Market data

- [x] **D1. Data912 live adapter** — CEDEARs, ARS/USD stocks, bonds, notes, ADRs. Normalize to `PriceQuote`.
- [~] **D2. FX service** — Data912 MEP/CCL median references, effective date-aware global/platform resolution, and explicit valuation-form prefill done; DolarApi fallback remains pending.
- [x] **D3. Historical closes** — `/historical/{stocks|cedears|bonds}/{ticker}` for snapshots and TWR backfill.
- [~] **D4. Instrument catalog** — live Data912 ticker catalog with inferred type/currency/quote basis and editable names; bundled name seeds and FCI still manual.
- [x] **D5. Price cache and staleness policy** — records the Data912 response timestamp and shows old stored prices when older than the configured threshold (`settings.stalePriceDays`, default 7); missing symbols keep their previous price. Data912 does not provide per-symbol last-trade timestamps, so an illiquid symbol's upstream close can still be stale despite a recent response.
- [x] **D6. Operation-form price autocomplete** — "Usar precio de Data912" fills the transaction price from the live quote (existing instrument or a new one synthesized from the form); blank ARS FX also gets the MEP reference, typed FX is never overwritten.

## [Modelo] Domain model

- [x] **M1. Instrument identity** — `type`, `currency`, `unitKind`, `quoteBasis`, `unitLabel`; no implicit assumptions.
- [~] **M2. CEDEAR ratio** — stored and validated; UI explanation still pending. Do not use it for valuation (the CEDEAR price is already per unit).
- [x] **M3. Platforms/brokers** — metadata only; used for FX, statements, and grouping. Not a data source.
- [x] **M4. Lots** — buys and sells with date, quantity, native price, currency, FX at trade date, fees, notes.
- [x] **M5. External cash flows** — contributions/withdrawals, separate from buys/sells, required for TWR.

## [Cálculo] Calculation engine

- [x] **C1. CPP cost basis** — chronological, per position; sells reduce at the current average.
- [x] **C2. Realized/unrealized P&L** — in USD and native currency; fees included.
- [x] **C3. Weighted average days held** — weighted by buy quantity; sells consume lots proportionally.
- [x] **C4. Portfolio weights** — `marketValueUsd / totalPortfolioUsd`; dynamic, not hardcoded.
- [x] **C5. TWR** — chain sub-period returns around external cash flows; daily snapshots.
- [x] **C6. Decimal.js** — no floats; decimal strings in storage; round only for display.

## [Archivo] Persistence and security

- [x] **A1. `.cartera` schema** — versioned, validated, with a migration path.
- [x] **A2. Encryption** — AES-256-GCM, PBKDF2-SHA256 600k, authenticated header, passphrase never stored. Argon2id deferred.
- [ ] **A3. File System Access API** — open/save in place; fallback download/upload; explicit overwrite confirmation.
- [ ] **A4. Backup/export/import** — JSON export for debugging and disaster recovery; encrypted by default.

### Storage hardening watch items

Phase A schema audit found no blockers. Tighten these before or during the UI slice:

- [ ] Reject negative `quantity`, `priceNative`, `valueUsd`, `costUsd`, `weightPct`, and `daysHeld` in snapshots; keep genuinely signed fields signed.
- [ ] Reject duplicate `(platformId, date)` FX rates or define last-write-wins explicitly.
- [ ] Validate `snapshot.fxByPlatform` keys against `platforms`.
- [ ] Enforce non-empty `ticker`, `name`, and `unitLabel`.
- [ ] Require `data912Panel`/`data912Ticker` when `dataSource === 'data912'`.
- [ ] Enforce `createdAt <= updatedAt`.
- [ ] Cap decimal string length.
- [ ] Revisit the `WidenOptionalDeep` cast if Zod/TS optional semantics change.
- [ ] Map unexpected WebCrypto encryption failures to a typed `CarteraError` instead of leaking a `DOMException`.

## [UI] User interface

- [x] **U1. Portfolio table** — engine-backed rows, totals, weights, P&L, days held, and stale price/FX markers.
- [ ] **U2. Instrument detail** — lot history, buys/sells, realized P&L, price chart.
- [x] **U3. Purchase/sale forms** — buy/sell operation drawer, engine validation, inline platform/instrument creation, and the edit/delete ledger.
- [ ] **U4. Snapshots/history** — daily portfolio value, TWR chart, contributions vs gains.
- [~] **U5. Settings** — theme (persisted), encryption facts, display-currency placeholder, and the persisted stale-day threshold are done; platform/FX configuration is pending.

## [Testing] Quality

- [x] **T1. Engine unit tests** — CPP, sells, fees, FX, unit conversions, weights, days held, TWR.
- [x] **T2. Fixtures** — CEDEAR (unit), bond (VN per 100), note (% of par), FCI (cuotapartes), USD stock, ARS stock.
- [ ] **T3. Property tests** — money invariants: no negative quantities, cost conservation, weights sum to 100%.

## [Seguridad] Security

- [x] **S1. Skill audit policy** — audit before install; record verdicts in `05-security.md`. `skillspector` CLI is still missing; manual review is the fallback.
- [~] **S2. Runtime hardening** — encrypted file and no-secret logging done; auto-lock and CSP for the single HTML pending.

## [Futuro] Future work

- [ ] **F1. FIFO** — alternative cost basis behind a strategy interface.
- [ ] **F2. IOL import** — optional server-side token exchange to import the real portfolio.
- [ ] **F3. Rava proxy** — Cloudflare Worker with the API key as a secret; only if Data912 is insufficient.
- [ ] **F4. Corporate actions** — splits, ratios, amortizations, bond coupons.
- [ ] **F5. Native-currency view** — secondary display in ARS.

## Known risks

| Risk | Impact | Mitigation |
|---|---|---|
| Data912 outage or API change | No live prices | Manual override; cached last price with a visible stale flag |
| Stale/illiquid prices | Wrong valuation | Per-instrument timestamp; staleness threshold |
| Corporate actions in historical series | Wrong returns | Detect jumps; manual adjustment; document the policy |
| FX divergence between brokers | Inconsistent USD values | Per-platform FX; record it in every snapshot |
| Lost passphrase | Permanent data loss | Explicit warning; encourage encrypted backups |
| Browser without File System Access API | Manual save/upload | Fallback flow and warning |
| Corrupted `.cartera` file | Data loss | Authenticated encryption, versioned schema, backups |
| No FCI coverage | Missing holdings | Manual instrument + manual price |
| CEDEAR ratio confusion | Wrong cost/value | Explain the ratio; never use it for valuation |
| Manual entry errors | Wrong P&L | Validation, previews, undo, tests |
| Cash and external flows are entered separately from trades | Cash balance or TWR may be wrong | Enter the current consolidated cash balance and record net external contributions/withdrawals with each valuation; trades do not auto-reconcile broker cash |
| Timezone/date boundaries | Wrong daily snapshot | Store dates as ISO `YYYY-MM-DD`; define the valuation time |
| Backdated lot edits | Inconsistent history | Invalidate and recompute snapshots from the earliest affected date |

## MVP boundary

In: instruments, lots (buys/sells), CPP, FX per platform, USD valuation, weights, P&L, days held, daily snapshots, TWR, encrypted file, Data912 live + historical, manual override.

Out: FIFO, IOL import, Rava proxy, corporate actions automation, multi-user sync, cloud storage, mobile app, FCI API.
