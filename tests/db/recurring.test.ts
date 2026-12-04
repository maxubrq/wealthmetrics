import { beforeAll, describe, expect, it } from 'vitest';
import { createRecurringRule, Decimal, listProposals, listRecurringRules, runRecurring } from '@/src/ledger';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { count, importRows } from '../helpers/statements';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
let subs: number;
let rent: number;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  subs = fx.acc('personal', 'Chi phí:Subscription và dịch vụ số').id;
  rent = fx.acc('personal', 'Chi phí:Nhà ở và tiện ích').id;
});

const live = async (ruleName: string) =>
  [...(await listProposals(db.sql)), ...(await listProposals(db.sql, { status: 'approved' }))].filter((p) => p.description === ruleName || p.events.some((e) => e.description.startsWith(ruleName.toUpperCase())));

describe('recurring payments (SPEC "Khoản định kỳ")', () => {
  it('a due date becomes one proposal, however many times the job runs', async () => {
    await createRecurringRule(db.sql, { name: 'Spotify', accountId: tcb, counterAccountId: subs, amount: new Decimal('-59000'), freq: 'monthly', startOn: '2026-10-28' });
    expect((await runRecurring(db.sql, '2026-10-28')).created).toBe(1);
    expect((await runRecurring(db.sql, '2026-10-28')).created).toBe(0);
    expect((await runRecurring(db.sql, '2026-10-30')).created).toBe(0);
    const rule = (await listRecurringRules(db.sql)).find((r) => r.name === 'Spotify');
    expect(rule?.nextOn).toBe('2026-11-28');
  });

  it('the statement line within ±3 days attaches to that proposal instead of creating a second one', async () => {
    const before = await count(db.sql, 'wm_proposals');
    const r = await importRows(db.sql, tcb, [['2026-10-30', '-59000', 'SPOTIFY P1234', 'S1']]);
    expect(r.outcomes.attached).toBe(1);
    expect(await count(db.sql, 'wm_proposals')).toBe(before);
    const [p] = (await listProposals(db.sql)).filter((x) => x.kind === 'recurring' && x.dueOn === '2026-10-28');
    expect(p?.events.map((e) => e.description)).toEqual(['SPOTIFY P1234']);
    expect(p?.occurredOn).toBe('2026-10-30');
  });

  it('a line imported before the due date is absorbed when the proposal is created', async () => {
    await importRows(db.sql, tcb, [['2026-11-26', '-59000', 'SPOTIFY P5678', 'S2']]);
    const r = await runRecurring(db.sql, '2026-11-28');
    expect(r).toMatchObject({ created: 1, matched: 1 });
    const nov = (await listProposals(db.sql)).filter((x) => x.occurredOn >= '2026-11-01' && x.occurredOn <= '2026-11-30');
    expect(nov).toHaveLength(1);
    expect(nov[0]).toMatchObject({ kind: 'recurring', dueOn: '2026-11-28' });
    expect(nov[0]?.events).toHaveLength(1);
  });

  it('a different amount or a line outside the window stays its own proposal', async () => {
    await runRecurring(db.sql, '2026-12-28');
    await importRows(db.sql, tcb, [['2026-12-28', '-69000', 'SPOTIFY new price', 'S3'], ['2027-01-05', '-59000', 'SPOTIFY late', 'S4']]);
    const singles = (await listProposals(db.sql)).filter((x) => x.kind === 'single');
    expect(singles.map((s) => s.description).sort()).toEqual(['SPOTIFY late', 'SPOTIFY new price']);
  });

  it('auto-post records the entry at the due date; the statement line then attaches to it', async () => {
    await createRecurringRule(db.sql, { name: 'Tien nha', accountId: tcb, counterAccountId: rent, amount: new Decimal('-8000000'), freq: 'monthly', startOn: '2026-11-05', autoPost: true });
    expect(await runRecurring(db.sql, '2026-11-05')).toMatchObject({ created: 1, posted: 1 });
    const txns = await count(db.sql, 'wm_transactions');
    const r = await importRows(db.sql, tcb, [['2026-11-06', '-8000000', 'CK TIEN NHA T11', 'N1']]);
    expect(r.outcomes.attached).toBe(1);
    expect(await count(db.sql, 'wm_transactions')).toBe(txns);
    expect((await live('Tien nha')).filter((p) => p.status === 'approved')).toHaveLength(1);
  });
});
