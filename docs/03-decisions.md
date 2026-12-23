# Decisions (ADR-style)

Each decision records the context, the choice, and the consequences we accept.

## D1 — Single downloadable HTML, no backend (hosting amended by D22)

**Context:** The app must be shared with another person and opened on different machines without installing Node, Python, Docker, or deploying a server.

**Decision:** Ship one self-contained HTML file. Data lives in a local `.cartera` file selected by the user. No account, no cloud, no backend in the MVP.

**Consequences:**
- Data sources must support CORS from `file://` or `null` origins.
- No background jobs, scheduled syncs, or server-side secrets.
- File access uses the File System Access API where available; fallback is download/upload.
- The app can work fully offline with manual prices.

## D2 — Data912 as the quote source

**Context:** Rava v5 has better metadata and historical depth but blocks browser calls. IOL requires a server-side token exchange. Yahoo is rate-limited and also blocks browser calls. Data912 is free, keyless, and CORS-friendly.

**Decision:** Use Data912 for live quotes, historical closes, and MEP/CCL references. Keep a manual override for every instrument.

**Consequences:**
- No FCI coverage; FCI must be manual.
- No instrument metadata; we maintain our own catalog.
- No SLA; the app must degrade gracefully and show stale data clearly.
- Historical series may be adjusted; corporate actions need a policy.

## D3 — USD as the base currency

**Context:** The portfolio mixes ARS and USD instruments. The user thinks in USD for global performance.

**Decision:** Store and display the consolidated portfolio in USD. Native prices remain in their quote currency. Convert with the FX rate of the valuation date.

**Consequences:**
- Every ARS instrument needs an FX rate per valuation date.
- USD performance includes FX effects; that is intentional.
- A native-currency view can be added later as a secondary display.

## D4 — Manual daily FX per platform, with optional prefill

**Context:** Brokers use different FX rates on the same day (BULL 1,564.31 vs IOL 1,570.65 on 2026-10-28). A single official rate would misstate each platform's USD value.

**Decision:** Store one `arsPerUsd` rate per platform per date, with an optional global fallback. Data912 MEP/CCL references can be explicitly applied to the global rate only for today's valuation. Historical valuation backfill is out of scope until quote history and snapshot recomputation are supported.

**Consequences:**
- The user can value the same instrument differently per platform, matching the broker statement.
- Snapshots must record the FX used per platform.
- Missing FX blocks valuation for that platform/date; the app must flag it.
- Applying an online rate is an explicit user action; refreshing market references alone never changes valuation FX.

## D5 — Purchases and sales in the MVP; CPP default

**Context:** The Excel has no lot history. The user wants to track buys and sells, average purchase price, and realized results.

**Decision:** Model lots for buys and sells. Use CPP (weighted average cost) as the default cost basis. FIFO is a future option.

**Consequences:**
- Selling reduces the position at the current average cost and realizes P&L.
- CPP requires chronological processing; backdated edits invalidate later calculations and snapshots.
- FIFO can be added behind a strategy interface without changing the data model.

## D6 — Manual instrument creation and explicit units

**Context:** Data912 cannot describe FCI, and nominal/quotation conventions differ: CEDEARs are units, bonds are VN per 100, notes may be % of par, FCI are cuotapartes.

**Decision:** Every instrument has `type`, `currency`, `unitKind`, `quoteBasis`, and a human-readable `unitLabel`. Unsupported instruments can be created manually with a manual price source.

**Consequences:**
- The UI must show the unit next to the nominal ("10,000 VN", "25 cuotapartes").
- Valuation converts the quote to a total native value before FX conversion.
- The user can add instruments Data912 does not cover.

## D7 — Decimal.js for money, strings in storage

**Context:** JavaScript floats produce cent drift and break reconciliation.

**Decision:** Use Decimal.js (or an equivalent decimal library) for all money, quantity, FX, and percentage math. Store decimals as strings in the `.cartera` file.

**Consequences:**
- No `number` arithmetic for money.
- Rounding happens only at display boundaries.
- Tests must assert exact decimal results.

## D8 — Encrypted portable data file (made optional by D24)

**Context:** The file may be shared by email/cloud and contains the full portfolio.

