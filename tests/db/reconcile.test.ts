import { beforeAll, describe, expect, it } from 'vitest';
import { Decimal, addBalanceAssertion, reconcile, recordTransaction, setOpeningBalance } from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

describe('reconciliation against statement balances', () => {
  it('matched, mismatched and missing statements', async () => {
    const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
    const vib = fx.acc('personal', 'Tài sản:Tiền:VIB VND').id;
    await setOpeningBalance(db.sql, { accountId: tcb, amount: new Decimal('412380500'), asOf: '2026-11-30' });
    await setOpeningBalance(db.sql, { accountId: vib, amount: new Decimal('187670000'), asOf: '2026-11-30' });
    // After the statement date: must not count against the 02/12 statement.
    await recordTransaction(db.sql, {
      bookId: fx.personal.id,
      occurredOn: '2026-12-03',
      description: 'Đi chợ',
      source: 'test',
      postings: [
        { accountId: vib, amount: '-500000', commodity: 'VND' },
        { accountId: fx.acc('personal', 'Chi phí:Ăn uống').id, amount: '500000', commodity: 'VND' },
      ],
    });

    await addBalanceAssertion(db.sql, { accountId: tcb, onDate: '2026-12-02', amount: new Decimal('412380500') });
    await addBalanceAssertion(db.sql, { accountId: vib, onDate: '2026-12-02', amount: new Decimal('186420000') });

    const rows = await reconcile(db.sql, { asOf: '2026-12-03', bookId: fx.personal.id });
    const byId = (id: number) => rows.find((r) => r.account.id === id);

    expect(byId(tcb)?.status).toBe('matched');
    expect(byId(tcb)?.statement?.diff.toFixed()).toBe('0');

    const v = byId(vib);
    expect(v?.status).toBe('mismatch');
    expect(v?.statement?.ledgerAtDate.toFixed()).toBe('187670000');
    expect(v?.statement?.diff.toFixed()).toBe('-1250000');
    expect(v?.ledger.toFixed()).toBe('187170000');

    expect(byId(fx.acc('personal', 'Tài sản:Tiền:MoMo').id)?.status).toBe('none');
    // Only real accounts are listed: no income, expense, equity or investment accounts.
    expect(rows.every((r) => ['bank', 'cash', 'card', 'wallet', 'deposit', 'loan'].includes(r.account.subtype))).toBe(true);
    expect(rows.some((r) => r.account.path === 'Tài sản:Cho vay:Dự phòng')).toBe(false);
  });

  it('a newer statement replaces the older one; re-entering a day overwrites it', async () => {
    const momo = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    await setOpeningBalance(db.sql, { accountId: momo, amount: new Decimal('1236300'), asOf: '2026-11-30' });
    await addBalanceAssertion(db.sql, { accountId: momo, onDate: '2026-12-01', amount: new Decimal('1') });
    await addBalanceAssertion(db.sql, { accountId: momo, onDate: '2026-12-01', amount: new Decimal('1236300') });
    let r = (await reconcile(db.sql, { asOf: '2026-12-03' })).find((x) => x.account.id === momo);
    expect(r?.status).toBe('matched');
    await addBalanceAssertion(db.sql, { accountId: momo, onDate: '2026-12-02', amount: new Decimal('1000000') });
    r = (await reconcile(db.sql, { asOf: '2026-12-03' })).find((x) => x.account.id === momo);
    expect(r?.statement?.onDate).toBe('2026-12-02');
    expect(r?.statement?.diff.toFixed()).toBe('-236300');
    // Viewed as of 01/12, the 02/12 statement does not exist yet.
    r = (await reconcile(db.sql, { asOf: '2026-12-01' })).find((x) => x.account.id === momo);
    expect(r?.status).toBe('matched');
  });
});
