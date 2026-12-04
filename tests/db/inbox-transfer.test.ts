import { beforeAll, describe, expect, it } from 'vitest';
import { approveProposal, createAccount, createMatchRule, getTransaction, listProposals, reverseTransaction, type Proposal } from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { importRows } from '../helpers/statements';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
let card: number;
let vibUsd: number;
let payoneer: number;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  vibUsd = fx.acc('personal', 'Tài sản:Tiền:VIB USD').id;
  payoneer = fx.acc('business', 'Tài sản:Số dư chờ rút:Payoneer').id;
  card = (
    await createAccount(db.sql, {
      parentId: fx.acc('personal', 'Nợ:Thẻ tín dụng').id, name: 'VIB', subtype: 'card', currency: 'VND', institution: 'VIB',
    })
  ).id;
});

/** Pending proposals that involve one of these statement lines' dates. */
const pendingOn = async (from: string, to: string): Promise<Proposal[]> =>
  (await listProposals(db.sql)).filter((p) => p.occurredOn >= from && p.occurredOn <= to);

const lines = (p: Proposal) => p.postings.map((l) => [l.accountId, l.amount, l.role]);

async function approveOnly(from: string, to: string) {
  const ps = await pendingOn(from, to);
  expect(ps).toHaveLength(1);
  const p = ps[0]!;
  const { transactionId } = await approveProposal(db.sql, p.id);
  return { p, t: await getTransaction(db.sql, transactionId) };
}

