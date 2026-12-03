/** Posted entries are immutable; drafts are not. Corrections go through reversals. */
import { beforeAll, describe, expect, it } from 'vitest';
import { deleteDraft, getTransaction, postDraft, recordTransaction, updateDraft } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let cash: number;
let tcb: number;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
});

const withdrawal = (status: 'draft' | 'posted', description = 'Rút tiền mặt') => ({
  bookId: fx.personal.id,
  occurredOn: '2026-12-01',
  description,
  source: 'test',
  status,
  postings: [
    { accountId: cash, amount: '5000000', commodity: 'VND' },
    { accountId: tcb, amount: '-5000000', commodity: 'VND' },
  ],
});

describe('posted entries are immutable', () => {
  let id: number;
  beforeAll(async () => {
    id = (await recordTransaction(db.sql, withdrawal('posted'))).id;
  });

  it('refuses UPDATE of a posting', async () => {
    await rejectsWith(db.sql`update wm_postings set amount = 1 where transaction_id = ${id} and line_no = 1`, 'WM002');
  });
  it('refuses DELETE of a posting', async () => {
    await rejectsWith(db.sql`delete from wm_postings where transaction_id = ${id}`, 'WM002');
  });
  it('refuses INSERT of a new posting', async () => {
    await rejectsWith(
      db.sql`insert into wm_postings (transaction_id, line_no, account_id, amount, commodity)
             values (${id}, 9, ${cash}, 1, 'VND')`,
      'WM002',
    );
  });
  it('refuses UPDATE of the transaction, including posted → draft', async () => {
    await rejectsWith(db.sql`update wm_transactions set description = 'sửa' where id = ${id}`, 'WM002');
    await rejectsWith(db.sql`update wm_transactions set status = 'draft' where id = ${id}`, 'WM002');
  });
  it('refuses DELETE of the transaction', async () => {
    await rejectsWith(db.sql`delete from wm_transactions where id = ${id}`, 'WM002');
  });
  it('refuses TRUNCATE', async () => {
    await rejectsWith(db.sql`truncate wm_postings`, 'WM002');
    await rejectsWith(db.sql`truncate wm_transactions cascade`, 'WM002');
  });
  it('refuses the ledger API editing it', async () => {
    await rejectsWith(updateDraft(db.sql, id, withdrawal('draft', 'sửa')), 'immutable');
    await rejectsWith(deleteDraft(db.sql, id), 'immutable');
  });
  it('is unchanged after all of that', async () => {
    const t = await getTransaction(db.sql, id);
    expect(t.status).toBe('posted');
    expect(t.description).toBe('Rút tiền mặt');
    expect(t.postings.map((p) => p.amount.toFixed())).toEqual(['5000000', '-5000000']);
  });
});

describe('drafts are editable', () => {
  it('can be updated, even unbalanced, then posted once balanced', async () => {
    const { id } = await recordTransaction(db.sql, withdrawal('draft', 'nháp'));
    await updateDraft(db.sql, id, {
      ...withdrawal('draft', 'nháp sửa'),
      postings: [
        { accountId: cash, amount: '1', commodity: 'VND' },
        { accountId: tcb, amount: '-2', commodity: 'VND' },
      ],
    });
    await rejectsWith(postDraft(db.sql, id), 'unbalanced');
    expect((await getTransaction(db.sql, id)).status).toBe('draft');
    await updateDraft(db.sql, id, withdrawal('draft', 'nháp sửa lần 2'));
    await postDraft(db.sql, id);
    const t = await getTransaction(db.sql, id);
    expect(t.status).toBe('posted');
    expect(t.description).toBe('nháp sửa lần 2');
  });
  it('can be deleted', async () => {
    const { id } = await recordTransaction(db.sql, withdrawal('draft', 'nháp xoá'));
    await deleteDraft(db.sql, id);
    await rejectsWith(getTransaction(db.sql, id), 'not_found');
  });
});
