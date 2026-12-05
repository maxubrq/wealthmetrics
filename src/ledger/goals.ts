/**
 * Goals (SPEC "Mục tiêu"): a target, a due date, the gap today and what each month must deliver.
 * `evaluateGoal` is pure; `goalProgress` gathers its inputs (one forecast per distinct due date
 * and currency, reused by every goal that shares them).
 */
import type { Sql, Tx } from '@/src/db/client';
import { todayVN } from '@/src/lib/dates';
import { addDays, addMonths, monthEnds } from './accrual';
import { LedgerError } from './errors';
import { forecast, monthlyHistory, type Forecast, type History } from './forecast';
import { Decimal, toDb } from './money';
import { netWorth } from './net-worth';
import type { IsoDate } from './types';
import { PriceBook } from './valuation';

export type GoalMetric = 'net_worth' | 'savings_rate' | 'max_debt' | 'net_take_home';

export interface Goal {
  id: number;
  name: string;
  metric: GoalMetric;
  target: Decimal;
  /** Null exactly for savings_rate (a ratio). */
  currency: string | null;
  dueOn: IsoDate;
  createdOn: IsoDate;
  archived: boolean;
}

/** The money figures of a savings_rate goal are shown in VND. */
export const SAVINGS_CURRENCY = 'VND';

function validate(g: Pick<Goal, 'metric' | 'target' | 'currency' | 'dueOn'>): void {
  if (g.metric === 'net_take_home') {
    throw new LedgerError('invalid_input', 'mục tiêu thực nhận chỉ bật ở giai đoạn 2b');
  }
  if (g.metric === 'savings_rate' ? g.currency !== null : g.currency === null) {
    throw new LedgerError('invalid_input', g.metric === 'savings_rate' ? 'tỷ lệ tiết kiệm không có đơn vị tiền' : 'thiếu đơn vị tiền của mục tiêu');
  }
  if (g.dueOn > addMonths(todayVN(), 120)) throw new LedgerError('invalid_input', 'kỳ hạn tối đa 10 năm tới');
  if (g.target.isNegative()) throw new LedgerError('invalid_input', 'mức mục tiêu không âm');
  if (g.metric === 'savings_rate' && g.target.gt(1)) throw new LedgerError('invalid_input', 'tỷ lệ tiết kiệm tối đa 100 %');
}

export async function createGoal(sql: Sql, g: Omit<Goal, 'id' | 'createdOn' | 'archived'>): Promise<number> {
  validate(g);
  const [row] = await sql<{ id: number }[]>`
    insert into wm_goals (name, metric, target, currency, due_on)
    values (${g.name.trim()}, ${g.metric}, ${toDb(g.target)}, ${g.currency}, ${g.dueOn}) returning id`;
  return row!.id;
}

export async function updateGoal(
  sql: Sql,
  id: number,
  edit: Partial<Pick<Goal, 'name' | 'target' | 'currency' | 'dueOn' | 'archived'>>,
): Promise<void> {
  const [cur] = await goalRows(sql, id);
  if (!cur) throw new LedgerError('not_found', `không có mục tiêu ${id}`);
  const next = { ...cur, ...edit };
  validate(next);
  await sql`
    update wm_goals set name = ${next.name.trim()}, target = ${toDb(next.target)}, currency = ${next.currency},
                        due_on = ${next.dueOn}, archived = ${next.archived}
    where id = ${id}`;
}

async function goalRows(sql: Tx, id?: number): Promise<Goal[]> {
  const rows = await sql<(Omit<Goal, 'target'> & { target: string })[]>`
    select id, name, metric, target::text as target, currency, due_on::text as "dueOn", created_on::text as "createdOn", archived
    from wm_goals ${id === undefined ? sql`` : sql`where id = ${id}`} order by due_on, id`;
  return rows.map((r) => ({ ...r, target: new Decimal(r.target) }));
}

export async function listGoals(sql: Tx, opts: { archived?: boolean } = {}): Promise<Goal[]> {
  const archived = opts.archived ?? false;
  return (await goalRows(sql)).filter((g) => g.archived === archived);
}

export type GoalStatus = 'reached' | 'overdue' | 'on_track' | 'behind' | 'unknown';

export interface GoalInputs {
  today: IsoDate;
  /** net_worth: net worth today; max_debt: total debt as a positive number; savings_rate: the ratio. */
  current: Decimal | null;
  /** net_worth: the forecast centre at the due date. */
  forecastAtDue: Decimal | null;
  /** savings_rate: projected ratio over the forecast months up to the due date. */
  projectedRate: Decimal | null;
  /** max_debt: expected monthly change of net worth. */
  projectedMonthlyNet: Decimal | null;
  /** savings_rate: average monthly income of the latest complete months (≤ 3). */
  avgIncome: Decimal | null;
}

export interface GoalProgress {
  goal: Goal;
  current: Decimal | null;
  /** target − current (net_worth, savings_rate: in rate units) or current − target (max_debt). */
  gap: Decimal | null;
  monthsLeft: number;
  perMonth: Decimal | null;
  status: GoalStatus;
}

/** Month-ends in (today, dueOn]; at least 1 while the due date is not past; 0 once it is. */
export function monthsLeft(today: IsoDate, dueOn: IsoDate): number {
  if (today > dueOn) return 0;
  return Math.max(1, monthEnds(addDays(today, 1), dueOn).length);
}

