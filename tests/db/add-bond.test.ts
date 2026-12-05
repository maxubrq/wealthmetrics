import { beforeAll, describe, expect, it } from 'vitest';
import { Decimal, addBond, balanceOf, bondTerms, listAccounts } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

const D = (s: string) => new Decimal(s);
const terms = (code: string) => ({
  code,
  name: `Trái phiếu ${code}`,
  quote: 'VND',
  bond: { faceValue: D('100000'), couponRate: D('0.095'), couponFreq: 2, issuedOn: '2026-06-01', maturesOn: '2029-06-01', issuer: 'Ngân hàng X' },
});

describe('addBond (declare a bond or tradable CD and its first purchase together)', () => {
  it('creates the bond with its terms, the lot, and books accrued interest paid to the seller', async () => {
    const inv = fx.acc('personal', 'Tài sản:Đầu tư:Trái phiếu').id;
    const cash = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
    const r = await addBond(db.sql, {
      ...terms('CDX2629'),
      purchase: { accountId: inv, cashAccountId: cash, quantity: D('100'), price: D('101000'), fee: D('15000'), accrued: D('250000'), occurredOn: '2026-09-10' },
    });
    expect(r.lotId).not.toBeNull();
    const b = await bondTerms(db.sql, 'CDX2629');
    expect(b.couponRate.toFixed()).toBe('0.095');
    expect(b.couponFreq).toBe(2);
    expect((await balanceOf(db.sql, inv, 'CDX2629', '2026-09-10')).toFixed()).toBe('100');
    expect((await balanceOf(db.sql, cash, 'VND', '2026-09-10')).toFixed()).toBe('-10365000');
    const recv = (await listAccounts(db.sql)).find((a) => a.path === 'Tài sản:Phải thu lãi:CDX2629 · Trái phiếu');
    expect(recv).toBeDefined();
    expect((await balanceOf(db.sql, recv!.id, 'VND', '2026-09-10')).toFixed()).toBe('250000');
  });

  it('replaying the same form key returns the first purchase', async () => {
    const input = {
      ...terms('BOND-KEY'),
      purchase: { accountId: fx.acc('personal', 'Tài sản:Đầu tư:Trái phiếu').id, cashAccountId: { opening: 'VND' }, quantity: D('5'), price: D('100000'), occurredOn: '2026-07-01', key: 'bond-form:k1' },
    };
    const first = await addBond(db.sql, input);
    const again = await addBond(db.sql, input);
    expect(again).toEqual({ ...first, created: false });
  });

  it('a bond held before the ledger began goes against opening equity', async () => {
    const r = await addBond(db.sql, {
      ...terms('BOND-OLD'),
      purchase: { accountId: fx.acc('personal', 'Tài sản:Đầu tư:Trái phiếu').id, cashAccountId: { opening: 'VND' }, quantity: D('10'), price: D('100000'), occurredOn: '2026-07-01' },
    });
    expect(r.created).toBe(true);
  });

  it('refuses a code that already exists, and rolls back the bond when the purchase fails', async () => {
    await rejectsWith(
      addBond(db.sql, {
        ...terms('CDX2629'),
        purchase: { accountId: fx.acc('personal', 'Tài sản:Đầu tư:Trái phiếu').id, cashAccountId: { opening: 'VND' }, quantity: D('1'), price: D('100000'), occurredOn: '2026-09-10' },
      }),
      'invalid_input',
    );
    await rejectsWith(
      addBond(db.sql, {
        ...terms('BOND-FAIL'),
        purchase: { accountId: fx.acc('personal', 'Tài sản:Đầu tư:Trái phiếu').id, cashAccountId: { opening: 'VND' }, quantity: D('1'), price: D('0'), occurredOn: '2026-09-10' },
      }),
      'invalid_input',
    );
    const [{ n } = { n: -1 }] = await db.sql<{ n: number }[]>`select count(*)::int as n from wm_commodities where code = 'BOND-FAIL'`;
    expect(n).toBe(0);
  });
});
