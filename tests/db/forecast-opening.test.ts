import { beforeAll, describe, expect, it } from 'vitest';
import { approveProposal, createDeposit, createRecurringRule, Decimal, listProposals, PriceBook, runRecurring, setManualRate, setOpeningBalance } from '@/src/ledger';
import { monthlyHistory } from '@/src/ledger/forecast/history';
import { forecast } from '@/src/ledger/forecast/forecast';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { importRows } from '../helpers/statements';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});
const hist = async (today: string) => monthlyHistory(db.sql, { today, display: 'VND', prices: await PriceBook.load(db.sql, today) });

describe('forecast history window', () => {
  it('starts after the opening balance, not after a deposit opened with opening funding in the past (C1)', async () => {
    const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
    const rent = fx.acc('personal', 'Chi phí:Nhà ở và tiện ích').id;
    await setOpeningBalance(db.sql, { accountId: tcb, amount: new Decimal('1000000000'), asOf: '2026-11-30' });
    await createDeposit(db.sql, {
      name: 'Cũ', currency: 'VND', principal: new Decimal('100000000'), openedOn: '2025-06-01', maturesOn: '2027-06-01',
      rate: new Decimal('0.05'), payoutAccountId: tcb, funding: 'opening',
    });
    const h = await hist('2026-12-05');
    expect(h.firstMonth).toBe('2026-12-01');
    expect(h.complete).toEqual([]);
    const f = await forecast(db.sql, { today: '2026-12-05', to: '2026-12-31', display: 'VND' });
    expect(f.basis.income.months).toBe(0);
    expect(f.band).toBeNull();

    // I2: the statement line is approved first, the recurring proposal is then recorded as merged: it is auto, not history.
    await createRecurringRule(db.sql, { name: 'Tien nha', accountId: tcb, counterAccountId: rent, amount: new Decimal('-8000000'), freq: 'monthly', startOn: '2027-01-05', autoPost: false });
    await importRows(db.sql, tcb, [['2027-01-05', '-8000000', 'CK TIEN NHA', 'M1']]);
    const single = (await listProposals(db.sql)).find((p) => p.kind === 'single');
    await approveProposal(db.sql, single?.id ?? 0, { counterAccountId: rent });
    await runRecurring(db.sql, '2027-01-05');
    const [m] = await db.sql<{ n: number }[]>`select count(*)::int as n from wm_proposals where status = 'merged' and kind = 'recurring'`;
    expect(m?.n).toBe(1);
    const h2 = await hist('2027-02-10');
    const jan = (a: typeof h2.complete) => a.find((x) => x.month === '2027-01-01');
    expect(jan(h2.raw)?.expense.toFixed()).toBe('-8000000');
    expect(jan(h2.complete)?.expense.toFixed()).toBe('0');
  });
});

describe('forecast known items rounding (M4)', () => {
  it('the month column is the sum of the displayed (rounded) items', async () => {
    const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
    const subs = fx.acc('personal', 'Chi phí:Subscription và dịch vụ số').id;
    await setManualRate(db.sql, { commodity: 'VND', quote: 'USD', onDate: '2026-12-01', price: new Decimal('0.00005') });
    for (const name of ['A', 'B']) {
      await createRecurringRule(db.sql, { name, accountId: tcb, counterAccountId: subs, amount: new Decimal('-100'), freq: 'monthly', startOn: '2026-12-15' });
    }
    const f = await forecast(db.sql, { today: '2026-12-05', to: '2026-12-31', display: 'USD' });
    expect(f.items.filter((i) => ['A', 'B'].includes(i.label)).map((i) => i.netWorth.toString())).toEqual(['-0.01', '-0.01']);
    const shown = f.items.reduce((a, i) => a.plus(i.netWorth), new Decimal(0));
    expect(f.months[0]?.known.toFixed(2)).toBe(shown.toFixed(2));
  });
});