**Decision:** Encrypt the `.cartera` file with AES-256-GCM (128-bit tag). Derive the key with PBKDF2-SHA256, 600,000 iterations (min 100,000, max 2,000,000), a per-file random 16-byte salt, and a 12-byte IV. The authenticated header binds format, version, KDF, cipher, salt, and IV. Never store the passphrase. Auto-lock after inactivity.

**Consequences:**
- Losing the passphrase means losing the data; this must be explicit in the UI.
- The file format needs a versioned, authenticated header.
- There is no server-side recovery.
- Argon2id is deferred: WebCrypto has no Argon2id, and a WASM dependency enlarges the single-HTML surface.

## D9 — File System Access API with fallback

**Context:** Chrome/Edge support direct file read/write; Firefox/Safari do not.

**Decision:** Use the File System Access API when available. Fallback to download/upload of the `.cartera` file. Detect and explain the limitation.

**Consequences:**
- Chrome/Edge get a native "Save" experience.
- Firefox/Safari users must re-download after each save; the UI must warn them.
- No silent data loss; always confirm before overwriting.

## D10 — Local docs plus Engram

**Context:** Engram survives sessions but is not readable as a project folder; the user wants to inspect the docs locally.

**Decision:** Keep the canonical design docs in `docs/*.md` and mirror the durable decisions/backlog in Engram under `planning/cartera-backlog`.

**Consequences:**
- Two places to keep in sync; docs are the readable source, Engram is the recall source.
- New decisions must update both.

## D11 — Audit every skill before installing

**Context:** Skills are executable instructions and can carry prompt injection, hidden scripts, or over-permissioned tooling.

**Decision:** Treat every skill as untrusted. Run SkillSpector when the CLI is available; otherwise perform a manual source review. Record verdicts in `05-security.md`.

**Consequences:**
- Installation is slower.
- The `skillspector` CLI is currently missing; manual review is the fallback.
- No skill gets installed silently.

## D12 — Rava deferred, not adopted

**Context:** Rava would solve metadata and historical depth but cannot be called from a browser.

**Decision:** Do not use Rava in the MVP. Keep a future path via a minimal stateless proxy (Cloudflare Worker) that holds the API key as a secret.

**Consequences:**
- The MVP depends on Data912 plus manual data.
- A proxy adds an operational dependency and a secret to manage.
- Revisit only if Data912 proves insufficient.

## D13 — Vanilla TypeScript UI with a Vite single-file build

**Context:** The app must ship as one self-contained HTML file with no install, no backend, and no framework runtime. The UI needs a distinct ledger visual identity, predictable DOM behavior, and tests that do not require a browser.

**Decision:** Build the UI in vanilla TypeScript. Use Vite 8 + `vite-plugin-singlefile` 2.x to inline CSS and JS into `dist/index.html`. Keep `renderApp(state)` pure, mount it once, and route interactions through delegated click, input, and change listeners. Use `decimal.js` for demo money and the operation preview, `happy-dom` for DOM tests, CSS custom properties for the visual system, and inline SVG for icons.

**Consequences:**
- No React, Svelte, Tailwind, chart library, or icon package enters the bundle.
- `npm run build:ui` must emit exactly `dist/index.html`; `scripts/check-single-file.mjs` fails on external `<script src>` or `<link href>`.
- The UI imports engine types for vocabulary, storage/encryption, and the Data912 catalog adapter; calculation and storage logic stay out of the shell.
- DOM tests are fast but are not end-to-end browser tests; focus traps, file pickers, and responsive rendering still need manual verification.
- The shell is intentionally prototype-only for file access, market refresh, and persistence until the integration slice.
- Adding a second UI surface is cheap now; adding framework-level state or component abstractions later would require a deliberate migration.

## D14 — Document schema v2 adds cash, prices, and a valuation date

**Context:** The v1 document stored lots, FX rates, and snapshots, but not the cash balance or the current price used for valuation. The UI integration needs both to render a valuation without recomputing prices on every load.

