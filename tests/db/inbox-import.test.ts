import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { importStatement, listProposals } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { count, importRows } from '../helpers/statements';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
});

const fixture = new Uint8Array(readFileSync(path.join(import.meta.dirname, '../fixtures/statements/standard-tcb-2026-11.csv')));
const counts = async () => ({
  imports: await count(db.sql, 'wm_imports'),
  raw: await count(db.sql, 'wm_raw_events'),
  proposals: await count(db.sql, 'wm_proposals'),
  transactions: await count(db.sql, 'wm_transactions'),
});

describe('statement import (raw_events, append-only, idempotent)', () => {
  it('stores every line once, proposes one entry per line, records the closing balance', async () => {
    const r = await importStatement(db.sql, { parserId: 'csv', accountId: tcb, fileName: 'tcb-11.csv', bytes: fixture });
    expect(r).toMatchObject({ rowsTotal: 6, rowsNew: 6, closing: { onDate: '2026-11-30', amount: '30343132.5' } });
    expect(await count(db.sql, 'wm_raw_events')).toBe(6);
    const pending = await listProposals(db.sql);
    expect(pending).toHaveLength(6);
    expect(pending.every((p) => p.events.length === 1 && p.postings.some((l) => l.role === 'counter' && l.accountId === null))).toBe(true);
    const ids = (await db.sql<{ externalId: string }[]>`select external_id as "externalId" from wm_raw_events order by id`).map((x) => x.externalId);
    expect(ids).toContain(`a${tcb}:ref:FT26309002`);
    expect(ids).toContain(`a${tcb}:ref:FT26309002#1`); // the fee line sharing the payment's reference
    const [a] = await db.sql<{ amount: string; source: string }[]>`
      select amount::text as amount, source from wm_balance_assertions where account_id = ${tcb} and on_date = '2026-11-30'`;
    expect(a).toEqual({ amount: '30343132.50000000', source: 'import:csv' });
  });

  it('importing the same file again creates no raw event and no proposal', async () => {
    const before = await counts();
    const r = await importStatement(db.sql, { parserId: 'csv', accountId: tcb, fileName: 'tcb-11 (1).csv', bytes: fixture });
    expect(r.rowsNew).toBe(0);
    expect(await counts()).toEqual({ ...before, imports: before.imports + 1 });
  });

  it('an overlapping statement only adds its new lines; approved lines stay single entries', async () => {
    const [first] = await listProposals(db.sql);
    const { approveProposal } = await import('@/src/ledger');
    await approveProposal(db.sql, first!.id, { counterAccountId: fx.acc('personal', 'Chi phí:Ăn uống').id });
    const before = await counts();
    const r = await importRows(db.sql, tcb, [
      ['2026-11-28', '-299000', 'NETFLIX.COM 11/2026', '', '31577700'],
      ['2026-11-30', '-1234567.5', 'Mua sam "Shopee"', 'FT26334004', '30343132.5'],
      ['2026-12-01', '-45000', 'Highlands', 'FT26335001', '30298132.5'],
      ['2026-11-02', '-120000', 'GRAB*FOOD 12345, HCM', 'FT26306001', '9880000'],
    ]);
    expect(r.rowsNew).toBe(1);
    expect(await counts()).toEqual({ ...before, imports: before.imports + 1, raw: before.raw + 1, proposals: before.proposals + 1 });
  });

  it('two identical lines on the same day without a reference are both kept', async () => {
    const momo = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    const rows: [string, string, string][] = [['2026-11-03', '-30000', 'Tra sua'], ['2026-11-03', '-30000', 'Tra sua']];
    expect((await importRows(db.sql, momo, rows)).rowsNew).toBe(2);
    expect((await importRows(db.sql, momo, rows)).rowsNew).toBe(0);
  });

  it('wm_app cannot change or delete statement lines; even the owner is refused by the trigger', async () => {
    await rejectsWith(db.sql`update wm_raw_events set amount = 1`, '42501');
    await rejectsWith(db.sql`delete from wm_raw_events`, '42501');
    await rejectsWith(db.sql`update wm_imports set rows_new = 0`, '42501');
    await rejectsWith(db.admin`update wm_raw_events set amount = 1`, 'WM002');
    await rejectsWith(db.admin`delete from wm_imports`, 'WM002');
    await rejectsWith(db.admin`truncate wm_raw_events cascade`, 'WM002');
  });

  it('a decided proposal cannot be changed', async () => {
    const [approved] = await listProposals(db.sql, { status: 'approved' });
    await rejectsWith(db.admin`update wm_proposals set description = 'x' where id = ${approved!.id}`, 'WM002');
    const r = await db.sql`update wm_proposals set description = 'x' where id = ${approved!.id}`;
    expect(r.count).toBe(0); // the policy only reaches pending rows
  });

  it('refuses a placeholder account, a bad file, an unknown format', async () => {
    await rejectsWith(importRows(db.sql, fx.acc('personal', 'Tài sản:Tiền').id, []), 'invalid_input');
    await rejectsWith(
      importStatement(db.sql, { parserId: 'csv', accountId: tcb, fileName: 'x', bytes: new TextEncoder().encode('a,b\n1,2\n') }),
      'invalid_input',
    );
    await rejectsWith(importStatement(db.sql, { parserId: 'nope', accountId: tcb, fileName: 'x', bytes: fixture }), 'invalid_input');
  });
});
