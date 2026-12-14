# UX Audit, Market Sources Refresh, and Skill Shortlist

Date: 2026-12-14. Validated by code (373 tests, typecheck, single-file build) and visually in a real browser (desktop 1440×900, mobile 375×812, light and dark).

## How the app works today

- Vite + vanilla TypeScript, built into one self-contained `dist/index.html` (≈285 KB).
- Data lives in an encrypted `.cartera` file (AES-256-GCM, PBKDF2 600k). Nothing is stored on a server.
- Quotes come from Data912 on demand: "Actualizar" in the rail refreshes prices and MEP/CCL; the operation form can pull one price.
- The engine (`src/engine`) does decimal CPP, P&L, TWR, and snapshots; the UI (`src/ui`) renders strings into one root and delegates events.

The architecture is sound and well-tested. The weak spot was the operation form.

## Audit: adding an instrument (before)

Observed in the browser on a fresh portfolio:

1. **One long form, ~15 fields, no grouping.** Platform, instrument metadata, the trade, valuation overrides, and notes were all at the same level.
2. **The ticker list needed a manual click** ("Buscar tickers en Data912") before autocomplete worked. Most people would type a ticker and never see suggestions.
3. **Technical fields up front.** Type, currency, and "Base de cotización" were always visible, even when Data912 already knew them.
4. **Price needed a second manual click**, and the price label did not say what unit it was in (per unit vs per 100 VN vs % of par). This is where bond entries go wrong.
5. **No total.** The real form had no preview; the demo form did. You could not see what you were about to record in ARS or USD.
6. **FX dead end.** On a new portfolio the hint said "No hay FX disponible… Ingresá uno" with no way to fetch one from the form.
7. **Jargon.** "Precio de referencia" and "FX ARS/USD" are not obvious.
8. **Layout bugs:** nested "Nombre de la plataforma" label glued to the select; catalog options showed raw panel ids (`arg_cedears`) after loading.

## Changes made

Files: `src/ui/views.ts`, `src/ui/app.ts`, `src/ui/styles.css`, `tests/ui-session-render.test.ts`.

- **Grouped form:** "Dónde y qué" and "Operación" sections. New platform/instrument fields sit in an indented panel under their select.
- **Ticker first, automatic catalog:** focusing the ticker loads the Data912 list (once per session). Options read "CEDEARs · ARS", "Bonos · ARS".
- **Detection:** picking a known ticker shows "Encontrado en Data912: Bonos · ARS, precio cada 100 VN", fills type/currency/basis, and collapses those fields under "Tipo, moneda y forma de cotizar".
- **Automatic price:** a detected ticker fetches its price (and MEP for ARS) if the price is blank. Late answers for an older ticker are dropped, and a price fetched for a previous ticker is cleared when the ticker changes.
- **Type defaults:** choosing a type sets sensible currency/basis (bond → per 100 VN, FCI → per cuotaparte, US stock → USD).
- **Unit on the price label:** "Precio cada 100 VN", "Precio por unidad", etc., for new and existing instruments.
- **Live total:** gross, fees, "Total a pagar" / "Neto a cobrar", and the USD equivalent using the typed FX or the effective rate.
- **"Usar dólar MEP"** next to the FX field (today only).
- **"Más opciones"** collapses the valuation price override and notes; a validation error inside it opens it automatically.
- Plain-language copy, examples as placeholders, and formatted FX hints (`ARS 1.660,22, 14 dic 2026`).

New tests cover type defaults, the total preview (buy and sell), and auto-opening collapsed options on error.

## Market data: what to use

Verified with live requests on 2026-12-14 (`Origin: null`, as a `file://` page would send).

| Source | Use for | CORS | Status |
|---|---|---|---|
| **Data912** `/live/*` | CEDEARs, AR stocks, bonds, letras, ADRs, US stocks, MEP/CCL | Echoes origin (`null` ok) | Keep as primary. 4,341 tickers in the catalog today. |
| **Data912** `/live/arg_corp` | Obligaciones negociables (ONs) | Yes | **Not used yet.** Suffixes `O`/`D`/`C` mean ARS/MEP/CCL; currency must come from the suffix, not the panel. |
| **ArgentinaDatos** `/v1/finanzas/fci/{mercadoDinero,rentaFija,rentaVariable,rentaMixta}/ultimo` | FCI daily `vcp` (valor cuotaparte) | `*` | **Adopted** (D19). `vcp` is per 1,000 cuotapartes. Also has historical by date. |
| **dolarapi.com** `/v1/dolares/{bolsa,contadoconliqui,oficial}` | FX fallback when Data912 MEP/CCL fails | `*` | Works. Good second source. |
| compararfondos.com.ar API | Bonds + FCI | Advertised open | Endpoint returned 404 on 2026-12-14; do not depend on it. |
| Rava, IOL, Yahoo | — | No browser CORS | Unchanged: need a proxy (see D12). |

Done: (1) FCI prices from ArgentinaDatos with a fund picker by name (D19, schema v4). `vcp` turned out to be per 1,000 cuotapartes, confirmed with `patrimonio / ccp`.

Still open: (2) dolarapi as FX fallback; (3) ONs from `arg_corp` with suffix-based currency.

## Skills: shortlist (not installed)

Per D11, nothing was installed. The repository already has `frontend-design` (approved). Candidates found on GitHub, with a quick source review:

| Skill | What it adds | Contents | Verdict |
|---|---|---|---|
| `pbakaus/impeccable` | Critique and polish of existing UI; detector rules for "AI-looking" frontends | One skill, many commands, plus browser JS scripts (`live-browser*.js`) | **CAUTION** — useful for this project's next polish pass; read the scripts before installing. Apache-2.0. |
| `vercel-labs/agent-skills` → `web-design-guidelines` | Accessibility/interaction review against Vercel's guidelines | Text, but fetches its rules remotely at runtime | **CAUTION** (unchanged from `05-security.md`): pin a copy of the guidelines instead of fetching. |
| `nextlevelbuilder/ui-ux-pro-max-skill` | Searchable style/palette/typography database | Seven skills, ~200 Python scripts | **CAUTION** — large surface; most value is the database, not the scripts. MIT. |
| `chen-ye/web-features-summary` (skills.sh) | Lists Baseline web features 2023–2026 so the agent uses current APIs (`<dialog>`, popover, `:has()`, container queries) | Not reviewed yet | **To review** — the closest fit for "use modern web tech". |

Suggested order if you want them: `impeccable` first (direct UI quality impact), then a pinned `web-design-guidelines`, then `web-features-summary`. Each needs a full source review recorded in `05-security.md` before install.

## Open UX items

- The rail "Actualizar" and the valuation drawer still use "FX" wording; align them with "dólar".
- Instrument detail view (U2) and history chart (U4) remain the biggest UX gaps after this pass.
- The instrument option label repeats the ticker when the name defaults to it ("AL30 · AL30").