**Decision:** Move the document schema to v2 with `valuationAsOf` (ISO date), `cashUsd` (non-negative decimal string), and `prices` (one `PriceQuote` per instrument). Keep the envelope at version 1 and keep the AAD string unchanged. Migrate v1 documents by preserving every entity and setting, setting `cashUsd: '0'` and `prices: []`, and deriving `valuationAsOf` from the latest snapshot date or the migration timestamp. `PriceQuote.price` allows zero; lot prices stay strictly positive. Version 3 and above are unsupported.

**Consequences:**
- A v1 file opens without losing data, but its valuation is incomplete until the user enters cash and prices.
- The migration never invents cash or prices; zero cash and an empty price list are explicit defaults, not guesses.
- Price validation rejects unknown instruments, currency mismatches, prices dated after `valuationAsOf`, and duplicate instrument quotes.
- The encrypted envelope and its compatibility surface remain untouched; only the plaintext document version changes.
- The UI must migrate v1 documents before calling `encryptCartera`, which accepts v2 only.

## D15 - Schema v3 adds a global ARS/USD rate with optional platform overrides

**Context:** Requiring an FX rate per platform duplicated the same ARS/USD value and blocked ARS holdings when a platform had no rate.

**Decision:** Add globalFx: { date, arsPerUsd, source } | null to schema v3. Platform xRates remain optional overrides. Resolution picks the later of the latest platform rate dated on or before the target date and the global rate dated on or before the target date; a tie keeps the platform override. If only one exists on or before the target date, it wins. Migration from v2 preserves platform rates and sets globalFx: null; it never invents a rate. A blank platform FX in the valuation form clears that platform's overrides and uses the global rate.

**Consequences:**
- One global rate covers all platforms unless an override is explicitly kept.
- Existing v2 files stay valid and migrate without data loss; the envelope remains v1.
- Historical snapshots keep their recorded FX; changing the global rate does not rewrite past snapshots.
- A blank operation FX resolves the latest platform override and global rate on or before the trade date; the later rate wins, and an explicit form value takes precedence.
- A newer global rate now beats an older platform override; a newer override still beats the global rate.
- New operations start with blank FX and mark fields. Blank FX resolves the effective rate as of the trade date. Explicit FX is recorded at the trade date and cannot overwrite a newer valuation rate. A blank mark preserves an existing quote; only a position without a quote falls back to the transaction price.
- The valuation form prefills a platform FX only when that override wins, so a prefilled value cannot shadow a newer global rate.
- Days held display as whole es-AR numbers; stored values keep full precision.

## D16 - Operations ledger edits and deletes lots in place

**Context:** A recorded lot needs correction, and sells need a place to be entered and reviewed without exposing the raw document.

**Decision:** Keep `applyOperation` as the single write path for new buys and sells. Add `updateOperation` by removing the target lot, pruning orphan positions, and reapplying the edited input; add `deleteOperation` by removing the lot, pruning orphan positions, and validating the remaining chronology. Both reject any resulting oversell and invalidate snapshots from the affected date. The current quote is preserved during an edit unless the user enters a mark price. The UI exposes a newest-first ledger section below Tenencias with Editar and Eliminar.

**Consequences:**
- Edits and deletes cannot bypass the same validation used by new operations.
- Snapshot invalidation is conservative: it starts at the earlier of the old and new dates.
- Deleting a buy that later supports a sell is rejected instead of silently corrupting CPP.
- The lot id may change on edit; nothing persists the old id outside the current UI state.

## D17 - Data912 ticker catalog without instrument names

**Context:** Data912 live panels expose symbols and quotes but no human-readable instrument names. A catalog is still useful to avoid typos and to infer instrument metadata.

**Decision:** Fetch `arg_cedears`, `arg_stocks`, `arg_bonds`, `arg_notes`, `usa_adrs`, and `usa_stocks` on demand, dedupe by ticker, and infer type, currency, and quote basis from the panel. Populate the ticker datalist and prefill metadata on selection; keep the name editable and default it to the ticker only when blank.

**Consequences:**
- The catalog reflects Data912 availability and cannot autocomplete real names.
- Six parallel requests run only after the user asks for the catalog; entries are cached for the session.
- Instruments absent from Data912 still use manual creation.

## D18 - Market refresh and stale-price policy

**Context:** The dashboard could be valued only by typing prices. Data912 already exposes live quotes and MEP/CCL references, and the backlog required an explicit staleness policy instead of silently using old prices.

