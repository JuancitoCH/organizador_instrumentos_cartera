import Decimal from 'decimal.js';
import { lotAmountsUsd, type CppInstrument } from './cpp';
import { assertIsoDate, compareLotDates } from './dates';
import { D, parseDecimal } from './decimal';
import { EngineError } from './errors';
import { payoutAmountUsd } from './payout';
import type { Instrument, Lot, Payout, Side, Snapshot } from './types';

/** One ledger movement in USD, as seen by the performance calculation. */
export interface Trade {
  date: string;
  instrumentId: string;
  /** Payouts leave the holdings, like sells. */
  side: Side | 'payout';
  /**
   * Buys: cost including fees. Sells: proceeds net of fees, which is negative
   * when the fees exceed the gross amount.
   */
  amountUsd: string;
}

/** Performance of the invested holdings at one snapshot. */
export interface PerformancePoint {
  date: string;
  /** Value of the holdings, cash excluded. */
  valueUsd: string;
  costUsd: string;
  /** Return since the previous snapshot in percentage points. */
  periodReturnPct: string;
  periodGainUsd: string;
  /** Chained return since the first snapshot as a decimal fraction. */
  cumulative: string;
}

/** One chained sub-period between two consecutive snapshots. */
export interface TwrPeriod {
  from: string;
  to: string;
  /** Sub-period return in percentage points (10 means 10%). */
  returnPct: string;
}

export interface TwrResult {
  /** Chained time-weighted return as a decimal fraction (0.1 means 10%). */
  twr: string;
  periods: TwrPeriod[];
}

export interface InstrumentGain {
  instrumentId: string;
  gainUsd: string;
}

interface Movement {
  buys: Decimal;
  sells: Decimal;
}

const ONE_HUNDRED = D('100');

/** Derives the USD trades of every lot and payout, converted as CPP does. */
export function tradesFromPositions(
  positions: ReadonlyArray<{
    instrument: CppInstrument & Pick<Instrument, 'id'>;
    lots: readonly Lot[];
    payouts?: readonly Payout[];
  }>,
): Trade[] {
  const trades: Trade[] = [];

  for (const { instrument, lots, payouts = [] } of positions) {
    for (const lot of lots) {
      const { grossUsd, feeUsd } = lotAmountsUsd(lot, instrument.quoteBasis);
      const amountUsd = lot.side === 'buy' ? grossUsd.plus(feeUsd) : grossUsd.minus(feeUsd);
      trades.push({
        date: lot.date,
        instrumentId: instrument.id,
        side: lot.side,
        amountUsd: amountUsd.toString(),
      });
    }
    for (const payout of payouts) {
      trades.push({
        date: payout.date,
        instrumentId: instrument.id,
        side: 'payout',
        amountUsd: payoutAmountUsd(payout).toString(),
      });
    }
  }

  return trades;
}

/**
 * Time-weighted performance of the invested holdings. Cash is excluded and the
 * flows are the trades themselves. For each interval `(prev, curr]`:
 *
 * ```text
 * base = V(prev) + buys in the interval
 * end  = V(curr) + sells in the interval
 * r    = end / base - 1      (0 when base is 0)
 * gain = end - base
 * cumulative = product(1 + r) - 1
 * ```
 *
 * Payouts count as sells. Buys count at the start of the interval and sells at its end, so the base is
 * never negative. Trades dated on or before the first snapshot are initial
 * capital and are ignored. Duplicate snapshot dates are rejected. Values are
 * decimal strings and never rounded.
 */
