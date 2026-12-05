import { beforeAll, describe, expect, it } from 'vitest';
import { Decimal, LedgerError, quickOptions, recordQuickExpense } from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
const d = (s: string) => new Decimal(s);
const TODAY = '2026-12-05';

beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

async function invalid(p: Promise<unknown>) {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(LedgerError);
  expect((e as LedgerError).code).toBe('invalid_input');
}

describe('quick expense entry', () => {
  it('lists leaf categories in budget order and eligible pay accounts before any use', async () => {
    const o = await quickOptions(db.sql, { today: TODAY });
    const paths = o.categories.map((c) => c.path);
    expect(paths[0]).toBe('Chi phí:Nhà ở và tiện ích');
    expect(paths).toContain('Chi phí:Ăn uống');
    expect(paths.some((p) => p.includes('Dự phòng nợ khó đòi') || p.includes('Phí và thuế đầu tư'))).toBe(false);
    expect(o.categories.every((c) => c.type === 'expense' && !c.isPlaceholder && c.bookId === fx.personal.id)).toBe(true);
    expect(o.payAccounts.length).toBeGreaterThan(0);
    expect(o.payAccounts.every((a) => a.currency !== null && !a.hidden && ['bank', 'cash', 'wallet', 'card'].includes(a.subtype))).toBe(true);
    expect(o.defaultCategoryId).toBe(o.categories[0]?.id);
    expect(o.defaultPayAccountId).toBe(o.payAccounts[0]?.id);
  });

  it('records one posted balanced entry and is idempotent', async () => {
    const cat = fx.acc('personal', 'Chi phí:Ăn uống');
    const pay = fx.acc('personal', 'Tài sản:Tiền:MoMo');
    const input = { amount: d('150000'), categoryAccountId: cat.id, payAccountId: pay.id, occurredOn: '2026-12-04', idempotencyKey: 'q-1' };
    const r = await recordQuickExpense(db.sql, input);
    expect(r.created).toBe(true);
    const again = await recordQuickExpense(db.sql, input);
    expect(again).toEqual({ id: r.id, created: false });

    const txns = await db.sql<{ status: string; source: string; description: string }[]>`
      select status, source, description from wm_transactions where source = 'quick' and idempotency_key = 'q-1'`;
    expect(txns).toEqual([{ status: 'posted', source: 'quick', description: 'Ăn uống' }]);
    const ps = await db.sql<{ accountId: number; amount: string; commodity: string }[]>`
      select account_id as "accountId", amount::text as amount, commodity from wm_postings where transaction_id = ${r.id} order by line_no`;
    expect(ps).toHaveLength(2);
    expect(ps[0]).toMatchObject({ accountId: cat.id, commodity: 'VND' });
    expect(new Decimal(ps[0]!.amount).toFixed()).toBe('150000');
    expect(ps[1]).toMatchObject({ accountId: pay.id, commodity: 'VND' });
    expect(new Decimal(ps[1]!.amount).toFixed()).toBe('-150000');
  });

  it('uses the note as description', async () => {
    const r = await recordQuickExpense(db.sql, {
      amount: d('20000'), categoryAccountId: fx.acc('personal', 'Chi phí:Đi lại').id,
      payAccountId: fx.acc('personal', 'Tài sản:Tiền:MoMo').id, occurredOn: '2026-12-04', note: ' Grab ', idempotencyKey: 'q-note',
    });
    const [t] = await db.sql<{ description: string }[]>`select description from wm_transactions where id = ${r.id}`;
    expect(t?.description).toBe('Grab');
  });

  it('rejects bad input', async () => {
    const cat = fx.acc('personal', 'Chi phí:Ăn uống').id;
    const pay = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    const ok = { amount: d('1000'), categoryAccountId: cat, payAccountId: pay, occurredOn: '2026-12-04', idempotencyKey: 'q-bad' };
    await invalid(recordQuickExpense(db.sql, { ...ok, amount: d('0') }));
    await invalid(recordQuickExpense(db.sql, { ...ok, amount: d('-5') }));
    await invalid(recordQuickExpense(db.sql, { ...ok, idempotencyKey: '  ' }));
    await invalid(recordQuickExpense(db.sql, { ...ok, categoryAccountId: pay }));
    await invalid(recordQuickExpense(db.sql, { ...ok, categoryAccountId: fx.acc('personal', 'Chi phí').id }));
    await invalid(recordQuickExpense(db.sql, { ...ok, payAccountId: fx.acc('personal', 'Tài sản:Tiền').id }));
    await invalid(recordQuickExpense(db.sql, { ...ok, payAccountId: 999999 }));
    await invalid(recordQuickExpense(db.sql, { ...ok, payAccountId: fx.acc('personal', 'Tài sản:Cho vay:Dự phòng').id }));
    await invalid(recordQuickExpense(db.sql, { ...ok, payAccountId: fx.acc('personal', 'Tài sản:Đầu tư:Chứng khoán VN').id }));
    await invalid(recordQuickExpense(db.sql, { ...ok, categoryAccountId: fx.acc('personal', 'Chi phí:Phí và thuế đầu tư:Phí giao dịch').id }));
    await invalid(recordQuickExpense(db.sql, { ...ok, categoryAccountId: fx.acc('personal', 'Chi phí:Phí và thuế đầu tư').id }));
    const bizCat = fx.accounts.find((a) => a.bookId === fx.business.id && a.type === 'expense' && !a.isPlaceholder);
    const bizPay = fx.accounts.find((a) => a.bookId === fx.business.id && a.type === 'asset' && a.currency && !a.isPlaceholder);
    expect(bizCat && bizPay).toBeTruthy();
    await invalid(recordQuickExpense(db.sql, { ...ok, categoryAccountId: bizCat!.id }));
    await invalid(recordQuickExpense(db.sql, { ...ok, payAccountId: bizPay!.id }));
    await invalid(recordQuickExpense(db.sql, { ...ok, occurredOn: '04/12/2026' }));
  });

  it('puts the last used category and pay account first', async () => {
    const cat = fx.acc('personal', 'Chi phí:Ăn uống');
    const pay = fx.acc('personal', 'Tài sản:Tiền:MoMo');
    const o = await quickOptions(db.sql, { today: TODAY });
    expect(o.categories[0]?.id).toBe(cat.id);
    expect(o.payAccounts[0]?.id).toBe(pay.id);
    expect(o.defaultCategoryId).toBe(cat.id);
    expect(o.defaultPayAccountId).toBe(pay.id);
  });

  it('ignores category use older than 90 days', async () => {
    const o = await quickOptions(db.sql, { today: '2027-06-01' });
    expect(o.categories[0]?.path).toBe('Chi phí:Nhà ở và tiện ích');
  });
});
