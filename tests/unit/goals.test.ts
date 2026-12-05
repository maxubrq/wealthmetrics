import { describe, expect, it } from 'vitest';
import { Decimal, evaluateGoal, monthsLeft, type Goal, type GoalInputs } from '@/src/ledger';

const d = (s: string) => new Decimal(s);
const goal = (o: Partial<Goal>): Goal => ({
  id: 1, name: 'g', metric: 'net_worth', target: d('1000000000'), currency: 'VND',
  dueOn: '2027-05-31', createdOn: '2026-01-01', archived: false, ...o,
});
const inputs = (o: Partial<GoalInputs>): GoalInputs => ({
  today: '2026-12-05', current: null, forecastAtDue: null, projectedRate: null, projectedMonthlyNet: null, avgIncome: null, ...o,
});

describe('monthsLeft', () => {
  it('counts month-ends in (today, dueOn]', () => {
    expect(monthsLeft('2026-12-05', '2027-06-30')).toBe(7);
    expect(monthsLeft('2026-12-05', '2027-05-31')).toBe(6);
  });
  it('is at least 1 while the due date is still ahead', () => {
    expect(monthsLeft('2026-12-05', '2026-12-20')).toBe(1);
  });
  it('is 0 once overdue', () => {
    expect(monthsLeft('2026-12-05', '2026-12-04')).toBe(0);
  });
  it('a month-end today does not count itself', () => {
    expect(monthsLeft('2026-12-31', '2027-01-31')).toBe(1);
  });
});

describe('evaluateGoal net_worth', () => {
  it('gap 600 million over 6 months is 100 million a month, on track when the forecast reaches it', () => {
    const p = evaluateGoal(goal({}), inputs({ current: d('400000000'), forecastAtDue: d('1000000000') }));
    expect(p.gap?.toFixed()).toBe('600000000');
    expect(p.monthsLeft).toBe(6);
    expect(p.perMonth?.toFixed()).toBe('100000000');
    expect(p.status).toBe('on_track');
  });
  it('behind when the forecast falls short', () => {
    const p = evaluateGoal(goal({}), inputs({ current: d('400000000'), forecastAtDue: d('999999999') }));
    expect(p.status).toBe('behind');
  });
  it('reached: gap is not positive', () => {
    const p = evaluateGoal(goal({}), inputs({ current: d('1200000000'), forecastAtDue: d('0') }));
    expect(p.status).toBe('reached');
    expect(p.gap?.toFixed()).toBe('-200000000');
  });
  it('overdue and not reached: monthsLeft 0, no per-month figure', () => {
    const p = evaluateGoal(goal({ dueOn: '2026-12-04' }), inputs({ current: d('400000000'), forecastAtDue: d('400000000') }));
    expect(p.status).toBe('overdue');
    expect(p.monthsLeft).toBe(0);
    expect(p.perMonth).toBeNull();
  });
  it('reached beats overdue', () => {
    const p = evaluateGoal(goal({ dueOn: '2026-12-04' }), inputs({ current: d('1000000000') }));
    expect(p.status).toBe('reached');
  });
});

describe('evaluateGoal savings_rate', () => {
  const sr = (o: Partial<Goal> = {}) => goal({ metric: 'savings_rate', target: d('0.3'), currency: null, ...o });
  it('no income in the history is unknown', () => {
    const p = evaluateGoal(sr(), inputs({ current: null, projectedRate: d('0.5') }));
    expect(p.status).toBe('unknown');
    expect(p.gap).toBeNull();
    expect(p.perMonth).toBeNull();
  });
  it('gap in rate units, per month is target times the average income', () => {
    const p = evaluateGoal(sr(), inputs({ current: d('0.2'), avgIncome: d('100000000'), projectedRate: d('0.3') }));
    expect(p.gap?.toFixed()).toBe('0.1');
    expect(p.perMonth?.toFixed()).toBe('30000000');
    expect(p.status).toBe('on_track');
  });
  it('behind when the projected rate is under the target', () => {
    const p = evaluateGoal(sr(), inputs({ current: d('0.2'), avgIncome: d('100000000'), projectedRate: d('0.29') }));
    expect(p.status).toBe('behind');
  });
  it('overdue: no per-month figure', () => {
    const p = evaluateGoal(sr({ dueOn: '2026-12-04' }), inputs({ current: d('0.2'), avgIncome: d('100000000'), projectedRate: d('0.5') }));
    expect(p.status).toBe('overdue');
    expect(p.monthsLeft).toBe(0);
    expect(p.perMonth).toBeNull();
  });
  it('unknown when nothing can be projected, reached still wins', () => {
    expect(evaluateGoal(sr(), inputs({ current: d('0.2'), projectedRate: null })).status).toBe('unknown');
    expect(evaluateGoal(sr(), inputs({ current: d('0.35'), projectedRate: null })).status).toBe('reached');
  });
});

describe('evaluateGoal max_debt', () => {
  const md = (o: Partial<Goal> = {}) => goal({ metric: 'max_debt', target: d('200000000'), ...o });
  it('already under the cap is reached', () => {
    const p = evaluateGoal(md(), inputs({ current: d('150000000') }));
    expect(p.status).toBe('reached');
    expect(p.gap?.toFixed()).toBe('-50000000');
  });
  it('needs gap / monthsLeft a month; on track when the projected net covers it', () => {
    const base = { current: d('800000000') }; // gap 600 million over 6 months = 100 million
    const ok = evaluateGoal(md(), inputs({ ...base, projectedMonthlyNet: d('100000000') }));
    expect(ok.perMonth?.toFixed()).toBe('100000000');
    expect(ok.status).toBe('on_track');
    expect(evaluateGoal(md(), inputs({ ...base, projectedMonthlyNet: d('99999999') })).status).toBe('behind');
  });
  it('unknown without a projection', () => {
    expect(evaluateGoal(md(), inputs({ current: d('800000000') })).status).toBe('unknown');
  });
});
