# Market Data Sources

Verified: 2026-10-28. All checks were read-only.

## Summary

| Source | Verdict | Coverage | Auth | CORS | Cost |
|---|---|---|---|---|---|
| **Data912** | Selected | CEDEARs, stocks, bonds, notes, ADRs, options, MEP/CCL | None | Yes, echoes any Origin incl. `null` (`file://`) | Free, no SLA |
| **Rava v5** | Future / proxy only | CEDEARs, bonds, ETFs, ADRs, stocks, crypto, FX, historical | Bearer API key | No (401 without `Access-Control-Allow-Origin`) | Historically ~25k calls/month free, then credit; verify |
| **IOL** | Optional import | Market data + real portfolio (`ppc`, `ultimoPrecio`, `valorizado`) | Account + API activation; 15-min bearer + refresh | No; `/token` fails from browser | Free with account |
| **Bull Market** | Discarded as API | Only public web pages | None | Unknown | Scraping only |
| **Yahoo Finance** | Fallback | `.BA` CEDEARs/local + US symbols | None | No | Free, rate-limited |
| **ArgentinaDatos** | Selected for FCI | ~4,000 fund classes, daily cuotaparte value | None | `*` | Free |
| **dolarapi.com** | FX fallback | CCL, MEP, oficial | None | `*` | Free |
| **BYMA** | Discarded | Institutional market data | Contract | N/A | Not available to retail |

## Data912

Base URL: `https://data912.com`

### Endpoints

- `GET /live/mep` — per-ticker MEP, with bid/ask/close/mark.
- `GET /live/ccl` — per-ADR implied CCL.
- `GET /live/arg_stocks`
- `GET /live/arg_cedears`
- `GET /live/arg_bonds`
- `GET /live/arg_notes`
- `GET /live/arg_corp`
- `GET /live/arg_options`
- `GET /live/usa_adrs`
- `GET /live/usa_stocks`
- `GET /historical/stocks/{ticker}`
- `GET /historical/cedears/{ticker}`
- `GET /historical/bonds/{ticker}`
- `GET /eod/volatilities/{ticker}`
- `GET /eod/option_chain/{ticker}`

### Observed shapes

- CEDEARs: 1,031 entries. Fields: `symbol`, `q_bid`, `px_bid`, `px_ask`, `q_ask`, `v`, `q_op`, `c`, `pct_change`. Includes ARS base tickers and USD variants with `C`/`D` suffixes (e.g. `AAL`, `AALC`, `AALD`).
- Bonds: 207 entries. `c` is ARS per 100 VN (e.g. `AE38` = 110,600).
- Notes: 20 entries. `c` may be USD or % of par (e.g. `BBA27` = 106.0).
- ADRs: 201 entries. USD.
- Historical: `{date, o, h, l, c, v, dr, sa}`. `AAPL` has 3,391 rows since 2012; last 2026-10-28 `c=28,560 ARS`. `AL30` has 1,249 rows since 2021; last `c=84,920 ARS per 100 VN`.
- The AAPL historical series appears split/ratio-adjusted (2012 value 6.95 vs 28,560 today). Corporate actions must be handled.
- MEP response includes `bid`, `ask`, `close`, `mark`, `ars_bid`, `usd_bid`, and implied ratio.
- CCL response is per ADR pair (`ticker_usa`, `ticker_ar`, `CCL_bid`, `CCL_ask`, `CCL_close`, `CCL_mark`).

### CORS evidence

- `GET /live/arg_cedears` with `Origin: null` returns `200` and `access-control-allow-origin: null`.
- Same endpoint with `Origin: https://example.com` echoes that origin.
- This makes a `file://` HTML app viable.

### Data912 limitations

- No FCI/fondos comunes.
- No instrument metadata (type, currency, unit, quote basis, CEDEAR ratio).
- No SLA, no documented rate limits.
- Historical series may be adjusted.
- Illiquid instruments can have stale `c`.

### Adapter contract

`src/infrastructure/market/data912.ts` implements `Data912Client` with `fetchLive`, `fetchHistorical`, `fetchMep`, and `fetchCcl`. Every numeric field is normalized to a decimal string; malformed rows are skipped or rejected with a typed `Data912Error` (`NETWORK_ERROR`, `HTTP_ERROR`, `RATE_LIMITED`, `TIMEOUT`, `INVALID_RESPONSE`, `INVALID_ARGUMENT`, `NO_DATA`).

- Default base URL `https://data912.com`; default timeout 15,000 ms via `AbortController`.
- No caching, retries, or rate-limit backoff in this slice.
- Live price: positive `c`, else midpoint of positive `px_bid`/`px_ask`, else the row is skipped.
- Historical: valid ISO date and positive `c`; sorted ascending, deduped by date (last row wins).
- MEP/CCL references use the median of per-row rates with decimal.js.
- `resolvePriceQuotes` looks up `data912Ticker ?? ticker` uppercased; a manual quote wins by instrument id.
- MEP/CCL references are suggestions for the FX service; the per-platform manual `FxRate` override is applied there, not in this adapter.
- `baseUrl` must be absolute when provided; omit it to use `https://data912.com`.
- Do not set `Origin` manually: the browser sets it and Data912 echoes it.