**Decision:** New exchange-traded instruments (CEDEAR, ARS stock, bond, note) default to `dataSource: 'data912'` with a panel inferred from the type; a catalog selection stores the exact panel and ticker, and `stock_us` still needs the catalog. “Actualizar mercado” fetches the required panels plus MEP/CCL in parallel, keeps quoted symbols open, replaces their current price, advances `valuationAsOf`, and records a snapshot. Instruments without a returned quote keep their previous price and are reported as missing. The refresh date must be a valid ISO date not earlier than `valuationAsOf`. `settings.stalePriceDays` (default 7, range 1–365) controls the price-stale marker; FX staleness remains based on the valuation date.

**Consequences:**
- A partial Data912 failure never discards existing prices; only a total failure surfaces an error.
- FCI and other panel-less instruments never trigger network work; `stock_us` without a catalog panel stays manual.
- A successful quote links a legacy manual exchange-traded instrument to its inferred panel, so existing portfolios become refreshable on the first run.
- Missing quotes are visible in the rail and toast, but the dashboard keeps its last known value.
- A Data912 response timestamp is shown as consultation time, not as the symbol's last-trade time; the feed refreshes every 20 seconds but may contain an older close for an illiquid symbol.
- The refresh validates the resulting document and writes a snapshot, so TWR history advances only through an explicit user action.
- MEP/CCL are display references during market refresh; they do not change valuation FX unless the user explicitly applies one in the valuation form.

## D19 - FCI prices from ArgentinaDatos (schema v4)

**Context:** Data912 has no mutual funds, so every FCI was priced by hand. ArgentinaDatos publishes the daily value of about 4,000 fund classes with `Access-Control-Allow-Origin: *` and no key.

**Decision:** Add `src/market/argentinadatos.ts`. The operation form has a "Fondo común (FCI)" mode that searches funds by name (list loaded on first focus), fills name, ticker, currency, and the cuotaparte price, and links the instrument with `dataSource: 'argentinadatos'` and `fciFund`. "Actualizar" refreshes Data912 instruments and linked FCI in parallel; either source may fail without discarding the other's quotes. Schema moves to v4; v3 migrates by changing only the version.

**Consequences:**
- `vcp` is the value of 1,000 cuotapartes. The adapter divides by 1,000 and stores the price of one cuotaparte. Evidence: `patrimonio / ccp == vcp / 1000` across the feed (Mercado Fondo A: 26.80 vs 26,804.019).
- The API does not state a fund's currency. It is guessed from the name ("Dólares", "USD") and stays editable in the form.
- A fund quote keeps its publication date, so the stale-price policy flags funds that stopped publishing. The picker hides classes with no value in the last 30 days; refresh still looks up any linked fund.
- Funds must be picked from the list; a typed name that does not match is rejected instead of creating an unlinked FCI. Manual FCI remains possible through the "Acción, CEDEAR o bono" mode with type FCI.

## D20 - Guided tour with driver.js; slate dark theme

**Context:** New users had no explanation of the flow (create file → operations → refresh → valuation → save). The owner asked for a step-by-step first-run guide that a Help button can reopen, and disliked the green-tinted dark theme.

**Decision:** Use `driver.js` 1.14.0 (MIT, zero dependencies, no install scripts) pinned exactly. Shepherd.js and Intro.js were rejected: both are AGPL-3.0. The tour (`src/ui/tour.ts`) has 9 static steps anchored on `data-tour` attributes, auto-starts once on first visit (flag in `localStorage`), and reopens from a "?" masthead button. From the start screen it borrows the demo so every step has real content, then returns. Steps whose target is not on screen are dropped before starting, so "n de m" stays accurate. The dark theme moves from green-tinted surfaces to neutral slate (`#11141b` base); green remains only as the gain color. All text tokens pass WCAG AA (lowest 5.2:1).

**Consequences:**
- The single-file bundle grows by about 61 KB (296 KB → 357 KB).
- driver.js writes step text with `innerHTML`: copy stays static; a test rejects `<>&` in it.
- `mountApp` gained `autoTour` (default off) so tests stay deterministic; `main.ts` turns it on.
- Markup refactors must keep the `data-tour` anchors; a test checks every step target renders.

