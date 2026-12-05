import { beforeAll, describe, expect, it } from 'vitest';
import { Decimal, listAccounts, openAccount, recordTransaction, removeAccount, reverseTransaction } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

const D = (s: string) => new Decimal(s);
const asOf = '2026-12-05';
const bankLeaf = (name: string, extra: { institution?: string } = {}) =>
  openAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Tiền').id, name, subtype: 'bank', currency: 'VND', asOf, ...extra });

describe('removeAccount (unused accounts only)', () => {
  it('hides a never-used leaf from every list and clears its institution', async () => {
    const { account } = await bankLeaf('Nhầm', { institution: 'Shinhan' });
    await removeAccount(db.sql, account.id);
    expect((await listAccounts(db.sql)).some((a) => a.id === account.id)).toBe(false);
    const [row] = await db.sql<{ removed: boolean; institution: string | null }[]>`
      select removed_at is not null as removed, institution from wm_accounts where id = ${account.id}`;
    expect(row).toEqual({ removed: true, institution: null });
  });

  it('refuses an account that ever had a posting, even a reversed one', async () => {
    const { account } = await bankLeaf('Đã dùng', {});
    const t = await recordTransaction(db.sql, {
      occurredOn: asOf,
      description: 'thử',
      source: 'manual',
      idempotencyKey: 'remove-test-1',
      postings: [
        { accountId: account.id, amount: D('1000'), commodity: 'VND' },
        { accountId: fx.acc('personal', 'Tài sản:Tiền:Techcombank').id, amount: D('-1000'), commodity: 'VND' },
      ],
    });
    await reverseTransaction(db.sql, t.id, { occurredOn: asOf });
    await rejectsWith(removeAccount(db.sql, account.id), 'invalid_input');
  });

  it('refuses placeholders, income/expense accounts and the loan provision', async () => {
    for (const [book, path] of [
      ['personal', 'Tài sản:Tiền'],
      ['personal', 'Chi phí:Ăn uống'],
      ['personal', 'Tài sản:Cho vay:Dự phòng'],
    ] as const) {
      await rejectsWith(removeAccount(db.sql, fx.acc(book, path).id), 'invalid_input');
    }
  });

  it('the database refuses a posting into a removed account', async () => {
    const { account } = await bankLeaf('Bỏ đi', {});
    await removeAccount(db.sql, account.id);
    await rejectsWith(
      recordTransaction(db.sql, {
        occurredOn: asOf,
        description: 'vào tài khoản đã xoá',
        source: 'manual',
        idempotencyKey: 'remove-test-2',
        postings: [
          { accountId: account.id, amount: D('1'), commodity: 'VND' },
          { accountId: fx.acc('personal', 'Tài sản:Tiền:Techcombank').id, amount: D('-1'), commodity: 'VND' },
        ],
      }),
      'posting_rule',
    );
  });

  it('adding the same name again under the same group brings the row back', async () => {
    const first = await bankLeaf('Quay lại', {});
    await removeAccount(db.sql, first.account.id);
    const again = await openAccount(db.sql, {
      parentId: fx.acc('personal', 'Tài sản:Tiền').id,
      name: 'Quay lại',
      subtype: 'bank',
      currency: 'USD',
      institution: 'VIB',
      balance: D('10'),
      asOf,
    });
    expect(again.account.id).toBe(first.account.id);
    expect(again.account.currency).toBe('USD');
    expect(again.account.institution).toBe('VIB');
    expect(again.openingId).not.toBeNull();
  });
});
