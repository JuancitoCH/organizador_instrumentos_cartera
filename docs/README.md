# Portfolio App — Project Docs

Status: calculation engine + `.cartera` storage + Data912 adapter + UI with first-run create, encrypted open/save, real buy/sell operations, an inline edit/delete ledger, manual valuation with cash and snapshots, a Data912 ticker catalog, live market refresh with MEP/CCL references, a configurable stale-price policy, on-demand Data912 price/FX autocomplete in the operation form, automatic FCI prices from ArgentinaDatos (D19), dividends, interest and amortizations with automatic cash (schema v5, D27), a performance section, a first-run guided tour with a Help button, and a bundled instrument directory with name search. Forms read es-AR numbers and keep typed data through a refresh (D31). Where the browser has the File System Access API, saving writes back to the same file (D28). Auto-lock, snapshot history, and Excel import are still absent.
Last updated: 2026-12-23.

## What this is

A personal, local-first portfolio tracker for Argentine instruments (CEDEARs, local stocks, bonds, notes, ETFs, FCI) with:

- USD as the base currency.
- A single downloadable HTML app; no install, no backend. Also published as a static page on GitHub Pages (D22).
- An encrypted `.cartera` data file that can be shared and opened on another machine with the passphrase.
- Data912 as the quote source, with manual fallback.
- Purchases and sales, CPP cost basis, TWR, and daily snapshots.
- Decimal math; no floats for money.

Agents: start with [`../AGENTS.md`](../AGENTS.md).

## Read in order

1. [`01-excel-audit.md`](01-excel-audit.md) — what the original workbook does and what is wrong with it.
2. [`02-market-data.md`](02-market-data.md) — API landscape and why Data912.
3. [`03-decisions.md`](03-decisions.md) — ADR-style decisions and consequences.
4. [`04-backlog.md`](04-backlog.md) — known risks, MVP scope, and future work.
5. [`05-security.md`](05-security.md) — skill audit policy and reports.
6. [`06-engine-spec.md`](06-engine-spec.md) — calculation engine contract.
7. [`07-todo.md`](07-todo.md) — current task snapshot.
8. [`08-engine-tasks.md`](08-engine-tasks.md) — engine task breakdown and completion status.
9. [`09-cartera-format.md`](09-cartera-format.md) — `.cartera` envelope, validation, encryption, and acceptance tests.
10. [`10-ui-shell.md`](10-ui-shell.md) — UI scope, tokens, layout, demo and real-session flows, incomplete/error states, tests, and build.
11. [`11-ux-audit-and-sources.md`](11-ux-audit-and-sources.md) — operation-form UX audit and redesign, refreshed market-data sources (FCI, FX fallback, ONs), and the UI skill shortlist.
12. [`12-voice-assistant.md`](12-voice-assistant.md) — proposal: voice/natural-language operation entry (in-browser parser, Gemini Nano, optional server) and whether to move to Go.

## Non-negotiables

- Single downloadable HTML, no install, no backend; static GitHub Pages hosting only (D22).
- Encrypted local data file; shareable with the passphrase.
- USD base; native prices converted with one global ARS/USD rate and optional per-platform overrides.
- Data912 for quotes, ArgentinaDatos for FCI; manual override when the API fails or the instrument is unsupported.
- Purchases and sales; CPP default, FIFO future.
- Decimal math, no floats.
- Spanish UI, English technical docs.
- Every new skill is audited before installation.

## Source of truth

- Local: this `docs/` folder.
- Persistent memory: Engram topic `planning/cartera-backlog`.
- Original data: [`Libro.xlsx`](../Libro.xlsx).
