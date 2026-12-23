# AGENTS.md — Cartera (organizador_cartera)

Context for coding agents. Read this first; it replaces re-explaining the project every session.
Deeper material lives in `docs/` (index: `docs/README.md`).

## What the product is

A personal, local-first portfolio tracker for Argentine investors: CEDEARs, local stocks, bonds/ONs, letras, ETFs, and FCI (mutual funds).

- Ships as **one self-contained `dist/index.html`**: no install, no backend (D1, D13). GitHub Actions publishes that same file to GitHub Pages on every push to `main` (D22).
- Data lives in a **`.cartera` file** that the user saves and reopens: written back in place where the browser has the File System Access API, downloaded elsewhere (D28). Encrypted with a passphrase by default (AES-256-GCM, PBKDF2-SHA256 600k; D8); since D24 the user may choose no passphrase (plain envelope v2) and add or remove it later in Settings. The passphrase is never stored.
- **USD is the base currency.** ARS prices convert with one global ARS/USD rate plus optional per-platform overrides (D3, D15); "Actualizar" sets the global one from the MEP (D29).
- Prices refresh **only when the user presses "Actualizar"**: Data912 for stocks/CEDEARs/bonds, ArgentinaDatos for FCI (D2, D18, D19). No realtime polling.
- Cost basis is CPP (weighted average); returns are TWR on holdings only, with flows taken from the operations and daily snapshots (D5, D25).
- The owner is a single user in Argentina. **UI copy is Spanish (es-AR, voseo: "Cargá", "Elegí")**; code, comments, and docs are English.

## Commands

```powershell
npm run dev          # Vite dev server (the Browser pane uses .claude/launch.json → port 5173)
npm run check        # typecheck + all tests; the gate before any commit
npm test             # vitest only
npm run build:ui     # builds dist/index.html and verifies it is a single file
npm run build:directory  # regenerates src/application/instruments/instrument-directory.json (network; review the diff)
```

Windows + PowerShell 5.1 is the main shell; Git Bash is also available. Node tooling only, no Python runtime needed by the app.

## Layout

| Path | What lives there |
|---|---|
| `src/domain/` | Pure calculation engine: CPP, units, days held, portfolio valuation, snapshots, TWR; `instrument-panel.ts` (Data912 panel per instrument). No DOM, no I/O. |
| `src/domain/document/` | Current-version document model: types, zod schema, referential checks, typed errors. |
| `src/application/use-cases/` | Document mutations: operations, valuation, market refresh. |
| `src/application/queries/` | Read models: dashboard, performance, FX resolution, holdings order, CSV export. |
| `src/application/instruments/` | `directory.ts` + `instrument-directory.json` (bundled name search, D21). |
| `src/application/assistant/` | Natural-language operation entry: `parse.ts` turns a Spanish sentence into an operation or payout draft using the portfolio as context; `vocabulary.ts` builds the dictation keyword list (D23, D24). Pure, no DOM. |
| `src/infrastructure/market/` | Network adapters: `data912.ts` (quotes, MEP/CCL), `argentinadatos.ts` (FCI). |
| `src/infrastructure/persistence/cartera-file/` | `.cartera` file: migrations v1→v5, serialization, encryption, download, File System Access. |
| `src/presentation/app.ts` | DOM shell: event delegation on `root`, drawers, session lifecycle, market refresh, tour wiring. |
| `src/presentation/state.ts` | UI state types and `createState`. |
| `src/presentation/views.ts` | Pure HTML-string renderers. Everything user-provided goes through `escapeHtml`. |
| `src/presentation/tour.ts` | Guided tour (driver.js): steps, seen flag, start helper. |
| `src/presentation/*.ts` | Session, performance markup, formatting (`format.ts`), icons, demo data. |
| `src/presentation/styles.css` | All styles. Design tokens at the top: `:root` (light) and `html[data-theme="dark"]`. |
| `src/main.ts` | Entry point: mounts the app. |
| `tests/` | Vitest; UI tests run under happy-dom (`// @vitest-environment happy-dom`). |
| `docs/` | Specs and ADRs. `03-decisions.md` holds D1–D31. |
| `.agents/skills/` | Vendored, audited agent skills (see below). |

## Rules that matter

- **Layers point inwards** (enforced by `tests/architecture.test.ts`): `domain` imports only `domain`; `application` adds `domain`; `infrastructure` adds `application` and `domain`; `presentation` may import any layer, and only `src/main.ts` imports `presentation` from outside it.
- **Money is `decimal.js`, stored as strings.** Never use `Number` arithmetic for prices, quantities, FX, or totals. Format only at the edge (`src/presentation/format.ts`, `Intl.NumberFormat` es-AR).
- **Schema changes need a version bump and a migration** (schema in `src/domain/document/schema.ts`, migrations in `src/infrastructure/persistence/cartera-file/migrations.ts`), plus tests in `tests/storage-schema.test.ts`. Current: v5.
- **Single-file build is a product constraint.** A new runtime dependency needs an ADR in `docs/03-decisions.md` and must bundle inline (check `npm run build:ui`). Runtime deps today: `decimal.js`, `zod`, `driver.js`.
- **Pin dependencies exactly and install with `--ignore-scripts`** unless there is a reason not to.
- **Rendering is string-based.** Escape every value that is not a literal. driver.js renders step text as HTML, so tour copy must stay static (a test enforces no `<>&`).
- **Event handling is delegated** on the app root (`click`, `input`, `change`, `submit`, `focusin`). Add cases to the existing switch; do not attach per-element listeners.
- **Network calls happen only on user action** (refresh, catalog load, price/FX fetch) and must tolerate failure: show a Spanish toast, keep the last known values.
- **Accessibility:** visible focus, keyboard paths, `aria-label` on icon-only buttons, `prefers-reduced-motion` respected, WCAG AA contrast (check new tokens; both themes).
- **Modern platform APIs** over legacy patterns: see `.agents/skills/web-platform-baseline/SKILL.md`.
- Personal data: `*.cartera` and `Libro.xlsx` are gitignored. Never commit them or paste their contents anywhere.

