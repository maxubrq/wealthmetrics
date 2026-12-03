/**
 * Posted entries are immutable; corrections go through reversals. Two layers, both checked:
 * the runtime role wm_app lacks the privilege (42501), and the triggers refuse even a superuser (WM002).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { getTransaction, postDraft, recordTransaction } from '@/src/ledger';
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

  const attempts = (sql: typeof db.sql) => ({
    'UPDATE posting': () => sql`update wm_postings set amount = 1 where transaction_id = ${id} and line_no = 1`,
    'DELETE posting': () => sql`delete from wm_postings where transaction_id = ${id}`,
    'UPDATE transaction': () => sql`update wm_transactions set description = 'sửa' where id = ${id}`,
    'DELETE transaction': () => sql`delete from wm_transactions where id = ${id}`,
    'TRUNCATE postings': () => sql`truncate wm_postings`,
    'TRUNCATE transactions': () => sql`truncate wm_transactions cascade`,
  });

  it('refuses INSERT of a new posting (wm_app may insert postings; the trigger refuses)', async () => {
    await rejectsWith(
      db.sql`insert into wm_postings (transaction_id, line_no, account_id, amount, commodity)
             values (${id}, 9, ${cash}, 1, 'VND')`,
      'WM002',
    );
  });
  it('wm_app lacks the privilege for every other change', async () => {
    for (const [name, run] of Object.entries(attempts(db.sql))) {
      await rejectsWith(run(), '42501').catch((e: Error) => {
        throw new Error(`${name}: ${e.message}`);
      });
    }
  });
  it('posted → draft reaches no row for wm_app (policy) and is refused for a superuser (trigger)', async () => {
    expect((await db.sql`update wm_transactions set status = 'draft' where id = ${id}`).count).toBe(0);
    await rejectsWith(db.admin`update wm_transactions set status = 'draft' where id = ${id}`, 'WM002');
  });
  it('the triggers refuse them even for a superuser', async () => {
    for (const [name, run] of Object.entries(attempts(db.admin))) {
      await rejectsWith(run(), 'WM002').catch((e: Error) => {
        throw new Error(`${name}: ${e.message}`);
      });
    }
  });
  it('postDraft does not touch it', async () => {
    await rejectsWith(postDraft(db.sql, id), 'not_found');
  });
  it('is unchanged after all of that', async () => {
    const t = await getTransaction(db.sql, id);
    expect(t.status).toBe('posted');
    expect(t.description).toBe('Rút tiền mặt');
    expect(t.postings.map((p) => p.amount.toFixed())).toEqual(['5000000', '-5000000']);
  });
});

describe('drafts', () => {
  it('stay out of balances until posted, and post only once balanced', async () => {
    const { id } = await recordTransaction(db.sql, {
      ...withdrawal('draft', 'nháp lệch'),
      postings: [
        { accountId: cash, amount: '1', commodity: 'VND' },
        { accountId: tcb, amount: '-2', commodity: 'VND' },
      ],
    });
    await rejectsWith(postDraft(db.sql, id), 'unbalanced');
    expect((await getTransaction(db.sql, id)).status).toBe('draft');

    const ok = await recordTransaction(db.sql, withdrawal('draft', 'nháp cân'));
    await postDraft(db.sql, ok.id);
    expect((await getTransaction(db.sql, ok.id)).status).toBe('posted');
  });
});
