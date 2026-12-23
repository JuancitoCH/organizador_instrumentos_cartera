# Calculation Engine Spec

Pure TypeScript. No DOM, no network, no storage. Deterministic and testable.

## Goals

- Convert any supported instrument quote into a USD market value.
- Track buys and sells at lot level.
- Compute CPP cost basis, realized/unrealized P&L, weights, days held.
- Build daily snapshots and chain TWR around the trades.
- Never use floating point for money.

## Types

```ts
type Currency = 'ARS' | 'USD';
type InstrumentType = 'cedear' | 'stock_ar' | 'stock_us' | 'bond' | 'note' | 'etf' | 'fci' | 'cash' | 'other';
type UnitKind = 'unit' | 'vn' | 'cuotaparte' | 'lamina';
type QuoteBasis = 'per_unit' | 'per_100_vn' | 'percent_of_par' | 'per_cuotaparte';
type Side = 'buy' | 'sell';
type PriceSource = 'data912' | 'manual';
```

### Instrument

```ts
interface Instrument {
  id: string;
  ticker: string;
  name: string;
  type: InstrumentType;
  currency: Currency;        // currency of the quote
  unitKind: UnitKind;
  unitLabel: string;         // "CEDEARs", "VN", "cuotapartes", "láminas"
  quoteBasis: QuoteBasis;
  cedearRatio?: string;      // decimal string; explanatory only
  dataSource: PriceSource;
  data912Panel?: 'arg_cedears' | 'arg_bonds' | 'arg_notes' | 'arg_stocks' | 'usa_adrs' | 'usa_stocks';
  data912Ticker?: string;
}
```

### Platform, position, lot

```ts
interface Platform {
  id: string;
  name: string;              // BULL, IOL, etc.
}

interface Position {
  id: string;
  instrumentId: string;
  platformId: string;
}

interface Lot {
  id: string;
  positionId: string;
  side: Side;
  date: string;              // ISO YYYY-MM-DD
  quantity: string;          // decimal string
  price: string;             // native currency, per quote basis
  currency: Currency;
  fxRate?: string;           // ARS per USD at trade date; required if currency === 'ARS'
  fees?: string;             // in trade currency
  notes?: string;
  cashDeltaUsd?: string;     // signed USD the lot moved the cash balance by
}

interface Payout {
  id: string;
  instrumentId: string;
  platformId: string;
  kind: 'dividend' | 'interest' | 'amortization';
  date: string;
  amount: string;            // net, positive, in `currency`
  currency: Currency;        // currency paid, not necessarily the quote currency
  fxRate?: string;           // required if currency === 'ARS'
  cashDeltaUsd?: string;
  notes?: string;
}
```

### Prices, FX, flows, snapshots

```ts
interface PriceQuote {
  instrumentId: string;
  date: string;              // ISO YYYY-MM-DD
  price: string;             // native currency, per quote basis
  currency: Currency;
  source: PriceSource;
  timestamp: string;         // ISO datetime of the observation
}

interface FxRate {
  date: string;
  platformId: string;
  arsPerUsd: string;
  source: 'manual' | 'mep' | 'ccl';
}

interface ExternalFlow {
  id: string;
  date: string;
  amountUsd: string;         // positive = contribution, negative = withdrawal
  note?: string;
}

interface Snapshot {
  date: string;
  totalValueUsd: string;
  totalCostUsd: string;
  realizedPnlUsd: string;
  unrealizedPnlUsd: string;
  twr: string;
  fxByPlatform: Record<string, string>;
  positions: SnapshotPosition[];
}

interface SnapshotPosition {
  instrumentId: string;
  platformId: string;
  quantity: string;
  priceNative: string;
  currency: Currency;
  valueUsd: string;
  costUsd: string;
  weightPct: string;
  unrealizedPnlUsd: string;
  daysHeld: string;
  priceStale?: boolean;      // true when the price date is before the snapshot date
  fxStale?: boolean;         // true when the FX date is before the snapshot date
  priceSource?: PriceSource;
  fxSource?: FxRate['source'];
}
```

## Unit conversion

`nativeValue` is the total value in the quote currency before FX.

| Quote basis | Formula |
|---|---|
| `per_unit` | `quantity × price` |
| `per_100_vn` | `quantity ÷ 100 × price` |
| `percent_of_par` | `quantity × price ÷ 100` |
| `per_cuotaparte` | `quantity × price` |

Then:

```text
valueUsd = currency === 'ARS' ? nativeValue / arsPerUsd : nativeValue
```

`arsPerUsd` is ARS per 1 USD. If a source gives USD per ARS, invert before use and document it. Only `ARS` and `USD` are supported; any other currency is rejected with `INVALID_CURRENCY` instead of being treated as ARS.