## How to verify a change

1. `npm run check` (722 tests across 44 files as of 2026-12-23).
2. `npm run build:ui` for anything touching UI or dependencies.
3. **Visual check in the browser**, not just tests (the owner asked for this explicitly): run the dev server, exercise the flow at desktop (1440×900) and mobile (375×812), in light and dark. To get a real session, create a portfolio with a throwaway test passphrase; it lives only in memory until saved.
4. Check the console for errors.

## Deployment

- `.github/workflows/pages.yml`: on PRs to `main` it runs `npm ci --ignore-scripts`, `npm run check` and `npm run build:ui`; on pushes to `main` it also deploys `dist/` to GitHub Pages.
- A red check blocks the deploy, so keep `npm run check` and `npm run build:ui` green locally before pushing.
- Actions are pinned by commit SHA with the version in a comment; update them through Dependabot PRs, not by hand-editing tags.
- Node version: `.nvmrc` (24). The build must stay a single file: Pages serves `dist/index.html` only.

## UI facts worth knowing

- Views: `empty` (start screen), `demo` (sample data), `real` (decrypted session). Drawers: create, unlock, operation, payout, valuation, settings.
- Cash and payouts (D27): the operation and payout forms have a `movesCash` checkbox whose default follows `defaultMovesCash` until the user touches it. "Registrar cobro" (Operaciones header) records dividends, interest and amortizations; the "Cobros" section shows only when there are some (`src/presentation/payout-view.ts`, `payout-form.ts`).
- Operation form: "Buscar instrumento" combobox over the bundled directory (company or ticker; CEDEAR series `…D` = dólar MEP and `…C` = cable are USD), auto price and MEP, live total preview, FCI mode with fund search (ArgentinaDatos `vcp` is per 1,000 cuotapartes; the adapter divides by 1,000).
- Ledger tabs: "Tenencias" and "Rendimiento" (`src/application/queries/performance.ts` model, `src/presentation/performance-view.ts` markup and SVG chart). The chart gets one point per day with a refresh or valuation.
- Guided tour: auto-starts on first visit (`mountApp(root, { autoTour: true })` in `main.ts`; tests leave it off). The "?" button in the masthead (`data-action="start-tour"`) reopens it. From the start screen it borrows the demo and returns. Targets use `data-tour="…"` attributes; keep them when refactoring markup. Seen flag: `localStorage["cartera.tour.v1"]`; bump the key when the tour changes substantially.
- Typed numbers are es-AR: `28.560` is 28560 (D31). Pass every stored or fetched value through `toInputNumber` before putting it in an input or placeholder.
- With a drawer open, a refresh repaints behind it (`paintBehindDrawer`); never call `paint()` there, it wipes the form. `drawerTouched` drives the discard confirmation.
- Holdings headers sort (UI state, `holdings-sort.ts`); below 720px the headers are hidden and an "Ordenar por" select does it.
- "Composición" (side panel) groups by Instrumento, Tipo, Plataforma or Moneda; slice colors are the `--series-*` tokens.
- "Exportar CSV" (Ajustes, real view only) downloads operations and payouts unencrypted (D30).
- "Cargar con una frase" (new operation drawer): typed or dictated sentence → `parseOperationPhrase` → pre-filled form, never auto-saved. A payout sentence goes through `parsePayoutPhrase` and opens the payout drawer instead. Dictation is on-device only (`processLocally`).
- Themes: light (sage paper), dark (slate night; green only for gains), or system. Stored in `localStorage["cartera.theme"]`.

## Agent skills in this repo

Audited copies live in `.agents/skills/` (record: `docs/05-security.md`). Use them:

- `web-platform-baseline`: before writing HTML/CSS/TS.
- `web-design-guidelines`: to review UI code before shipping.
- `impeccable` (text only; read its `VENDORED.md`): audit, critique, polish, onboard, colorize.
- `ui-ux-pro-max`: palette, typography, and UX-rule lookups (`python -I scripts/search.py "<query>" --domain color|typography|ux|style|chart`).
- `frontend-design`: aesthetic direction for new surfaces.

Never install another skill silently: audit first (D11) and record it in `docs/05-security.md`.

## Claude Code setup

`.claude/settings.json` starts sessions on Opus; `.claude/agents/` defines `implementer` (Sonnet, writes code), `reviewer` (Opus, reviews diffs) and an `Explore` override (Haiku, read-only search). `CLAUDE.md` holds the routing workflow. Other agents can ignore this section.

## Working agreements with the owner

- Reply in Spanish; keep technical docs in English.
- Split larger requests into tasks; report what was verified and what was not.
- Commit on a feature branch, never straight to `main`; conventional commit messages (`feat:`, `fix:`, `docs:`, `chore:`).
- Update `docs/` (decisions, status, todo) in the same change as the code.
