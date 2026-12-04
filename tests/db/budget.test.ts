import { beforeAll, describe, expect, it } from 'vitest';
import { budgetReport, createAccount, createRecurringRule, Decimal, recordTransaction, setBudget, setManualRate } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

const P = (path: string) => fx.acc('personal', path).id;
const post = (on: string, debit: number, credit: number, amount: string, commodity = 'VND') =>
  recordTransaction(db.sql, {
    occurredOn: on, description: 'test', source: 'test',
    postings: [{ accountId: debit, amount, commodity }, { accountId: credit, amount: `-${amount}`, commodity }],
  });

describe('budget (SPEC "Ngân sách")', () => {
  it('counts spending in the ten categories only: not tax, loan principal or transfers; loan interest counts', async () => {
    const tcb = P('Tài sản:Tiền:Techcombank');
    const tax = (await createAccount(db.sql, { parentId: P('Chi phí'), name: 'Thuế TNCN', subtype: 'tax' })).id;
    await post('2026-11-03', P('Chi phí:Ăn uống'), tcb, '500000');
    await post('2026-11-10', P('Chi phí:Khác'), tcb, '200000'); // interest on the home loan
    await post('2026-11-10', P('Nợ:Vay:Mua nhà'), tcb, '5000000'); // principal
    await post('2026-11-12', tax, tcb, '1000000');
    await post('2026-11-15', P('Tài sản:Tiền:MoMo'), tcb, '1000000'); // internal transfer
    await post('2026-10-31', P('Chi phí:Ăn uống'), tcb, '999000'); // previous month
    await setBudget(db.sql, { accountId: P('Chi phí:Ăn uống'), month: '2026-11-01', amount: new Decimal('400000') });
    await setBudget(db.sql, { accountId: P('Chi phí:Khác'), month: '2026-11-15', amount: new Decimal('1000000') });

    const r = await budgetReport(db.sql, { month: '2026-11-01', today: '2026-11-15' });
    expect(r.rows).toHaveLength(10);
    const row = (name: string) => r.rows.find((x) => x.account.name === name)!;
    expect(row('Ăn uống').spent.toFixed()).toBe('500000');
    expect(row('Ăn uống').ratio?.toFixed()).toBe('1.25');
    expect(row('Khác').spent.toFixed()).toBe('200000');
    expect(r.totalSpent.toFixed()).toBe('700000');
    expect(r.totalLimit.toFixed()).toBe('1400000');
    expect(r.pace.toFixed(2)).toBe('0.50');
  });

  it('converts USD spending at the rate, reports a missing rate, lists upcoming recurring payments', async () => {
    const shop = P('Chi phí:Mua sắm cá nhân');
    await post('2026-11-20', shop, P('Tài sản:Tiền:VIB USD'), '10', 'USD');
    let r = await budgetReport(db.sql, { month: '2026-11-01', today: '2026-11-20' });
    expect(r.missingRates).toEqual(['USD']);
    await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: '2026-11-01', price: new Decimal('25400') });
    await createRecurringRule(db.sql, {
      name: 'YouTube Premium', accountId: P('Tài sản:Tiền:Techcombank'), counterAccountId: P('Chi phí:Subscription và dịch vụ số'),
      amount: new Decimal('-79000'), freq: 'monthly', startOn: '2026-10-25',
    });
    r = await budgetReport(db.sql, { month: '2026-11-01', today: '2026-11-20' });
    expect(r.missingRates).toEqual([]);
    expect(r.rows.find((x) => x.account.id === shop)?.spent.toFixed()).toBe('254000');
    expect(r.rows.find((x) => x.account.name === 'Subscription và dịch vụ số')?.upcoming).toEqual([
      { name: 'YouTube Premium', dueOn: '2026-11-25', amount: new Decimal('79000') },
    ]);
  });

  it('refuses a budget outside the ten categories', async () => {
    await rejectsWith(setBudget(db.sql, { accountId: P('Tài sản:Tiền:MoMo'), month: '2026-11-01', amount: new Decimal('1') }), 'invalid_input');
  });
});