## D21 - Bundled instrument directory with name search

**Context:** The ticker list came from Data912 only after the user pressed "Cargar lista", had no names (D17), and listed the MEP (`…D`) and cable (`…C`) series of CEDEARs and bonds as pesos. Users think in companies ("amazon"), not tickers.

**Decision:** `npm run build:directory` (`scripts/build-instrument-directory.mjs`) writes `src/market/instrument-directory.json`, which the build inlines. Sources: Data912 live panels (which symbols trade), the Nasdaq Trader symbol directory (US legal names), and `scripts/directory-curated.mjs` (Argentine stocks, sovereign bonds, Brazilian/European CEDEARs, aliases such as "google" → GOOGL). Each row stores the base symbol, its real MEP/cable series symbols, and whether the US share or ADR also trades. `src/market/directory.ts` expands rows into entries with type, currency (series in USD), and quote basis, and ranks matches: exact ticker, ticker prefix, name words, then name/alias substring (4+ characters); a family stays together (pesos, MEP, cable, US). The ticker field becomes an ARIA combobox (`role="combobox"` + `listbox`, arrows/Enter/Escape, click). A picked result keeps its panel, so AMZN can be the CEDEAR or the US share. Unknown tickers can still be typed.

**Consequences:**
- No network call to search; the bundle grows ~32 KB (1,518 symbols from 804 bases).
- The directory is a snapshot: regenerate it when new CEDEARs or bonds list, and review the diff. A symbol missing from it still works by hand.
- Grouping rules: a symbol with its own `D`/`C` series is a base ("BAC" is Boeing cable, "BA.C" is Bank of America); irregular bases are mapped in `VARIANT_BASES`.
- 12 base symbols have no reliable name and show "Sin nombre en el directorio"; ONs (`arg_corp`) and the rest of Data912's US panel are not included yet.
- Supersedes the on-demand catalog in D17 for the form; `fetchData912Catalog` remains in the adapter but the UI no longer calls it.

## D22 - Static hosting on GitHub Pages via GitHub Actions

**Context:** Opening the app required building it or passing `dist/index.html` around. The owner wants a stable URL. D1 ruled out a backend, not static hosting.

**Decision:** `.github/workflows/pages.yml` runs on every push and pull request to `main`: `npm ci --ignore-scripts`, `npm run check`, `npm run build:ui`. Only pushes to `main` (or a manual run) upload `dist/` and deploy it with `actions/deploy-pages`. Actions are pinned by commit SHA; Dependabot proposes monthly updates, grouped into one PR for actions and one for npm. Node comes from `.nvmrc` (24).

**Consequences:**
- The site is the same single file as the download: no server code, no analytics, no secrets. Portfolio data stays in the browser and in the user's `.cartera` file; the only network calls remain Data912 and ArgentinaDatos, made from the browser on user action.
- The page origin becomes `https://<owner>.github.io`; both market APIs accept it (Data912 echoes the origin, ArgentinaDatos sends `*`). `localStorage` (theme, tour flag) is per origin, so the hosted page and a local copy keep separate preferences.
- A failing test or build blocks the deployment; pull requests get the same gate without publishing.
- One-time repository setting: Settings → Pages → Source: **GitHub Actions**.
- The repository is public, so the hosted page is public too. Never commit `.cartera` files or `Libro.xlsx` (already gitignored).
- D1's "single downloadable HTML" still holds: `dist/index.html` keeps working offline from disk.

## D23 - Natural-language operation entry, v1 without a model

**Context:** The owner wants to dictate operations instead of filling the form field by field (`docs/12-voice-assistant.md`). Options were an in-browser model, a local server, or a remote server with a hosted LLM, and possibly a move to Go.

**Decision:** v1 uses a deterministic Spanish parser plus the bundled directory, and the browser's speech recognition in on-device mode for dictation. The result only pre-fills the operation form; the user confirms. Chrome's built-in model (Gemini Nano) is the next optional layer; a server (possibly in Go, as a thin API only) is deferred until v1 is tested with the real client. No move to Go now: the engine must stay in the browser to keep portfolio data local.