describe('internal transfers (SPEC "Chuyển nội bộ")', () => {
  it('card payment: bank statement first, card statement second → one transfer', async () => {
    const a = await importRows(db.sql, tcb, [['2026-10-05', '-3000000', 'TT the VIB', 'FT1']]);
    expect(a.outcomes.unmatched).toBe(1);
    const b = await importRows(db.sql, card, [['2026-10-06', '3000000', 'Thanh toan tu TCB', 'C1']]);
    expect(b.outcomes.transfer).toBe(1);
    const { p, t } = await approveOnly('2026-10-01', '2026-10-31');
    expect(p.kind).toBe('transfer');
    expect(p.events).toHaveLength(2);
    expect(lines(p)).toEqual([[tcb, '-3000000', 'event'], [card, '3000000', 'event']]);
    expect(t.postings.map((x) => [x.accountId, x.amount.toFixed()])).toEqual([[tcb, '-3000000'], [card, '3000000']]);
    expect(t.occurredOn).toBe('2026-10-05');
  });

  it('the same transfer imported in reverse order gives the same single entry', async () => {
    await importRows(db.sql, card, [['2026-09-06', '3000000', 'Thanh toan tu TCB', 'C2']]);
    await importRows(db.sql, tcb, [['2026-09-05', '-3000000', 'TT the VIB', 'FT2']]);
    const { p, t } = await approveOnly('2026-09-01', '2026-09-30');
    expect(p.description).toBe('Chuyển Techcombank → VIB');
    expect(lines(p)).toEqual([[tcb, '-3000000', 'event'], [card, '3000000', 'event']]);
    expect(t.occurredOn).toBe('2026-09-05');
    const merged = await db.sql<{ n: number }[]>`select count(*)::int as n from wm_proposals where status = 'merged'`;
    expect(merged[0]?.n).toBe(2); // one single proposal per scenario was absorbed into its transfer
  });

  it('Payoneer → VIB USD across books, with the withdrawal fee as its own expense line', async () => {
    await importRows(db.sql, payoneer, [['2026-10-10', '-1000', 'Withdraw to VIB', 'P1', '', '20']]);
    await importRows(db.sql, vibUsd, [['2026-10-12', '980', 'PAYONEER INWARD', 'V1']]);
    const ps = (await listProposals(db.sql)).filter((p) => p.kind === 'transfer');
    expect(ps).toHaveLength(1);
    const p = ps[0]!;
    expect(lines(p)).toEqual([
      [payoneer, '-1000', 'event'],
      [fx.acc('business', 'Chi phí:Phí chuyển tiền:Payoneer').id, '20', 'fee'],
      [fx.acc('business', 'Vốn chủ:Rút về Cá nhân').id, '980', 'clearing'],
      [fx.acc('personal', 'Thu nhập:Rút từ Kinh doanh').id, '-980', 'clearing'],
      [vibUsd, '980', 'event'],
    ]);
    expect(p.bookId).toBe(fx.business.id);
    const { transactionId } = await approveProposal(db.sql, p.id);
    expect((await getTransaction(db.sql, transactionId)).postings).toHaveLength(5);
  });

  it('does not pair lines more than 3 days apart, or with amounts that differ by anything but the fee', async () => {
    await importRows(db.sql, tcb, [['2026-08-01', '-500000', 'Nap MoMo', 'FT3'], ['2026-08-10', '-700000', 'x', 'FT4']]);
    const momo = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    await importRows(db.sql, momo, [['2026-08-05', '500000', 'Nap tu TCB'], ['2026-08-10', '690000', 'y']]);
    const ps = await pendingOn('2026-08-01', '2026-08-31');
    expect(ps.map((p) => p.kind)).toEqual(['single', 'single', 'single', 'single']);
  });

  it('a line whose rule names another counter account is not taken for a transfer', async () => {
    const momo = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    await createMatchRule(db.sql, { pattern: 'hoan tien', accountId: momo, counterAccountId: fx.acc('personal', 'Thu nhập:Thu nhập khác').id });
    await importRows(db.sql, tcb, [['2026-07-01', '-200000', 'Chuyen ban', 'FT5']]);
    await importRows(db.sql, momo, [['2026-07-02', '200000', 'Hoan tien don hang']]);
    expect((await pendingOn('2026-07-01', '2026-07-31')).map((p) => p.kind)).toEqual(['single', 'single']);
  });

  it('a rule that names the other account books the transfer once; the other statement attaches to it', async () => {
    const momo = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    await createMatchRule(db.sql, { pattern: 'nap vi momo', accountId: tcb, counterAccountId: momo, autoApprove: true });
    const a = await importRows(db.sql, tcb, [['2026-06-01', '-400000', 'NAP VI MOMO', 'FT6']]);
    expect(a.outcomes.auto_approved).toBe(1);
    const b = await importRows(db.sql, momo, [['2026-06-01', '400000', 'Nap tien tu Techcombank']]);
    expect(b.outcomes.attached).toBe(1);
    const t = await db.sql<{ n: number }[]>`
      select count(*)::int as n from wm_transactions where occurred_on between '2026-06-01' and '2026-06-30'`;
    expect(t[0]?.n).toBe(1);
    expect(await pendingOn('2026-06-01', '2026-06-30')).toEqual([]);
  });

  it('flags a line whose other half was already approved on its own', async () => {
    await importRows(db.sql, tcb, [['2026-05-03', '-150000', 'CK sang VIB USD?', 'FT7']]);
    const [single] = await pendingOn('2026-05-01', '2026-05-31');
    await approveProposal(db.sql, single!.id, { counterAccountId: fx.acc('personal', 'Chi phí:Khác').id });
    await importRows(db.sql, fx.acc('personal', 'Tài sản:Tiền:VIB VND').id, [['2026-05-03', '150000', 'Nhan CK', 'V7']]);
    const [flagged] = await pendingOn('2026-05-01', '2026-05-31');
    expect(flagged?.kind).toBe('single');
    expect(flagged?.hint).toMatch(/nửa kia của bút toán #\d+/);
    // After reversing the wrong entry, the line is free again (a later statement line could pair).
    await reverseTransaction(db.sql, (await listProposals(db.sql, { status: 'approved' })).find((p) => p.id === single!.id)!.transactionId!);
  });
});