`nativeValue` accepts a zero price: a delisted or worthless holding can legitimately be worth zero. Trade lots in CPP still require `price > 0`.

### Notes

- CEDEARs are quoted per unit; the ratio is **not** used for valuation. It is stored to explain the underlying exposure.
- Bonds quoted per 100 VN: `10,000 VN × 110.6 / 100 = 11,060 ARS`.
- Notes quoted as % of par: `10,000 VN × 106 / 100 = 10,600` in the note's currency.
- FCI: `25 cuotapartes × 1,234.56 ARS = 30,864 ARS`.
- Láminas: treat as units (`quantity × price`) until a source says otherwise.

## Cost basis — CPP

Process lots chronologically per position. All lots must share the same `positionId` and `currency`, and that currency must match the instrument currency; otherwise the calculation fails with `MIXED_LOTS`. Dates must be ISO `YYYY-MM-DD` (`INVALID_DATE` otherwise).

Lots are sorted by date only. The sort is stable, so lots sharing a date keep their input order: callers must pass same-date lots in execution order. There is no implicit buys-before-sells rule. A same-date sell that arrives before its buy is an oversell.

State: `quantity`, `costUsd`, `realizedPnlUsd`.

CPP must use the instrument's quote basis. Bonds and notes quoted per 100 VN or as a percent of par are **not** `quantity × price`.

### Buy

```text
grossNative = nativeValue(lotQuantity, price, instrument.quoteBasis)
grossUsd = currency === 'ARS' ? grossNative / arsPerUsd : grossNative
feeUsd = currency === 'ARS' ? fees / arsPerUsd : fees
costUsd += grossUsd + feeUsd
quantity += lotQuantity
```

For USD instruments, `fxRate = 1` and `price` is already USD.

### Sell

```text
avgCostUsd = costUsd / quantity
costRemovedUsd = sellQuantity × avgCostUsd
grossNative = nativeValue(sellQuantity, price, instrument.quoteBasis)
grossUsd = currency === 'ARS' ? grossNative / arsPerUsd : grossNative
feeUsd = currency === 'ARS' ? fees / arsPerUsd : fees
proceedsUsd = grossUsd - feeUsd
realizedPnlUsd += proceedsUsd - costRemovedUsd
costUsd -= costRemovedUsd
quantity -= sellQuantity
```

Guards:

- `sellQuantity > 0`, `sellQuantity <= quantity`.
- `price > 0`, `quantity > 0`, `fxRate > 0`, `fees >= 0`.
- `side` must be `buy` or `sell` (`INVALID_SIDE`).
- `date` must be a valid ISO date (`INVALID_DATE`).
- All lots must share `positionId` and `currency`, matching the instrument (`MIXED_LOTS`).
- If `quantity === 0`, `costUsd` must be `0` (within decimal epsilon).
- A sell cannot make `costUsd` negative.
- Negative fees are rejected with `INVALID_FEE`.

### Payouts (D27)

The USD amount of a payout is `amount`, divided by its `fxRate` when paid in ARS.

Amortizations are applied chronologically, after every lot of the same date:

```text
excess = max(amountUsd - costUsd, 0)
costUsd = max(costUsd - amountUsd, 0)
realizedPnlUsd += excess
```

Quantity does not change. After the position closes the whole amount is realized. Interest and dividends never change the cost; they are `incomeUsd`.

### Result

```ts
interface PositionResult {
  quantity: string;
  costUsd: string;
  avgCostUsd: string;       // costUsd / quantity, 0 if quantity is 0
  marketValueUsd: string;
  unrealizedPnlUsd: string;
  unrealizedPnlPct: string;
  realizedPnlUsd: string;
  weightPct: string;
  daysHeld: string;
}
```

- `unrealizedPnlUsd = marketValueUsd - costUsd`.
- `unrealizedPnlPct = costUsd === 0 ? 0 : unrealizedPnlUsd / costUsd × 100`.
- `weightPct = marketValueUsd / totalValueUsd × 100`, where `totalValueUsd` includes cash.

## Portfolio aggregation

`computePortfolio` runs CPP for every position before resolving any quote.