**Consequences:**
- No new dependency, no download, works offline and on GitHub Pages; dictation only where the browser supports on-device recognition.
- Accuracy is limited to the phrasings the parser covers; a phrase corpus from real use should guide v1.1.
- Nothing leaves the device: no audio (on-device only) and no portfolio data.

## D24 - Optional passphrase; portfolio-aware phrase vocabulary

**Context:** The owner wants users to create a portfolio without having to choose a passphrase, and the phrase/dictation entry (D23) to use what the user already has in their portfolio.

**Decision:**
- Encryption becomes optional and stays the recommended default. An unprotected file uses envelope `version: 2` with `"encryption": "none"` and the validated document in clear (`docs/09-cartera-format.md`). Encrypted files are unchanged. The user can add or remove the passphrase later in Settings; both changes apply on the next save.
- The phrase parser receives the user's holdings and platforms as context: inferred platform (the only platform, the platform holding the instrument for a sell, or the last used for a buy), "vendí todo", the series the user holds most, nicknames from instrument names, and spoken tickers ("al 30" → AL30) resolved only against known tickers.
- Dictation passes a keyword list (`speechPhrases`) to on-device recognition through the experimental `SpeechRecognition.phrases` contextual-biasing API when available, with low boosts (≤ 3.5) and a silent fallback when unsupported.

**Consequences:**
- An unprotected `.cartera` is readable by anyone who gets the file; the UI warns at creation and shows a "Sin passphrase" badge while it is open.
- Older app versions cannot open unprotected files; they report an unsupported version.
- File substitution: someone able to replace an encrypted file with a plain one is not stopped by cryptography; the app warns on opening any unprotected file.
- The vocabulary list is built in memory from the open document and never stored or sent anywhere.
- `SpeechRecognition.phrases` is experimental and its shape may change; the app feature-detects it.

## D25 - Return measured on holdings; history rebuilt, not dropped

**Context:** The owner asked for a performance section with daily results. Two defects made it impossible to trust: a purchase counted as a gain unless the user typed a matching external contribution (the engine treats trades as internal to a portfolio whose cash falls when buying, but the app never deducts cash), and any backdated, edited or deleted operation dropped every later snapshot.

**Decision:**
- The return covers invested holdings only. Cash is excluded. Flows come from the operations: a buy adds capital at the start of the interval (fees included) and a sell takes it out at the end (net of fees): `r = (V_end + sells) / (V_start + buys) - 1`, chained as before.
- `externalFlows` stays in the file as a record but no longer changes the return.
- Changing an operation rebuilds the snapshots from its date with the prices and FX each day already recorded. When a day has no price for an instrument, the latest trade price on or before that day is used and marked stale. A platform without a rate that day keeps its own older rate or, when it follows the global FX, uses the one recorded that day for another platform.
- Correcting an operation also corrects what it had valued: a manual price or FX that matches the old operation is replaced by the new figure, in history and in the current quote or rate. The correction stops at the first later price or rate that did not come from that operation, so history always joins the next refresh without a jump. Market prices are never touched.
- The dashboard computes the return from operations and snapshots when it reads the file, so existing files show corrected figures without a migration.
- "Rendimiento" is a tab next to "Tenencias": value against invested capital, last change, gains by instrument, realized and unrealized results, and composition. Charts are inline SVG; no charting dependency.

**Consequences:**
- The return is not comparable with a bank account view: idle cash neither helps nor hurts it.
- The first recorded day is the starting point; gains from before it appear in "Resultado", not in the return.
- There is one point per day with a refresh or valuation. Filling past days from Data912 history is a separate step; Data912 returned no history for US stocks or for the `D` CEDEAR series tested (2026-12-22).
- Supersedes the external-flow convention of `docs/06-engine-spec.md` and the snapshot-invalidation notes in D5 and the operation-editing decision.
- Deleting an operation, or moving its date forward, removes the prices recorded for days when nothing of that instrument was held any more. Entering it again values those days at the trade price.

## D26 - Layered architecture: domain, application, infrastructure, presentation

**Context:** The app is expected to grow, and saving may one day move from a file to a cloud database. The engine was already isolated, but the rules for operations, valuation and performance lived in the UI folder, mixed with screens and depending on the storage and market adapters.

