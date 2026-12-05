import { beforeAll, describe, expect, it } from 'vitest';
import { Decimal, balanceOf, listAccounts, openAccount, updateAccount } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

const D = (s: string) => new Decimal(s);
const asOf = '2026-12-05';

describe('openAccount (add by need)', () => {
  it('creates a bank leaf with its current balance as an opening entry', async () => {
    const r = await openAccount(db.sql, {
      parentId: fx.acc('personal', 'Tài sản:Tiền').id,
      name: 'Shinhan',
      subtype: 'bank',
      currency: 'VND',
      institution: 'Shinhan',
      balance: D('25000000'),
      asOf,
    });
    expect(r.account.path).toBe('Tài sản:Tiền:Shinhan');
    expect(r.account.subtype).toBe('bank');
    expect(r.openingId).not.toBeNull();
    expect((await balanceOf(db.sql, r.account.id, 'VND', asOf)).toFixed()).toBe('25000000');
    const [t] = await db.sql<{ source: string; key: string }[]>`
      select source, idempotency_key as key from wm_transactions where id = ${r.openingId!}`;
    expect(t?.source).toBe('opening');
    expect(t?.key.startsWith('opening:')).toBe(true);
  });

  it('stores a card debt entered as a positive number with the liability sign', async () => {
    const r = await openAccount(db.sql, {
      parentId: fx.acc('personal', 'Nợ:Thẻ tín dụng').id,
      name: 'Thẻ TCB',
      currency: 'VND',
      balance: D('18500000'),
      asOf,
    });
    expect(r.account.subtype).toBe('card');
    expect((await balanceOf(db.sql, r.account.id, 'VND', asOf)).toFixed()).toBe('-18500000');
  });

  it('creates no entry when the balance is empty or zero', async () => {
    const r = await openAccount(db.sql, {
      parentId: fx.acc('personal', 'Nợ:Vay').id,
      name: 'Vay bố mẹ',
      currency: 'VND',
      balance: D('0'),
      asOf,
    });
    expect(r.openingId).toBeNull();
    const [{ n } = { n: -1 }] = await db.sql<{ n: number }[]>`
      select count(*)::int as n from wm_postings where account_id = ${r.account.id}`;
    expect(n).toBe(0);
  });

  it.each(['Tài sản:Tiền gửi có kỳ hạn', 'Tài sản:Phải thu lãi', 'Tài sản:Cho vay'])(
    'refuses a plain leaf under %s and points to the right form',
    async (path) => {
      await rejectsWith(
        openAccount(db.sql, { parentId: fx.acc('personal', path).id, name: 'Sổ tay', currency: 'VND', asOf }),
        'invalid_input',
      );
      const [{ n } = { n: -1 }] = await db.sql<{ n: number }[]>`
        select count(*)::int as n from wm_accounts where name = 'Sổ tay'`;
      expect(n).toBe(0);
    },
  );

  it('rolls back the new account when the opening entry fails', async () => {
    await rejectsWith(
      openAccount(db.sql, {
        parentId: fx.acc('personal', 'Tài sản:Tài sản khác').id,
        name: 'Tranh',
        currency: null,
        balance: D('1000'),
        asOf,
      }),
      'invalid_input',
    );
    const [{ n } = { n: -1 }] = await db.sql<{ n: number }[]>`
      select count(*)::int as n from wm_accounts where name = 'Tranh'`;
    expect(n).toBe(0);
  });

  it('stores a card limit, lets the runtime role change it, and refuses a negative one', async () => {
    const r = await openAccount(db.sql, {
      parentId: fx.acc('personal', 'Nợ:Thẻ tín dụng').id,
      name: 'Thẻ VIB',
      currency: 'VND',
      creditLimit: D('50000000'),
      balance: D('12000000'),
      asOf,
    });
    expect(r.account.creditLimit).toBe('50000000');
    const edited = await updateAccount(db.sql, r.account.id, { creditLimit: D('80000000') });
    expect(edited.creditLimit).toBe('80000000');
    const cleared = await updateAccount(db.sql, r.account.id, { creditLimit: null });
    expect(cleared.creditLimit).toBeNull();
    await rejectsWith(updateAccount(db.sql, r.account.id, { creditLimit: D('-1') }), 'invalid_input');
  });

  it('refuses a limit on an account that is not a credit card', async () => {
    await rejectsWith(
      openAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Tiền').id, name: 'Có hạn mức', currency: 'VND', creditLimit: D('1'), asOf }),
      'invalid_input',
    );
    const bank = (await listAccounts(db.sql)).find((a) => a.path === 'Tài sản:Tiền:Techcombank')!;
    await rejectsWith(updateAccount(db.sql, bank.id, { creditLimit: D('1') }), 'invalid_input');
  });
});