- **Closed or empty positions**: when CPP returns `quantity === 0`, price and FX resolution are skipped entirely. The position is emitted with `marketValueUsd = 0`, `weightPct = 0`, `unrealizedPnlUsd = 0`, `daysHeld = 0`, and its realized P&L preserved. A closed position must not require a price or FX entry.
- **`asOf` upper bound**: every lot must satisfy `lot.date <= asOf`. A lot dated after `asOf` is rejected with `INVALID_DATE` and details `{ lotId, value, asOf }`. Future lots are never silently included.
- **Quote metadata**: for a non-zero position, `price.instrumentId` must equal `instrument.id`, `price.currency` must equal `instrument.currency`, and `price.date <= asOf`; otherwise `INVALID_PRICE` with the offending field, expected value, and actual value. The price itself must be a non-negative decimal.
- **FX metadata**: `fx.platformId` must equal `platform.id` and `fx.date <= asOf`; otherwise `INVALID_FX` with the offending field, expected value, and actual value. `arsPerUsd` must be a positive decimal.
- **Duplicate positions**: a repeated `(instrumentId, platformId)` pair is rejected with `DUPLICATE_POSITION` before any valuation.
- **Cash**: `cashUsd` is required and must be a non-negative decimal. `totalValueUsd` includes cash; `investedValueUsd = totalValueUsd - cashUsd` excludes it. `cashWeightPct = totalValueUsd > 0 ? cashUsd / totalValueUsd × 100 : 0`. P&L is investment-only: `totalPnlUsd = realizedPnlUsd + unrealizedPnlUsd + incomeUsd`, where `incomeUsd` is dividends plus interest (closed positions included); cash balances are not P&L. Payouts dated after `asOf` are rejected like lots.
- **Weights invariant**: position weights are exact ratios against `totalValueUsd` (cash included in the denominator). Because they are division results, they may sum to `99.999...` or `100.000...`; compare `weightsSumPct` with an epsilon of `1e-9`, never with exact equality. A cash-only portfolio has `weightsSumPct = 0`.

## Days held

Use proportional lot consumption, consistent with CPP.

- On buy: add a lot with `remainingQty = quantity`.
- On sell: `scale = (quantity - sellQuantity) / quantity`; multiply every open lot's `remainingQty` by `scale`.
- If `quantity` reaches 0: clear the lot pool.
- `daysHeld = Σ(remainingQty_i × daysBetween(lot.date, asOf)) / Σ(remainingQty_i)`.

`computeDaysHeld` shares the position/currency lot validation used by CPP: all lots must share the same `positionId` and `currency` (`MIXED_LOTS`), but no instrument is required. `asOf` is an upper bound for lot dates; a later lot is rejected with `INVALID_DATE` details `{ lotId, value, asOf }`.

This describes the average holding period of the current pool. A sell does not reset the clock unless the position is fully closed. A future per-lot view can use FIFO for display only.

## TWR

Measured on invested holdings only (D25). Cash and `externalFlows` do not take part.

For each interval between consecutive snapshots `t-1` and `t`:

```text
V(t)    = sum of positions[].valueUsd
buys    = USD cost of buys dated in (t-1, t], fees included
sells   = USD net proceeds of sells dated in (t-1, t], fees deducted, plus every payout dated in it
r(t)    = (V(t) + sells) / (V(t-1) + buys) - 1
gain(t) = (V(t) + sells) - (V(t-1) + buys)
TWR     = Π(1 + r(t)) - 1
```

Rules:

- Buys enter at the start of the interval and sells leave at the end, so the base is never negative. A zero base (nothing held, nothing bought) gives `r = 0`.
- A payout of any kind counts like a sell, also in gains by instrument.
- Lots dated on or before the first snapshot are initial capital: the first point has return 0.
- Snapshots may arrive unsorted; duplicate dates are rejected with `DUPLICATE_SNAPSHOT`.
- `twr` is a decimal fraction (`'0.1'` means 10%); period returns are in percentage points. Values are never rounded.

Example: 10 units at 100, next day 10 more at 100 with an unchanged price: `r = 2000 / (1000 + 1000) - 1 = 0`.

## Snapshots

Build one snapshot per valuation date.

Inputs:

- All lots up to that date.
- Prices for each held instrument on that date; if missing, carry forward the last available close and mark `stale: true`.
- FX per platform for that date; if missing, carry forward the last available rate and mark `stale: true`.

Rules:

- Snapshot values only change when an operation on or before their date changes.
- If a lot dated `D` is added, edited, or deleted, every snapshot with `date >= D` is rebuilt with the prices, FX and cash it already recorded (D25), except that the snapshot of the current valuation date takes the current cash balance (D27). Payouts follow the same rules as lots. Dates never disappear. A missing price falls back to the latest trade price on or before that date, marked stale.
- `buildSnapshot` filters lots dated after the snapshot date: they belong to later snapshots. The filter never mutates the caller's lots or positions.
- A snapshot must record the price source and FX source per position for auditability (`priceSource`, `fxSource`).
- `priceStale` is true when `price.date < snapshot.date`; `fxStale` is true when `fx.date < snapshot.date`. Quotes dated on the snapshot date are fresh. Closed or empty positions use no quote and carry no stale flag or source.
- If a price or FX is missing and there is no prior value, the snapshot is incomplete; flag it, do not write a partial total.