**Decision:**
- Hexagonal layers with a light domain-driven vocabulary. Dependencies point inwards:
  - `src/domain/`: calculations, the portfolio document model and its validation. Imports nothing from other layers.
  - `src/application/`: use cases (change the portfolio), queries (read it), the instrument directory and the phrase assistant. Imports `domain` only.
  - `src/infrastructure/`: market data clients and the `.cartera` file (envelope, encryption, legacy migrations, download). Implements what the inner layers need.
  - `src/presentation/`: state, rendering and events. `src/main.ts` starts the app.
- `tests/architecture.test.ts` enforces the direction of imports, so a wrong import fails `npm run check`.
- This step only moves code. Behaviour, file format and the single-file build are unchanged.

**Consequences:**
- `zod` stays in the domain because document validation is an invariant shared by every use case. The legacy v1-v3 schemas in the file adapter compose the domain's zod shapes, so replacing it means changing both places.
- Domain types still carry market identifiers (`data912Panel`, `data912Ticker`, `fciFund`) because they are stored in the file; removing them would need a schema version.
- `CarteraError` keeps one code list, file and encryption codes included, although it lives next to the document model. Splitting it belongs with the repository port.
- Presentation may still import infrastructure directly: `session.ts` encrypts and serializes the file, and `app.ts` creates the market clients. The next phase adds the ports (`PortfolioRepository`, `PriceProvider`, `FxProvider`) and wires them in `main.ts`.
- A cloud database will also need record-level changes, stable operation ids and a decision about encryption; swapping the adapter alone is not enough.

## D27 - Payouts and automatic cash (schema v5)

**Context:** The app only knew buys and sells. A dividend, a coupon or an amortization could not be recorded, so the price drop that follows a payment read as a loss (AL30 and GD30 pay on 2027-01-09). Cash was a figure typed by hand that no operation moved, so buying with available cash inflated the total.

**Payouts:**
- A payout belongs to an instrument on a platform: `kind` (`dividend`, `interest`, `amortization`), date, net amount received, the currency it was paid in (it may differ from the quote currency: AL30 quotes in ARS and pays USD), the ARS/USD rate when paid in ARS, and notes.
- Dividends and interest are income. They never change the cost.
- An amortization returns capital: it lowers the position cost by its amount, after that day's trades. Whatever exceeds the remaining cost is realized gain. Quantity does not change, because platforms and Data912 keep the original face value.
- Total result = unrealized + realized + income.
- In the return and in gains by instrument a payout counts like the money from a sell: it leaves the holdings at the end of the interval.
- A payout needs a purchase of that instrument on that platform dated on or before it. An operation those payouts depend on cannot be deleted or moved until they are removed.
- The final payment of a matured bond or letra is recorded as a sell, which closes the position.

**Cash:**
- `cashUsd` stays the current balance. An operation or payout moves it when the user leaves the box ticked, and stores the exact signed amount as `cashDeltaUsd` (USD, 10 decimals). Editing or deleting reverses exactly that amount. Operations saved by older versions carry no amount and never move cash.
- `cashAsOf` is the date the balance was last typed by hand. The box starts ticked for dates on or after it, and unticked for earlier ones, whose effect is already in the balance. A buy also starts unticked when the balance is zero.
- Typing a different balance in the valuation is the truth from then on: it sets `cashAsOf` and clears every stored `cashDeltaUsd`, so correcting an older operation no longer moves cash.
- The balance cannot end below zero; the change is rejected with a message that says what to do.
- Past snapshots keep the cash recorded that day. Only the snapshot of the current valuation date follows the balance.

**Consequences:**
- Schema v5 adds `payouts` and `cashAsOf`. Migration sets an empty list and `cashAsOf = valuationAsOf`; it never changes a figure. Older builds reject v5 files.
- Cash remains a single USD balance; peso amounts convert at the rate of the operation.
- The phrase assistant does not understand payouts yet.

## D28 - Save in place with the File System Access API

**Context:** Every save downloaded a new copy, so the user had to replace the old file by hand or ended up with `cartera (3).cartera`.

