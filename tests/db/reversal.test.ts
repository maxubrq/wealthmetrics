import { beforeAll, describe, expect, it } from 'vitest';
import { balances, getTransaction, recordTransaction, reverseTransaction, type BalanceRow } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
  // Some unrelated history so "every account" is not trivially empty.
  await recordTransaction(db.sql, {
    bookId: fx.personal.id,
    occurredOn: '2026-11-01',
    description: 'Lương',
    source: 'test',
    postings: [
      { accountId: fx.acc('personal', 'Tài sản:Tiền:Techcombank').id, amount: '80000000', commodity: 'VND' },
      { accountId: fx.acc('personal', 'Thu nhập:Lương').id, amount: '-80000000', commodity: 'VND' },
    ],
  });
});

const snapshot = async () =>
  (await balances(db.sql, { asOf: '2026-12-31' }))
    .map((b: BalanceRow) => `${b.accountId}|${b.commodity}|${b.amount.toFixed()}`)
    .sort();

const mistake = () => ({
  bookId: fx.personal.id,
  occurredOn: '2026-11-30',
  description: 'Ăn trưa (ghi nhầm tài khoản)',
  source: 'test',
  postings: [
    { accountId: fx.acc('personal', 'Chi phí:Ăn uống').id, amount: '120000', commodity: 'VND' },
    { accountId: fx.acc('personal', 'Tài sản:Tiền:MoMo').id, amount: '-120000', commodity: 'VND' },
  ],
});

describe('reversal', () => {
  it('reversing once restores the balances before the entry', async () => {
    const before = await snapshot();
    const { id } = await recordTransaction(db.sql, mistake());
    expect(await snapshot()).not.toEqual(before);
    const r = await reverseTransaction(db.sql, id);
    expect(r.created).toBe(true);
    expect(await snapshot()).toEqual(before);

    const rev = await getTransaction(db.sql, r.id);
    expect(rev.reversesId).toBe(id);
    expect(rev.occurredOn).toBe('2026-11-30');
    expect(rev.postings.map((p) => p.amount.toFixed())).toEqual(['-120000', '120000']);
    expect((await getTransaction(db.sql, id)).reversedById).toBe(r.id);
  });

  it('reversing twice (the reversal itself) returns to the state right after the original', async () => {
    const { id } = await recordTransaction(db.sql, { ...mistake(), description: 'đảo hai lần' });
    const afterOriginal = await snapshot();
    const r1 = await reverseTransaction(db.sql, id);
    expect(await snapshot()).not.toEqual(afterOriginal);
    const r2 = await reverseTransaction(db.sql, r1.id);
    expect(await snapshot()).toEqual(afterOriginal);
    expect((await getTransaction(db.sql, r2.id)).reversesId).toBe(r1.id);
  });

  it('reversing the same entry again returns the existing reversal; the database refuses a second one', async () => {
    const { id } = await recordTransaction(db.sql, { ...mistake(), description: 'đảo lặp' });
    const a = await reverseTransaction(db.sql, id);
    const b = await reverseTransaction(db.sql, id);
    expect(b).toEqual({ id: a.id, created: false });
    await rejectsWith(
      db.sql`insert into wm_transactions (book_id, occurred_on, description, source, reverses_id)
             values (${fx.personal.id}, '2026-12-01', 'đảo lần hai', 'raw', ${id})`,
      '23505',
    );
  });

  it('refuses reversing a draft', async () => {
    const { id } = await recordTransaction(db.sql, { ...mistake(), status: 'draft' });
    await rejectsWith(reverseTransaction(db.sql, id), 'invalid_input');
    await rejectsWith(
      db.sql`insert into wm_transactions (book_id, occurred_on, description, source, reverses_id)
             values (${fx.personal.id}, '2026-12-01', 'đảo nháp', 'raw', ${id})`,
      'WM002',
    );
  });
});