export function computePerformance(
  snapshots: readonly Snapshot[],
  trades: readonly Trade[],
): PerformancePoint[] {
  const ordered = [...snapshots].sort(compareLotDates);

  for (const [index, snapshot] of ordered.entries()) {
    assertIsoDate(snapshot.date, 'snapshot.date');

    if (ordered[index - 1]?.date === snapshot.date) {
      throw new EngineError('DUPLICATE_SNAPSHOT', `Duplicate snapshot date: ${snapshot.date}.`, {
        field: 'snapshot.date',
        date: snapshot.date,
      });
    }
  }

  for (const trade of trades) {
    assertIsoDate(trade.date, 'trade.date');
  }
  const pending = [...trades].sort(compareLotDates);

  const points: PerformancePoint[] = [];
  let next = 0;
  let cumulative = D('1');
  let previousValue: Decimal | null = null;

  for (const snapshot of ordered) {
    const value = holdingsValue(snapshot);
    const interval: Trade[] = [];
    let trade = pending[next];
    while (trade !== undefined && trade.date <= snapshot.date) {
      interval.push(trade);
      next += 1;
      trade = pending[next];
    }

    let periodReturn = D('0');
    let gain = D('0');
    if (previousValue !== null) {
      const { buys, sells } = sumMovements(interval);
      const base = previousValue.plus(buys);
      const end = value.plus(sells);
      gain = end.minus(base);
      if (!base.isZero()) {
        periodReturn = end.dividedBy(base).minus(1);
      }
      cumulative = cumulative.times(periodReturn.plus(1));
    }

    points.push({
      date: snapshot.date,
      valueUsd: value.toString(),
      costUsd: snapshot.totalCostUsd,
      periodReturnPct: periodReturn.times(ONE_HUNDRED).toString(),
      periodGainUsd: gain.toString(),
      cumulative: cumulative.minus(1).toString(),
    });
    previousValue = value;
  }

  return points;
}

/** `computePerformance` reduced to the chained return and its sub-periods. */
export function computeTWR(
  snapshots: readonly Snapshot[],
  trades: readonly Trade[],
): TwrResult {
  const points = computePerformance(snapshots, trades);
  const periods = points.slice(1).map((point, index) => ({
    from: points[index]!.date,
    to: point.date,
    returnPct: point.periodReturnPct,
  }));

  return { twr: points[points.length - 1]?.cumulative ?? '0', periods };
}

/**
 * Gain per instrument between two snapshots, across platforms:
 * `(V_end + sells) - (V_start + buys)` over the trades in `(start, end]`.
 *
 * Covers every instrument held at either snapshot or traded in between. The
 * gains add up to the sum of `periodGainUsd` over the same range.
 */
export function computeInstrumentGains(
  start: Snapshot,
  end: Snapshot,
  trades: readonly Trade[],
): InstrumentGain[] {
  if (start.date > end.date) {
    throw new EngineError('INVALID_SNAPSHOT_ORDER', 'start must not be dated after end.', {
      field: 'snapshot.date',
      value: start.date,
      date: end.date,
    });
  }

  const gains = new Map<string, Decimal>();
  const add = (instrumentId: string, amount: Decimal): void => {
    gains.set(instrumentId, (gains.get(instrumentId) ?? D('0')).plus(amount));
  };

  for (const position of start.positions) {
    if (!D(position.quantity).isZero()) {
      add(position.instrumentId, D(position.valueUsd).negated());
    }
  }
  for (const position of end.positions) {
    if (!D(position.quantity).isZero()) {
      add(position.instrumentId, D(position.valueUsd));
    }
  }
  for (const trade of trades) {
    if (trade.date > start.date && trade.date <= end.date) {
      const amount = D(trade.amountUsd);
      add(trade.instrumentId, trade.side === 'buy' ? amount.negated() : amount);
    }
  }

  return [...gains].map(([instrumentId, gain]) => ({
    instrumentId,
    gainUsd: gain.toString(),
  }));
}

function holdingsValue(snapshot: Snapshot): Decimal {
  let total = D('0');

  for (const position of snapshot.positions) {
    total = total.plus(
      parseDecimal(position.valueUsd, 'INVALID_DECIMAL', 'snapshot.positions.valueUsd'),
    );
  }

  return total;
}

function sumMovements(trades: readonly Trade[]): Movement {
  let buys = D('0');
  let sells = D('0');

  for (const trade of trades) {
    const amount = parseDecimal(trade.amountUsd, 'INVALID_DECIMAL', 'trade.amountUsd');
    if (trade.side === 'buy') buys = buys.plus(amount);
    else sells = sells.plus(amount);
  }

  return { buys, sells };
}
