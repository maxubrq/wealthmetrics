import { beforeAll, describe, expect, it } from 'vitest';
import { Decimal, listAccounts, reverseTransaction, setOpeningBalance, updateAccount } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

const asOf = '2026-11-30';
const get = async (id: number) => {
  const a = (await listAccounts(db.sql)).find((x) => x.id === id);
  if (!a) throw new Error(`no account ${id}`);
  return a;
};

describe('editing accounts (SPEC: thêm, đổi tên, sửa ngân hàng, ẩn)', () => {
  it('renames and re-assigns the institution of a seeded account, recorded in the audit log', async () => {
    const id = fx.acc('personal', 'Tài sản:Tiền:VIB USD').id;
    const a = await updateAccount(db.sql, id, { name: 'Techcombank USD', institution: 'Techcombank' });
    expect(a).toMatchObject({ name: 'Techcombank USD', institution: 'Techcombank', path: 'Tài sản:Tiền:Techcombank USD' });
    const [log] = await db.sql<{ before: { name: string }; after: { name: string } }[]>`
      select before, after from wm_audit_log
      where table_name = 'wm_accounts' and row_id = ${String(id)} and action = 'UPDATE'
      order by id desc limit 1`;
    expect(log?.before.name).toBe('VIB USD');
    expect(log?.after.name).toBe('Techcombank USD');
  });

  it('renames an account that already has postings', async () => {
    const id = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
    await setOpeningBalance(db.sql, { accountId: id, amount: new Decimal('1000000'), asOf });
    await updateAccount(db.sql, id, { name: 'Techcombank VND' });
    expect((await get(id)).name).toBe('Techcombank VND');
  });

  it('changes the currency only while the account has no postings', async () => {
    const leo = fx.acc('personal', 'Tài sản:Tiền:LeoBank').id;
    await updateAccount(db.sql, leo, { currency: 'USD' });
    expect((await get(leo)).currency).toBe('USD');
    await updateAccount(db.sql, leo, { currency: 'VND' });

    const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id; // has a VND opening (test above)
    await rejectsWith(updateAccount(db.sql, tcb, { currency: 'USD' }), 'invalid_input');
  });

  it('hides and shows again an account with a zero balance', async () => {
    const id = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt USD').id;
    await updateAccount(db.sql, id, { hidden: true });
    expect((await get(id)).hidden).toBe(true);
    await updateAccount(db.sql, id, { hidden: false });
    expect((await get(id)).hidden).toBe(false);
  });

  it('refuses to hide an account holding money, allows it once the balance is back to zero', async () => {
    const id = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    const opening = await setOpeningBalance(db.sql, { accountId: id, amount: new Decimal('250000'), asOf });
    await rejectsWith(updateAccount(db.sql, id, { hidden: true }), 'invalid_input');
    await reverseTransaction(db.sql, opening.id);
    await updateAccount(db.sql, id, { hidden: true });
    expect((await get(id)).hidden).toBe(true);
  });

  it('refuses an empty name, a ":" in the name, a sibling with the same name, and hiding a parent', async () => {
    const id = fx.acc('personal', 'Tài sản:Tiền:VIB VND').id;
    await rejectsWith(updateAccount(db.sql, id, { name: '  ' }), 'invalid_input');
    await rejectsWith(updateAccount(db.sql, id, { name: 'VIB:VND' }), 'invalid_input');
    await rejectsWith(updateAccount(db.sql, id, { name: 'Tiền mặt VND' }), 'invalid_input');
    await rejectsWith(updateAccount(db.sql, fx.acc('personal', 'Tài sản:Tiền').id, { hidden: true }), 'invalid_input');
    await rejectsWith(updateAccount(db.sql, 999999, { name: 'x' }), 'not_found');
  });

  it('wm_app still cannot touch the structural columns', async () => {
    const id = fx.acc('personal', 'Tài sản:Tiền:VIB VND').id;
    await rejectsWith(db.sql`update wm_accounts set type = 'expense' where id = ${id}`, '42501');
    await rejectsWith(db.sql`update wm_accounts set parent_id = null where id = ${id}`, '42501');
    await rejectsWith(db.sql`update wm_accounts set book_id = ${fx.business.id} where id = ${id}`, '42501');
  });
});
