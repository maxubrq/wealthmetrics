import { beforeAll, describe, expect, it } from 'vitest';
import {
  createAccount,
  createDeposit,
  createLoan,
  createRecurringRule,
  Decimal,
  depositYield,
  PriceBook,
  recordDepositInterest,
  setOpeningBalance,
} from '@/src/ledger';
import { knownItems, type KnownItem } from '@/src/ledger/forecast/known';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
const d = (s: string) => new Decimal(s);
const TODAY = '2026-12-05';
const TO = '2027-03-31';

let all: KnownItem[];
let missing: string[];
const rows = (refId: number, source: KnownItem['source']) =>
  all.filter((i) => i.refId === refId && i.source === source).map((i) => [i.on, i.label, i.amount.toFixed(), i.netWorth.toFixed()]);

const ids: Record<string, number> = {};

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  await setOpeningBalance(db.sql, { accountId: tcb, amount: d('1000000000'), asOf: '2025-12-31' });

  const dep = (name: string, rollover: 'none' | 'principal' | 'principal_interest') =>
    createDeposit(db.sql, {
      name, currency: 'VND', principal: d('100000000'), rate: d('0.06'), openedOn: '2026-11-30', maturesOn: '2027-02-28',
      rollover, payoutAccountId: tcb, funding: { accountId: tcb },
    }).then((r) => r.depositId);
  ids.none = await dep('Sổ TK None', 'none');
  ids.pi = await dep('Sổ TK PI', 'principal_interest');
  ids.p = await dep('Sổ TK P', 'principal');

  // Manual deposit: 50.000.000 + 450.000 net interest received on 30/11 = 50.450.000.
  const m = await createDeposit(db.sql, {
    name: 'Sổ linh hoạt', currency: 'VND', principal: d('50000000'), openedOn: '2026-11-01', interestMode: 'manual',
    payoutAccountId: tcb, funding: 'opening',
  });
  await recordDepositInterest(db.sql, { depositId: m.depositId, onDate: '2026-11-30', gross: d('500000'), tax: d('50000'), idempotencyKey: 'n1' });
  ids.manual = m.depositId;
  ids.manualAcc = m.accountId;
  const fresh = await createDeposit(db.sql, {
    name: 'Sổ chưa lãi', currency: 'VND', principal: d('10000000'), openedOn: '2026-11-01', interestMode: 'manual',
    payoutAccountId: tcb, funding: 'opening',
  });
  ids.fresh = fresh.depositId;

  const loan = await createLoan(db.sql, {
    counterparty: 'Anh B', currency: 'VND', principal: d('50000000'), rate: d('0.12'), disbursedOn: '2026-10-31',
    repayment: 'bullet', count: 1, periodMonths: 3, from: { accountId: tcb },
  });
  ids.loan = loan.loanId;

  const card = await createAccount(db.sql, { parentId: fx.acc('personal', 'Nợ:Thẻ tín dụng').id, name: 'Thẻ ABC', currency: 'VND' });
  ids.netflix = await createRecurringRule(db.sql, {
    name: 'Netflix', accountId: tcb, counterAccountId: fx.acc('personal', 'Chi phí:Subscription và dịch vụ số').id,
    amount: d('-260000'), freq: 'monthly', startOn: '2026-09-15',
  });
  ids.card = await createRecurringRule(db.sql, {
    name: 'Trả thẻ ABC', accountId: tcb, counterAccountId: card.id, amount: d('-5000000'), freq: 'monthly', startOn: '2026-09-20',
  });

  const prices = await PriceBook.load(db.sql, TODAY);
  const r = await knownItems(db.sql, { today: TODAY, to: TO, display: 'VND', prices });
  all = r.items;
  missing = r.missingRates;
});