export function evaluateGoal(goal: Goal, inputs: GoalInputs): GoalProgress {
  const left = monthsLeft(inputs.today, goal.dueOn);
  const { current } = inputs;
  const perLeft = (x: Decimal) => (left > 0 ? x.div(left) : null);
  const out = (gap: Decimal | null, perMonth: Decimal | null, status: GoalStatus): GoalProgress => ({
    goal, current, gap, monthsLeft: left, perMonth, status,
  });
  const overdue = inputs.today > goal.dueOn;
  if (current === null) return out(null, null, 'unknown');

  switch (goal.metric) {
    case 'savings_rate': {
      const gap = goal.target.minus(current);
      const perMonth = left > 0 && inputs.avgIncome ? goal.target.times(inputs.avgIncome) : null;
      if (current.gte(goal.target)) return out(gap, perMonth, 'reached');
      if (overdue) return out(gap, perMonth, 'overdue');
      if (inputs.projectedRate === null) return out(gap, perMonth, 'unknown');
      return out(gap, perMonth, inputs.projectedRate.gte(goal.target) ? 'on_track' : 'behind');
    }
    case 'max_debt': {
      const gap = current.minus(goal.target);
      const perMonth = perLeft(gap);
      if (gap.lte(0)) return out(gap, perMonth, 'reached');
      if (overdue) return out(gap, null, 'overdue');
      if (inputs.projectedMonthlyNet === null || perMonth === null) return out(gap, perMonth, 'unknown');
      return out(gap, perMonth, inputs.projectedMonthlyNet.gte(perMonth) ? 'on_track' : 'behind');
    }
    default: {
      // net_worth (net_take_home is refused at creation and never evaluated)
      const gap = goal.target.minus(current);
      const perMonth = perLeft(gap);
      if (gap.lte(0)) return out(gap, perMonth, 'reached');
      if (overdue) return out(gap, null, 'overdue');
      if (inputs.forecastAtDue === null) return out(gap, perMonth, 'unknown');
      return out(gap, perMonth, inputs.forecastAtDue.gte(goal.target) ? 'on_track' : 'behind');
    }
  }
}

const sum = (xs: Decimal[]) => xs.reduce((a, x) => a.plus(x), new Decimal(0));

/** Projected savings rate over the forecast months: Σ(income + known + variable) / Σ(income + positive known). */
function projectedRate(fc: Forecast): Decimal | null {
  const num = sum(fc.months.map((m) => m.income.plus(m.known).plus(m.variable)));
  const inflow = sum(fc.months.map((m) => m.income));
  const positive = sum(fc.items.filter((i) => i.netWorth.isPositive() && fc.months.some((m) => m.month.slice(0, 7) === i.on.slice(0, 7))).map((i) => i.netWorth));
  const den = inflow.plus(positive);
  return den.isZero() ? null : num.div(den);
}

function monthlyNet(fc: Forecast): Decimal | null {
  const frac = sum(fc.months.map((m) => m.fraction));
  return frac.isZero() ? null : fc.center.minus(fc.start).div(frac);
}

/** Progress of every live goal at `today`. A goal whose figures cannot be priced comes back `unknown`. */
export async function goalProgress(sql: Tx, opts: { today: IsoDate }): Promise<GoalProgress[]> {
  const { today } = opts;
  const goals = await listGoals(sql);
  const prices = await PriceBook.load(sql, today);
  const forecasts = new Map<string, Promise<Forecast>>();
  const histories = new Map<string, Promise<History>>();
  const forecastFor = (to: IsoDate, display: string) => {
    const k = `${to}|${display}`;
    if (!forecasts.has(k)) forecasts.set(k, forecast(sql, { today, to, display }));
    return forecasts.get(k)!;
  };
  const historyFor = (display: string) => {
    if (!histories.has(display)) histories.set(display, monthlyHistory(sql, { today, display, prices }));
    return histories.get(display)!;
  };

  const out: GoalProgress[] = [];
  for (const goal of goals) {
    const empty: GoalInputs = { today, current: null, forecastAtDue: null, projectedRate: null, projectedMonthlyNet: null, avgIncome: null };
    // The forecast may fail (missing rate, due date beyond the limit) without taking the rest down.
    const tryForecast = async (display: string) => {
      try {
        return await forecastFor(goal.dueOn, display);
      } catch (e) {
        if (e instanceof LedgerError) return null;
        throw e;
      }
    };
    try {
      if (goal.metric === 'savings_rate') {
        // raw basis ("Ròng"): recurring and interest are real income and spending for the rate, unlike the forecast basis
        const last = (await historyFor(SAVINGS_CURRENCY)).raw.slice(-3);
        const income = sum(last.map((m) => m.income));
        const fc = await tryForecast(SAVINGS_CURRENCY);
        out.push(evaluateGoal(goal, {
          ...empty,
          current: income.isZero() ? null : sum(last.map((m) => m.net)).div(income),
          avgIncome: income.isZero() ? null : income.div(last.length),
          projectedRate: fc ? projectedRate(fc) : null,
        }));
      } else {
        const display = goal.currency!;
        const nw = await netWorth(sql, { asOf: today, display, prices });
        const fc = await tryForecast(display);
        out.push(evaluateGoal(goal, {
          ...empty,
          current: goal.metric === 'max_debt' ? nw.liabilities.abs() : nw.netWorth,
          forecastAtDue: fc ? fc.center : null,
          projectedMonthlyNet: fc ? monthlyNet(fc) : null,
        }));
      }
    } catch (e) {
      if (!(e instanceof LedgerError)) throw e;
      out.push(evaluateGoal(goal, empty));
    }
  }
  return out;
}
