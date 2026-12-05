/**
 * Known scheduled items for the forecast (SPEC "Dự báo 31/12"): recurring rules, deposit and bond
 * interest, loan instalments. Only what changes net worth counts: transfers between assets and
 * liabilities, deposit maturities and loan principal are listed with netWorth 0. Interest comes
 * from the same helpers the cron books with, so the forecast equals what will be booked.
 */
import type { Tx } from '@/src/db/client';
import { accrualPoints, addDays, addMonths, days, wholeMonths } from '../accrual';
import { bondAccrued, bondPositions, bondTerms, couponPeriods, holdingOf, quantityAt } from '../bonds';
import { depositAccruals, depositPeriods, depositYield, listDeposits, settlement, type Deposit } from '../deposits';
import { dueDates, listRecurringRules } from '../inbox';
import { installmentsOf, listLoans } from '../loans';
import { Decimal, dec } from '../money';
import type { IsoDate } from '../types';
import type { PriceBook } from '../valuation';
import { segments } from './model';

export type KnownSource = 'recurring' | 'deposit' | 'bond' | 'loan';

export interface KnownItem {
  on: IsoDate;
  source: KnownSource;
  refId: number;
  label: string;
  /** In the commodity of the item. */
  amount: Decimal;
  commodity: string;
  /** In the display currency; 0 when the item only moves value between assets and liabilities. */
  netWorth: Decimal;
}

type Raw = Omit<KnownItem, 'netWorth'> & { netWorth: boolean };

/** Next period of a deposit that rolls over: same rate and term, principal per its rollover. */
function rolled(d: Deposit): Deposit | null {
  const last = depositPeriods(d).at(-1);
  if (d.rollover === 'none' || !d.maturesOn || !last) return null;
  const months = wholeMonths(d.openedOn, d.maturesOn);
  const next = months ? addMonths(d.maturesOn, months) : addDays(d.maturesOn, days(d.openedOn, d.maturesOn));
  const principal = d.rollover === 'principal_interest' ? d.principal.plus(settlement(d, last).total) : d.principal;
  return { ...d, principal, openedOn: d.maturesOn, maturesOn: next, closedOn: null, closeKind: null };
}

function termDepositItems(d: Deposit, today: IsoDate, to: IsoDate, hypothetical: boolean): Raw[] {
  const out: Raw[] = [];
  const tag = hypothetical ? ' (tái tục giả định)' : '';
  const interestItem = (on: IsoDate, amount: Decimal) => {
    if (on > today && on <= to && !amount.isZero()) out.push({ on, source: 'deposit', refId: d.id, label: `Lãi ${d.name}${tag}`, amount, commodity: d.currency, netWorth: true });
  };
  for (const a of depositAccruals(d, to)) interestItem(a.on, a.amount);
  for (const p of depositPeriods(d)) {
    if (p.end <= today || p.end > to) continue;
    interestItem(p.end, settlement(d, p).rest);
    if (p.final) {
      out.push({ on: p.end, source: 'deposit', refId: d.id, label: `Gốc đáo hạn ${d.name}`, amount: d.principal, commodity: d.currency, netWorth: false });
    }
  }
  return out;
}

async function depositItems(tx: Tx, today: IsoDate, to: IsoDate): Promise<Raw[]> {
  const out: Raw[] = [];
  for (const d of await listDeposits(tx, { open: true })) {
    if (d.interestMode === 'manual') {
      out.push(...(await manualItems(tx, d, today, to)));
      continue;
    }
    let cur: Deposit | null = d;
    for (let first = true; cur && cur.maturesOn; first = false) {
      out.push(...termDepositItems(cur, today, to, !first));
      if (cur.maturesOn > to) break;
      cur = rolled(cur);
    }
  }
  return out;
}

async function manualItems(tx: Tx, d: Deposit, today: IsoDate, to: IsoDate): Promise<Raw[]> {
  const stop = d.maturesOn && d.maturesOn < to ? d.maturesOn : to;
  if (stop <= today) return [];
  const { annualNetRate } = await depositYield(tx, d.id, today);
  const segs = segments(today, stop);
  const base = { source: 'deposit' as const, refId: d.id, commodity: d.currency };
  if (!annualNetRate) {
    const first = segs[0];
    return first ? [{ ...base, on: first.to, label: `Lãi ${d.name} (chưa ghi lãi)`, amount: new Decimal(0), netWorth: false }] : [];
  }
  const [b] = await tx<{ total: string }[]>`
    select coalesce(sum(p.amount), 0)::text as total from wm_postings p join wm_transactions t on t.id = p.transaction_id
    where t.status = 'posted' and p.account_id = ${d.accountId} and t.occurred_on <= ${today}`;
  const balance = dec(b?.total ?? '0');
  return segs.map((s) => {
    const amount = balance.times(annualNetRate).times(days(s.from, s.to) + 1).div(365).toDecimalPlaces(d.decimals);
    return { ...base, on: s.to, label: `Lãi ${d.name}`, amount, netWorth: true };
  });
}