describe('known scheduled items', () => {
  it('recurring: income/expense counter counts, asset/liability counter is 0', () => {
    expect(rows(ids.netflix as number, 'recurring').map((r) => [r[0], r[3]])).toEqual([
      ['2026-12-15', '-260000'], ['2027-01-15', '-260000'], ['2027-02-15', '-260000'], ['2027-03-15', '-260000'],
    ]);
    expect(rows(ids.netflix as number, 'recurring')[0]?.[1]).toBe('Netflix');
    const card = rows(ids.card as number, 'recurring');
    expect(card).toHaveLength(4);
    expect(card.every((r) => r[3] === '0')).toBe(true);
  });

  it('deposit, rollover none: month-end interest, stub on maturity, principal at 0, nothing after', () => {
    // 6 % act365 on 100.000.000, opened 30/11, matures 28/02 (90 days): 6.000.000 / 365 per day.
    // Cumulative through 31/12 (to 01/01 = 32 days) = 526.027,4 -> 526.027; through 31/01 (63 days) = 1.035.616,4 -> 1.035.616.
    // 31/12 = 526.027 - 16.438 (30/11, 1 day, booked before today) = 509.589; 31/01 = 1.035.616 - 526.027 = 509.589.
    // Stub to maturity: total 90 days = 1.479.452,05 -> 1.479.452, minus 1.035.616 = 443.836.
    expect(rows(ids.none as number, 'deposit')).toEqual([
      ['2026-12-31', 'Lãi Sổ TK None', '509589', '509589'],
      ['2027-01-31', 'Lãi Sổ TK None', '509589', '509589'],
      ['2027-02-28', 'Lãi Sổ TK None', '443836', '443836'],
      ['2027-02-28', 'Gốc đáo hạn Sổ TK None', '100000000', '0'],
    ]);
  });

  it('deposit, rollover principal_interest: new period on principal + interest at the same rate', () => {
    // Principal 100.000.000 + 1.479.452 = 101.479.452; period 28/02 -> 28/05 (3 months), 6 %.
    // Through 28/02 (1 day): 101.479.452 x 0.06 / 365 = 16.681,55 -> 16.682.
    // Through 31/03 (to 01/04 = 32 days): 533.809,7 -> 533.810; entry = 533.810 - 16.682 = 517.128.
    const r = rows(ids.pi as number, 'deposit');
    expect(r.slice(0, 4).map((x) => x[3])).toEqual(['509589', '509589', '443836', '0']);
    expect(r.slice(4)).toEqual([
      ['2027-02-28', 'Lãi Sổ TK PI (tái tục giả định)', '16682', '16682'],
      ['2027-03-31', 'Lãi Sổ TK PI (tái tục giả định)', '517128', '517128'],
    ]);
  });

  it('deposit, rollover principal: the new period keeps the principal', () => {
    // 100.000.000: 1 day = 16.438,4 -> 16.438; 32 days = 526.027,4 -> 526.027; entry = 509.589.
    const r = rows(ids.p as number, 'deposit');
    expect(r.slice(4)).toEqual([
      ['2027-02-28', 'Lãi Sổ TK P (tái tục giả định)', '16438', '16438'],
      ['2027-03-31', 'Lãi Sổ TK P (tái tục giả định)', '509589', '509589'],
    ]);
  });

  it('bullet loan: one interest line and one principal line on the due date', () => {
    // 50.000.000 x 12 % x 92 / 365 (31/10 -> 31/01) = 1.512.328,77 -> 1.512.329.
    expect(rows(ids.loan as number, 'loan')).toEqual([
      ['2027-01-31', 'Lãi khoản vay Anh B', '1512329', '1512329'],
      ['2027-01-31', 'Gốc khoản vay Anh B', '50000000', '0'],
    ]);
  });

  it('manual deposit: balance x net rate x days of the segment / 365, rounded; no interest yet -> 0', async () => {
    const y = await depositYield(db.sql, ids.manual as number, TODAY);
    expect(y.annualNetRate).not.toBeNull();
    const rate = y.annualNetRate as Decimal;
    // Balance 50.450.000; 06/12..31/12 is 26 days.
    const expect12 = d('50450000').times(rate).times(26).div(365).toDecimalPlaces(0).toFixed();
    const r = rows(ids.manual as number, 'deposit');
    expect(r.map((x) => x[0])).toEqual(['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31']);
    expect(r[0]?.[3]).toBe(expect12);
    expect(r[1]?.[3]).toBe(d('50450000').times(rate).times(31).div(365).toDecimalPlaces(0).toFixed());

    const fresh = rows(ids.fresh as number, 'deposit');
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.[1]).toContain('chưa ghi lãi');
    expect(fresh[0]?.[3]).toBe('0');
  });

  it('principal lines net to zero, and items are sorted by date then source', () => {
    const principal = all.filter((i) => /^Gốc/.test(i.label));
    expect(principal.length).toBeGreaterThan(0);
    expect(Decimal.sum(...principal.map((i) => i.netWorth)).toFixed()).toBe('0');
    const keys = all.map((i) => `${i.on}|${i.source}`);
    expect(keys).toEqual([...keys].sort());
    expect(all.every((i) => i.on > TODAY && i.on <= TO)).toBe(true);
  });

  it('a commodity without a rate to the display currency is left out and reported once', async () => {
    const prices = await PriceBook.load(db.sql, TODAY);
    const r = await knownItems(db.sql, { today: TODAY, to: TO, display: 'EUR', prices });
    expect(r.items).toEqual([]);
    expect(r.missingRates).toEqual(['VND']);
    expect(missing).toEqual([]);
  });
});
