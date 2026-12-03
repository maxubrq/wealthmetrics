import { beforeAll, describe, it } from 'vitest';
import { recordTransaction } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { insertRaw, loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

describe('posting rules', () => {
  it('refuses a commodity other than the account currency', async () => {
    const vibUsd = fx.acc('personal', 'Tài sản:Tiền:VIB USD').id;
    const conv = fx.acc('personal', 'Vốn chủ:Chuyển đổi tiền tệ').id;
    await rejectsWith(
      insertRaw(db.sql, { bookId: fx.personal.id, description: 'sai tiền', lines: [[vibUsd, '100', 'VND'], [conv, '-100', 'VND']] }),
      'WM003',
    );
    await rejectsWith(
      recordTransaction(db.sql, {
        bookId: fx.personal.id,
        occurredOn: '2026-12-01',
        description: 'sai tiền',
        source: 'test',
        postings: [
          { accountId: vibUsd, amount: '100', commodity: 'VND' },
          { accountId: conv, amount: '-100', commodity: 'VND' },
        ],
      }),
      'posting_rule',
    );
  });

  it('refuses postings into a placeholder (parent) account', async () => {
    const tien = fx.acc('personal', 'Tài sản:Tiền').id;
    const cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
    await rejectsWith(
      insertRaw(db.sql, { bookId: fx.personal.id, description: 'vào cha', lines: [[tien, '100', 'VND'], [cash, '-100', 'VND']] }),
      'WM003',
    );
  });

  it('refuses a child whose type differs from its parent', async () => {
    const tien = fx.acc('personal', 'Tài sản:Tiền').id;
    await rejectsWith(
      db.sql`insert into wm_accounts (book_id, parent_id, name, type, subtype)
             values (${fx.personal.id}, ${tien}, 'Sai loại', 'expense', 'expense')`,
      'WM004',
    );
  });

  it('refuses a child in another book than its parent', async () => {
    const tien = fx.acc('personal', 'Tài sản:Tiền').id;
    await rejectsWith(
      db.sql`insert into wm_accounts (book_id, parent_id, name, type, subtype)
             values (${fx.business.id}, ${tien}, 'Sai sổ', 'asset', 'bank')`,
      'WM004',
    );
  });

  it('refuses deleting an account that has postings', async () => {
    const cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
    const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
    await insertRaw(db.sql, { bookId: fx.personal.id, description: 'có bút toán', lines: [[cash, '1', 'VND'], [tcb, '-1', 'VND']] });
    await rejectsWith(db.sql`delete from wm_accounts where id = ${cash}`, '42501');
    await rejectsWith(db.admin`delete from wm_accounts where id = ${cash}`, '23503');
  });
});
