import { beforeAll, describe, expect, it } from 'vitest';
import {
  Decimal,
  LedgerError,
  createGoal,
  createRecurringRule,
  goalProgress,
  listGoals,
  recordTransaction,
  runRecurring,
  setOpeningBalance,
  updateGoal,
} from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
const d = (s: string) => new Decimal(s);
const base = { name: 'Mục tiêu', metric: 'net_worth' as const, target: d('1000000000'), currency: 'VND', dueOn: '2027-06-30' };

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  await setOpeningBalance(db.sql, { accountId: fx.acc('personal', 'Tài sản:Tiền:Techcombank').id, amount: d('400000000'), asOf: '2026-11-30' });
});

async function invalid(p: Promise<unknown>, text?: string) {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(LedgerError);
  expect((e as LedgerError).code).toBe('invalid_input');
  if (text) expect((e as LedgerError).message).toContain(text);
}

describe('goal CRUD', () => {
  it('creates, lists, updates and archives', async () => {
    const id = await createGoal(db.sql, base);
    const [g] = (await listGoals(db.sql)).filter((x) => x.id === id);
    expect(g).toMatchObject({ name: 'Mục tiêu', metric: 'net_worth', currency: 'VND', dueOn: '2027-06-30', archived: false });
    expect(g?.target.toFixed()).toBe('1000000000');

    await updateGoal(db.sql, id, { name: 'Đổi tên', target: d('2000000000'), dueOn: '2027-12-31' });
    const [u] = (await listGoals(db.sql)).filter((x) => x.id === id);
    expect(u).toMatchObject({ name: 'Đổi tên', dueOn: '2027-12-31' });
    expect(u?.target.toFixed()).toBe('2000000000');

    await updateGoal(db.sql, id, { archived: true });
    expect((await listGoals(db.sql)).some((x) => x.id === id)).toBe(false);
    expect((await listGoals(db.sql, { archived: true })).some((x) => x.id === id)).toBe(true);
  });

  it('rejects net_take_home until phase 2b', async () => {
    await invalid(createGoal(db.sql, { ...base, metric: 'net_take_home' }), 'giai đoạn 2b');
  });

  it('validates currency, target and the savings_rate cap before touching the DB', async () => {
    await invalid(createGoal(db.sql, { ...base, metric: 'savings_rate', target: d('0.3'), currency: 'VND' }));
    await invalid(createGoal(db.sql, { ...base, currency: null }));
    await invalid(createGoal(db.sql, { ...base, target: d('-1') }));
    await invalid(createGoal(db.sql, { ...base, metric: 'savings_rate', target: d('1.5'), currency: null }));
    // a closed pool proves nothing reached the DB: validation throws first
    const dead = (() => { throw new Error('touched the DB'); }) as never;
    await invalid(createGoal(dead, { ...base, currency: null }));
  });

  it('updateGoal validates the merged goal', async () => {
    const id = await createGoal(db.sql, { ...base, metric: 'savings_rate', target: d('0.3'), currency: null });
    await invalid(updateGoal(db.sql, id, { currency: 'VND' }));
    await invalid(updateGoal(db.sql, id, { target: d('2') }));
    await invalid(updateGoal(db.sql, id, { target: d('-0.1') }));
    await updateGoal(db.sql, id, { archived: true });
  });
});

describe('goalProgress', () => {
  it('a failed forecast keeps current, gap and per-month figures', async () => {
    await invalid(createGoal(db.sql, { ...base, dueOn: '2040-01-01' }), '10 năm');
    const [r] = await db.sql<{ id: number }[]>`
      insert into wm_goals (name, metric, target, currency, due_on) values ('xa', 'net_worth', '1000000000', 'VND', '2040-01-01') returning id`;
    const row = (await goalProgress(db.sql, { today: '2026-12-05' })).find((x) => x.goal.id === r!.id)!;
    expect(row.current?.toFixed()).toBe('400000000');
    expect(row.gap?.toFixed()).toBe('600000000');
    expect(row.perMonth).not.toBeNull();
    expect(row.status).toBe('unknown');
  });

  it('returns one row per live goal with current figures', async () => {
    const before = (await listGoals(db.sql)).length;
    const nw = await createGoal(db.sql, { ...base, name: 'NW' });
    const debt = await createGoal(db.sql, { name: 'Nợ', metric: 'max_debt', target: d('0'), currency: 'VND', dueOn: '2027-06-30' });
    const sr = await createGoal(db.sql, { name: 'Tiết kiệm', metric: 'savings_rate', target: d('0.3'), currency: null, dueOn: '2027-06-30' });
    const archived = await createGoal(db.sql, { ...base, name: 'cũ' });
    await updateGoal(db.sql, archived, { archived: true });

    const rows = await goalProgress(db.sql, { today: '2026-12-05' });
    expect(rows).toHaveLength(before + 3);
    expect(rows.some((r) => r.goal.id === archived)).toBe(false);
    const byId = new Map(rows.map((r) => [r.goal.id, r]));
    const a = byId.get(nw)!;
    expect(a.current?.toFixed()).toBe('400000000');
    expect(a.gap?.toFixed()).toBe('600000000');
    expect(a.monthsLeft).toBe(7);
    expect(['on_track', 'behind']).toContain(a.status);
    const b = byId.get(debt)!;
    expect(b.current?.toFixed()).toBe('0');
    expect(b.status).toBe('reached');
    expect(byId.get(sr)!.status).toBe('unknown'); // no complete month with income in the fixture
  });

  it('savings_rate: current is net over income of the latest complete months', async () => {
    const P = (p: string) => fx.acc('personal', p).id;
    const post = (on: string, debit: number, credit: number, amount: string) =>
      recordTransaction(db.sql, {
        occurredOn: on, description: 'test', source: 'test',
        postings: [{ accountId: debit, amount, commodity: 'VND' }, { accountId: credit, amount: `-${amount}`, commodity: 'VND' }],
      });
    const bank = P('Tài sản:Tiền:Techcombank');
    // December 2026 and January 2027: income 100 million each, groceries 20 million; January also has an
    // auto-posted recurring rent of 10 million, which the savings rate must count (raw basis).
    const income = { id: P('Thu nhập:Lương') };
    const food = P('Chi phí:Ăn uống');
    for (const m of ['2026-12-10', '2027-01-10']) {
      await post(m, bank, income.id, '100000000');
      await post(m, food, bank, '20000000');
    }
    await createRecurringRule(db.sql, { name: 'Tien nha', accountId: bank, counterAccountId: P('Chi phí:Nhà ở và tiện ích'), amount: d('-10000000'), freq: 'monthly', startOn: '2027-01-05', autoPost: true });
    expect(await runRecurring(db.sql, '2027-01-05')).toMatchObject({ posted: 1 });
    const id = await createGoal(db.sql, { name: 'SR', metric: 'savings_rate', target: d('0.5'), currency: null, dueOn: '2027-06-30' });
    const row = (await goalProgress(db.sql, { today: '2027-02-05' })).find((r) => r.goal.id === id)!;
    expect(row.current?.toFixed(3)).toBe('0.750');
    expect(row.perMonth?.toFixed()).toBe('50000000');
    expect(row.status).toBe('reached');
  });
});