async function bondItems(tx: Tx, today: IsoDate, to: IsoDate): Promise<Raw[]> {
  const out: Raw[] = [];
  for (const pos of await bondPositions(tx)) {
    const h = await holdingOf(tx, pos.accountId, pos.code);
    if (quantityAt(h, today).lte(0)) continue;
    const b = await bondTerms(tx, pos.code);
    // Interest bought with the bond (source 'trade', see tradedInterest in bonds.ts) is not subtracted
    // from the coupon-date stub, because the cron's income line is coupon - (accrued + bought) and the
    // bought part is already a receivable, not income: the stub below is accrued-in-period beyond the
    // last month end, which equals that income line for a bond bought with its interest (tested). It
    // differs only for a bond bought without paying the accrued interest, i.e. a data-entry gap.
    const push = (on: IsoDate, amount: Decimal) => {
      if (on > today && on <= to && !amount.isZero()) out.push({ on, source: 'bond', refId: pos.accountId, label: `Lãi ${pos.code}`, amount, commodity: b.quote, netWorth: true });
    };
    for (const p of couponPeriods(b)) {
      if (p.start > to) break;
      let prev = new Decimal(0);
      for (const l of accrualPoints(p, to)) {
        const cum = bondAccrued(b, p, h, l);
        push(l, cum.minus(prev));
        prev = cum;
      }
      const last = accrualPoints(p, p.end).at(-1);
      const booked = last ? bondAccrued(b, p, h, last) : new Decimal(0);
      push(p.end, bondAccrued(b, p, h, addDays(p.end, -1)).minus(booked));
    }
  }
  return out;
}

async function loanItems(tx: Tx, today: IsoDate, to: IsoDate): Promise<Raw[]> {
  const out: Raw[] = [];
  for (const loan of await listLoans(tx, { open: true })) {
    for (const i of await installmentsOf(tx, loan.id)) {
      if (i.dueOn <= today || i.dueOn > to) continue;
      const base = { on: i.dueOn, source: 'loan' as const, refId: loan.id, commodity: loan.currency };
      if (!i.interest.isZero()) out.push({ ...base, label: `Lãi khoản vay ${loan.counterparty}`, amount: i.interest, netWorth: true });
      if (!i.principal.isZero()) out.push({ ...base, label: `Gốc khoản vay ${loan.counterparty}`, amount: i.principal, netWorth: false });
    }
  }
  return out;
}

async function recurringItems(tx: Tx, today: IsoDate, to: IsoDate): Promise<Raw[]> {
  const types = new Map((await tx<{ id: number; type: string }[]>`select id, type from wm_accounts`).map((a) => [a.id, a.type]));
  const out: Raw[] = [];
  for (const r of await listRecurringRules(tx)) {
    if (!r.enabled) continue;
    const t = types.get(r.counterAccountId);
    // Counter side is −amount in the ledger; net worth moves by the counter's income/expense only.
    const counts = t === 'income' || t === 'expense';
    for (const on of dueDates(r, addDays(today, 1), to)) {
      out.push({ on, source: 'recurring', refId: r.id, label: r.name, amount: dec(r.amount), commodity: r.commodity, netWorth: counts });
    }
  }
  return out;
}

export async function knownItems(
  sql: Tx,
  opts: { today: IsoDate; to: IsoDate; display: string; prices: PriceBook },
): Promise<{ items: KnownItem[]; missingRates: string[] }> {
  const { today, to, display, prices } = opts;
  const raw = [
    ...(await recurringItems(sql, today, to)),
    ...(await depositItems(sql, today, to)),
    ...(await bondItems(sql, today, to)),
    ...(await loanItems(sql, today, to)),
  ];
  const missing = new Set<string>();
  const items: KnownItem[] = [];
  for (const r of raw) {
    const unit = prices.unit(r.commodity, display, today);
    if (!unit) {
      missing.add(r.commodity);
      continue;
    }
    const netWorth = r.netWorth ? r.amount.times(unit.value) : new Decimal(0);
    items.push({ ...r, netWorth });
  }
  items.sort((a, b) => a.on.localeCompare(b.on) || a.source.localeCompare(b.source));
  return { items, missingRates: [...missing].sort() };
}