**Decision:**
- Where `showOpenFilePicker` and `showSaveFilePicker` exist (Chromium), opening goes through the picker and "Guardar" writes back to that file. A new portfolio, or one without a handle, asks once where to save. Everywhere else the file input and the download stay as they were.
- The bytes are the same as the download. The adapter is `infrastructure/persistence/cartera-file/file-access.ts`.
- The handle lives in memory only. It is dropped on close, on creating or opening another file, and when a write to it fails for any reason (moved, deleted, permission denied), so the next "Guardar" opens the picker. It is never persisted.
- Cancelling a picker does nothing and the session stays dirty. A failed write to the remembered file shows a toast and stays dirty; `createWritable` leaves the previous content in place.
- If the save picker path fails too (the picker errors, or the file just picked cannot be written), the same save falls back to the classic download, so the user can always save.
- Ctrl+S / Cmd+S saves an open real session. With a panel open it asks to close it first, because saving repaints the page. During the guided tour it does nothing.
- A change applied while the file is being written is kept and the session stays dirty.

**Consequences:**
- The browser may ask for write permission on the first save of an opened file.
- Another program or tab that changed the file in the meantime is overwritten; there is no conflict detection.

## D29 - "Actualizar" sets the global ARS/USD from the MEP

**Context:** The refresh already fetched the MEP and only showed it, so peso holdings kept being valued at whatever rate was typed last.

**Decision:**
- A successful refresh stores the MEP as `globalFx` (`source: 'mep'`) dated at the refresh, and values that day's snapshot with it. It replaces a global rate of the same day or earlier, manual ones included. A rate dated later stays.
- If the MEP fails, the last rate stays. Platform rates keep the D15 precedence: the later date wins and a tie goes to the platform.
- Past snapshots are not revalued.

**Consequences:**
- A platform rate older than the refresh no longer wins over the MEP.
- There is one global rate, so the earlier one is not kept. A peso operation backdated before the last refresh needs its own FX unless the platform has a rate by then.

## D30 - CSV export, holdings order and composition groups, payout phrases

**Decision:**
- One CSV for operations and payouts with a type column: `;` separator, comma decimals, dd/mm/yyyy, UTF-8 BOM, CRLF, RFC 4180 quoting. Text cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading `'`. "Monto" is what was paid (buy, fees added), received (sale, fees subtracted) or collected; "Monto USD" uses the FX stored on the record.
- The CSV is plain text even when the `.cartera` file is encrypted, and Ajustes says so. It is not available in the demo.
- Holdings order and composition grouping are UI state: nothing is stored.
- Type, platform and currency groups reuse the "Rendimiento" composition, so both places agree. Cash is its own slice, and counts as dollars by currency.
- A payout phrase pre-fills the payout form for an existing holding and is never saved on its own. With several platforms the user chooses; nothing is guessed.

**Consequences:**
- A text cell that legitimately starts with one of those characters shows the apostrophe in the spreadsheet.

## D31 - Typed numbers follow es-AR, and forms protect what was typed

**Context:** A price typed as `28.560`, the way the app itself prints it, was stored as 28,56: a silent 1000x error. Refreshing prices repainted the page and wiped an open form, and Escape or a click outside dropped a filled one without asking.

**Decision:**
- In a form, dots in groups of three are thousands: `28.560` and `1.234.567,8`. A lone dot that cannot be a group stays a decimal point: `10.5`, `0.125`, `1234.567`. Anything ambiguous or malformed (`1,234.56`) is an error, never a guess.
- Stored values and API answers use "." decimals. They go through `toInputNumber` (`format.ts`) before reaching an input or a placeholder; `parseDecimalInput` only reads what a form shows.
- A refresh with a form open repaints what is behind it. In the valuation form only the fields nobody edited take the new values.
- Closing an operation, payout or valuation form by hand asks first when something was typed.
- A new operation does not inherit the reference price or the dollar when the instrument or platform changes, and a fetched price is dropped with its instrument.
- The online MEP is today's, so it is offered only for an operation dated today.

**Consequences:**
- A quantity or a dollar price with exactly three decimals has to be typed with a comma (`1,234`): `1.234` is one thousand two hundred thirty-four. The live total shows it before saving.
- The rate shown in pesos next to the total is the last global one, with its date. It is a reference and changes no calculation.