## Rava v5

- Base URL: `https://api5.rava.com`
- Bearer API key required.
- Endpoints: `GET /cotizaciones?especie=...` or `?panel=...`; `GET /historicos?especie&desde&hasta`.
- Panels: `CED`, `BONOS`, `ETF`, `ADRARG`, `ADR`, `IND`, `LID`, `GEN`, `VARIAS`, `CRIPTO`.
- Supports `DOLAR CCL`, `DOLAR MEP`, `DOLAR BLUE`, `RIESGO PAIS`.
- No CORS headers on GET or OPTIONS; unusable from a pure browser app.
- Future option: a minimal stateless proxy (Cloudflare Worker) holding the key as a secret.

## IOL

- Base URL: `https://api.invertironline.com`
- Requires an open account and API activation requested through account messages; accept terms in `Mi Cuenta > Personalización > APIs`.
- `POST /token` with `username`, `password`, `grant_type=password` returns a bearer token valid 15 minutes plus a refresh token.
- `/token` returns 401 with CORS from a browser; must run server-side.
- Key endpoints:
  - `GET /api/portafolio` — real positions with `cantidad`, `ppc`, `ultimoPrecio`, `valorizado`, `gananciaDinero`, `gananciaPorcentaje`.
  - `GET /api/estadocuenta`
  - `GET /api/{mercado}/Titulos/{simbolo}/Cotizacion`
  - `GET /api/{pais}/Titulos/Cotizacion/Instrumentos`
  - `GET /api/Cotizaciones/{Instrumento}/{Panel}/{Pais}`
  - `GET /api/{mercado}/Titulos/{simbolo}/Cotizacion/seriehistorica/{desde}/{hasta}/{ajustada}`
- Markets: `bCBA`, `nYSE`, `nASDAQ`, `aMEX`, `bCS`, `rOFX`.
- Useful for a future "import my real IOL portfolio" feature, not for the MVP.

## Bull Market

- No official public API found.
- Public quote pages exist under `inversiones.bullmarket.com.ar/Cotizaciones/...`.
- Only unofficial scraping projects exist. Fragile and ToS-risky.
- Discarded as an automatic source; the platform remains metadata.

## Yahoo Finance

- `.BA` tickers work (e.g. `AAPL.BA` = 28,560 ARS).
- No CORS header; rate-limited hard (429 after a few calls from one IP).
- Server-side proxy + cache only. Not used in the MVP.

## Instrument names (bundled directory)

Verified 2026-12-14. Used at build time only (see D21).

- Data912 panels list symbols without names. CEDEAR and bond series: base in pesos, `…D` in dollar MEP, `…C` in dollar cable (e.g. AMZN / AMZND / AMZNC). Exceptions exist: `BAC` is Boeing cable while Bank of America is `BA.C`; Petrobras is `PETR3` with `PETRD`/`PETRC`.
- `https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt` and `otherlisted.txt`: pipe-separated US symbols and legal names; no key.
- BYMA open data (`open.bymadata.com.ar`) answers 403 to scripted requests; not used.

## ArgentinaDatos (FCI)

Verified 2026-12-14. Adopted for FCI prices (see D19).

- `GET https://api.argentinadatos.com/v1/finanzas/fci/{mercadoDinero|rentaFija|rentaVariable|rentaMixta}/ultimo`
- Rows: `{ fondo, horizonte, fecha, vcp, ccp, patrimonio }`, one per fund class (~629 money market, ~2,300 renta fija, plus variable and mixta).
- `vcp` = value of 1,000 cuotapartes. `patrimonio / ccp` equals `vcp / 1000`.
- `fecha` is the fund's own publication date; closed classes keep an old date (some from 2021).
- `otros/ultimo` has a different shape (wallet yields: `tna`, `tea`) and is not used.
- Historical values by date: `/v1/finanzas/fci/{category}/{YYYY/MM/DD}` (not used yet).
- CORS `*`, no auth, no documented rate limit.

## dolarapi.com

- `GET /v1/dolares/bolsa` — CCL (1,568 / 1,573.1 on 2026-10-28).
- `GET /v1/dolares/mep` — MEP.
- CORS `*`, no auth.
- Useful as an FX prefill/fallback.

## BYMA

- APIs are explicitly not available for retail or individuals.
- Discarded.

## Decision

Use **Data912** for the downloadable HTML. Keep **Rava** as a future option only if a minimal proxy is deployed. Do not scrape Bull Market.
