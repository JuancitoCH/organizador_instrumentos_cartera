# Engine Tasks

Change: `portfolio-engine`
Spec: [`06-engine-spec.md`](06-engine-spec.md)
Store: none (standalone module; progress returned inline)
Delivery: single PR per phase; each phase under the 400-line review budget.

## Phase 1 — Foundation, units, CPP

- [x] 1.1 Scaffold the TypeScript project: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore` entries for `node_modules/`, `dist/`, `coverage/`. Dependencies: `decimal.js`; dev: `typescript`, `vitest`, `@types/node`.
- [x] 1.2 Create `src/engine/types.ts` with the domain types from the spec.
- [x] 1.3 Create `src/engine/decimal.ts`: configured Decimal, `D()` helper, `toDisplay()`, `isZero()`, validation helpers.
- [x] 1.4 Create `src/engine/units.ts`: `nativeValue()` for `per_unit`, `per_100_vn`, `percent_of_par`, `per_cuotaparte`; `valueUsd()` with ARS/USD conversion; typed errors for invalid inputs.
- [x] 1.5 Create `src/engine/cpp.ts`: chronological buy/sell processing, CPP average, realized P&L, fees, remaining cost, guards for oversell and negative cost.
- [x] 1.6 Create `tests/units.test.ts` and `tests/cpp.test.ts` covering spec acceptance tests 1, 2, 3, 4, 5, 6, 8, 12.
- [x] 1.7 Run `npm test` and report exact results.

### Phase 1 fix batch (reliability review)

- [x] CPP uses the instrument quote basis via `nativeValue()` and divides ARS amounts by `arsPerUsd` for cost, fees, and proceeds.
- [x] Typed errors added: `INVALID_DECIMAL`, `INVALID_FEE`, `INVALID_CURRENCY`, `INVALID_DATE`, `INVALID_SIDE`, `INVALID_QUOTE_BASIS`, `MIXED_LOTS`.
- [x] Strict decimal parsing in `D()`: numbers, hex, exponent notation, empty/whitespace, NaN, and Infinity are rejected.
- [x] Same-date lots keep input order; mixed positions/currencies are rejected; zero price is valuation-only.
- [x] `vitest.config.ts` sets `allowOnly: false`; `npm run check` runs typecheck then tests.

## Phase 2 — Portfolio, days held, TWR, snapshots

- [x] 2.1 Create `src/engine/portfolio.ts`: aggregate positions, weights, total value/cost, realized/unrealized P&L, weights sum validation.
- [x] 2.2 Create `src/engine/days.ts`: proportional lot consumption, weighted average days held, reset on full close.
- [x] 2.3 Create `src/engine/twr.ts`: start-of-day external flows, sub-period returns, chained TWR, validation errors.
- [x] 2.4 Create `src/engine/snapshot.ts`: build a snapshot from positions/prices/FX/flows, stale flags, invalidation rule.
- [x] 2.5 Create `src/engine/index.ts` public exports.
- [x] 2.6 Create `tests/portfolio.test.ts`, `tests/days.test.ts`, `tests/twr.test.ts`, and `tests/snapshot.test.ts` covering acceptance tests 7, 9, 10, 11 and snapshot behavior.
- [x] 2.7 Run `npm run check` and report exact results.

### Phase 2a fix batch (reliability review)

- [x] Closed/empty positions skip price and FX resolution; market value, weight, unrealized P&L, and days held are zero, realized P&L is retained.
- [x] `asOf` is an upper bound for lots in `computePortfolio` and `computeDaysHeld` (`INVALID_DATE` with `{ lotId, value, asOf }`).
- [x] Quote metadata validation (`instrumentId`, `currency`, `date <= asOf`) and FX metadata validation (`platformId`, `date <= asOf`) with `INVALID_PRICE` / `INVALID_FX`.
- [x] Required non-negative `cashUsd`; added `investedValueUsd` and `cashWeightPct`; `totalPnlUsd` remains realized + unrealized and excludes cash.
- [x] Weight-sum invariant documented with a `1e-9` epsilon.
- [x] Duplicate `(instrumentId, platformId)` positions rejected with `DUPLICATE_POSITION`.
- [x] `computeDaysHeld` shares position/currency lot validation with CPP (`MIXED_LOTS`) without requiring an instrument.
- [x] Portfolio and days tests extended for all cases above.
- [x] `npm run check` passes for the fix batch.

## Review Workload Forecast

- Phase 1: ~350 changed lines. 400-line budget risk: Low. Chained PRs recommended: No.
- Phase 2: ~300 changed lines. 400-line budget risk: Low. Chained PRs recommended: No.
- Decision needed before apply: No.

## Conventions

- TypeScript strict mode.
- ESM (`"type": "module"`).
- No default exports.
- No `any` in public APIs.
- All money/quantity values are decimal strings at the boundary; `Decimal` internally.
- Tests use `vitest`.
- Generated code and comments in English.
