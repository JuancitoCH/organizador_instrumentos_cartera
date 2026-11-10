import Decimal from 'decimal.js';
import { assertIsoDate, compareLotDates } from './dates';
import { D, parseDecimal } from './decimal';
import { EngineError } from './errors';
import type { ExternalFlow, Snapshot } from './types';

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

const ONE_HUNDRED = D('100');

/**
 * Chains time-weighted returns across snapshots.
 *
 * Convention: external flows occur at the start of the day. For the interval
 * `(prev, curr]` every flow dated after `prev.date` and on or before
 * `curr.date` is added to the adjusted starting value:
 *
 * ```text
 * V_start_adj = V(prev) + sum(flows in (prev, curr])
 * r = V(curr) / V_start_adj - 1
 * TWR = product(1 + r) - 1
 * ```
 *
 * A flow dated on or before the first snapshot is initial capital and is
 * already reflected in that snapshot's value, so it is ignored. A flow dated
 * on a day without a snapshot belongs to the next snapshot interval.
 *
 * Duplicate snapshot dates are rejected because the chain would be ambiguous.
 * `twr` is a decimal fraction; `periods[].returnPct` is in percentage points.
 * Values are returned as decimal strings and never rounded.
 */
export function computeTWR(snapshots: Snapshot[], flows: ExternalFlow[]): TwrResult {
  const ordered = [...snapshots].sort(compareLotDates);

  for (const [index, snapshot] of ordered.entries()) {
    assertIsoDate(snapshot.date, 'snapshot.date');
    parseDecimal(snapshot.totalValueUsd, 'INVALID_DECIMAL', 'snapshot.totalValueUsd');

    const previous = ordered[index - 1];
    if (previous !== undefined && previous.date === snapshot.date) {
      throw new EngineError('DUPLICATE_SNAPSHOT', `Duplicate snapshot date: ${snapshot.date}.`, {
        field: 'snapshot.date',
        date: snapshot.date,
      });
    }
  }

  for (const flow of flows) {
    assertIsoDate(flow.date, 'flow.date', { flowId: flow.id });
    parseDecimal(flow.amountUsd, 'INVALID_DECIMAL', 'flow.amountUsd');
  }

  const first = ordered[0];
  if (first === undefined || ordered.length < 2) {
    return { twr: '0', periods: [] };
  }

  const periods: TwrPeriod[] = [];
  let cumulative = D('1');
  let previous = first;

  for (const current of ordered.slice(1)) {
    const startValueUsd = D(previous.totalValueUsd);
    const intervalFlows = sumFlowsInInterval(flows, previous.date, current.date);
    const adjustedStartUsd = startValueUsd.plus(intervalFlows);

    if (adjustedStartUsd.lte(0)) {
      throw new EngineError(
        'INVALID_TWR_BASE',
        `TWR base must be positive between ${previous.date} and ${current.date}.`,
        {
          field: 'snapshot.totalValueUsd',
          from: previous.date,
          to: current.date,
          startValueUsd: startValueUsd.toString(),
          flowsUsd: intervalFlows.toString(),
          adjustedStartUsd: adjustedStartUsd.toString(),
        },
      );
    }

    const periodReturn = D(current.totalValueUsd).dividedBy(adjustedStartUsd).minus(1);

    periods.push({
      from: previous.date,
      to: current.date,
      returnPct: periodReturn.times(ONE_HUNDRED).toString(),
    });

    cumulative = cumulative.times(periodReturn.plus(1));
    previous = current;
  }

  return { twr: cumulative.minus(1).toString(), periods };
}

function sumFlowsInInterval(flows: ExternalFlow[], from: string, to: string): Decimal {
  let total = D('0');

  for (const flow of flows) {
    if (flow.date > from && flow.date <= to) {
      total = total.plus(D(flow.amountUsd));
    }
  }

  return total;
}