## Rounding

- Decimal.js precision: 28 significant digits.
- No rounding inside the engine.
- Display rounding only: money 2 decimals, percentages 2, FX 2–4, quantities up to 6, unit prices up to 6.
- `ROUND_HALF_UP` for display.
- Zero comparison: `abs(x) < 1e-12`.

## Public API

```ts
interface Engine {
  computePosition(input: {
    instrument: Instrument;
    platform: Platform;
    lots: Lot[];
    price: PriceQuote;
    fx: FxRate;
    asOf: string;
  }): PositionResult;

  computePortfolio(input: {
    positions: Array<{ instrument: Instrument; platform: Platform; lots: Lot[]; payouts?: Payout[] }>;
    prices: Map<string, PriceQuote>;
    fxByPlatform: Map<string, FxRate>;
    cashUsd: string;
    asOf: string;
  }): {
    positions: PositionResult[];
    totalValueUsd: string;
    totalCostUsd: string;
    realizedPnlUsd: string;
    unrealizedPnlUsd: string;
    incomeUsd: string;
    totalPnlUsd: string;
    investedValueUsd: string;
    cashWeightPct: string;
    weightsSumPct: string;
  };

  computeTWR(snapshots: Snapshot[], trades: Trade[]): {
    twr: string;
    periods: Array<{ from: string; to: string; returnPct: string }>;
  };

  buildSnapshot(input: {
    date: string;
    positions: Array<{ instrument: Instrument; platform: Platform; lots: Lot[] }>;
    prices: Map<string, PriceQuote>;
    fxByPlatform: Map<string, FxRate>;
    cashUsd: string;
    previousSnapshots: Snapshot[];
  }): Snapshot;

  rebuildSnapshots(input: {
    snapshots: Snapshot[];
    fromDate: string;
    positions: Array<{ instrument: Instrument; platform: Platform; lots: Lot[] }>;
    currentPrices?: PriceQuote[];
    fallbackFx?: (date: string, platformId: string) => FxRate | undefined;
    followsGlobalFx?: (platformId: string) => boolean;
    replacedLot?: ReplacedLot;
    current?: { date: string; cashUsd: string }; // that snapshot follows the balance
  }): Snapshot[];
}
```

## Acceptance tests

1. **CPP** — buy 100 @ 10 USD; buy 50 @ 20 USD; sell 30 @ 25 USD.
   - `avgCost = 13.333333...`
   - `realized = 350 USD`
   - `quantity = 120`
   - `cost = 1,600 USD`
2. **Buy fee** — buy 100 @ 10 USD with 1 USD fee → `cost = 1,001`, `avgCost = 10.01`.
3. **Bond VN** — 10,000 VN at 98.5% of par → `nativeValue = 9,850 ARS`; FX 1,570 → `6.273885... USD`.
4. **CEDEAR** — 400 units @ 12.13 USD → `4,852 USD`; ratio ignored.
5. **FCI** — 25 cuotapartes @ 1,234.56 ARS → `30,864 ARS`; FX 1,570 → `19.658598... USD`.
6. **Per-platform FX** — 1,000 ARS at BULL 1,564.31 → `0.639259... USD`; at IOL 1,570.65 → `0.6366790819... USD`.
7. **TWR** — `V0=1,000`, buy of `500`, `V1=1,650` → `10%`.
8. **Oversell** — sell 10 when holding 5 → typed error, no state mutation.
9. **Weights** — positions 600 and 400 → `60%` and `40%`; sum `100%`.
10. **Days held** — buy 100 on 2026-01-01, buy 100 on 2026-07-01, asOf 2026-12-31 → `273.5` days.
11. **Full close and reopen** — sell everything, then buy again; days held resets to the new lot.
12. **No float drift** — `0.1 + 0.2` style cases produce exact decimal strings.

## Error model

Use typed errors, not silent fallbacks:

- `INVALID_DECIMAL`
- `INVALID_QUANTITY`
- `INVALID_PRICE`
- `INVALID_FX`
- `INVALID_FEE`
- `INVALID_CURRENCY`
- `INVALID_DATE`
- `INVALID_SIDE`
- `INVALID_QUOTE_BASIS`
- `OVERSELL`
- `NEGATIVE_COST`
- `MIXED_LOTS`
- `DUPLICATE_POSITION`
- `DUPLICATE_SNAPSHOT`
- `INVALID_SNAPSHOT_ORDER`
- `MISSING_PRICE`
- `MISSING_FX`
- `INCOMPLETE_SNAPSHOT`

Error details include `field` and `value` when useful (for example the offending lot field).

The UI must translate these into actionable messages.
