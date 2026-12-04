import { beforeAll, describe, expect, it } from 'vitest';
import {
  approveProposal, createMatchRule, getTransaction, listMatchRules, listProposals, skipProposal, updateMatchRule, updateProposal,
} from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { importRows } from '../helpers/statements';

const db = setupTestDb();
let fx: Fixture;
let tcb: number;
let food: number;
let travel: number;
let subs: number;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  food = fx.acc('personal', 'Chi phí:Ăn uống').id;
  travel = fx.acc('personal', 'Chi phí:Đi lại').id;
  subs = fx.acc('personal', 'Chi phí:Subscription và dịch vụ số').id;
});

const proposalFor = async (description: string) => {
  const all = [...(await listProposals(db.sql)), ...(await listProposals(db.sql, { status: 'decided' }))];
  const p = all.find((x) => x.events[0]?.description === description);
  if (!p) throw new Error(`no proposal for ${description}`);
  return p;
};
const counterOf = (p: { postings: { role: string; accountId: number | null }[] }) => p.postings.find((l) => l.role === 'counter')?.accountId;

describe('match rules', () => {
  it('apply in priority order (lower first), then oldest; scope and disabled rules are respected', async () => {
    await createMatchRule(db.sql, { pattern: 'grab', counterAccountId: travel, priority: 50 });
    await createMatchRule(db.sql, { pattern: 'grab food', counterAccountId: food, priority: 10 });
    await createMatchRule(db.sql, { pattern: 'grab', counterAccountId: subs, priority: 10 });
    await createMatchRule(db.sql, { pattern: 'be car', counterAccountId: travel, accountId: fx.acc('personal', 'Tài sản:Tiền:MoMo').id });
    const off = await createMatchRule(db.sql, { pattern: 'circle k', counterAccountId: food });
    await updateMatchRule(db.sql, off, { enabled: false });

    await importRows(db.sql, tcb, [
      ['2026-11-01', '-85000', 'GRAB*FOOD Com tam', 'R1'],
      ['2026-11-01', '-60000', 'GRAB*BIKE Q1', 'R2'],
      ['2026-11-01', '-40000', 'BE CAR', 'R3'],
      ['2026-11-01', '-20000', 'Circle K', 'R4'],
    ]);
    expect(counterOf(await proposalFor('GRAB*FOOD Com tam'))).toBe(food); // priority 10, older than the subs rule
    expect(counterOf(await proposalFor('GRAB*BIKE Q1'))).toBe(subs); // only "grab" rules match; priority 10 beats 50
    expect(counterOf(await proposalFor('BE CAR'))).toBeNull(); // rule scoped to MoMo
    expect(counterOf(await proposalFor('Circle K'))).toBeNull(); // disabled
    expect((await proposalFor('GRAB*FOOD Com tam')).status).toBe('pending'); // auto-approve is off
  });

  it('auto-approves only with rules that have it switched on', async () => {
    await createMatchRule(db.sql, { pattern: 'netflix', counterAccountId: subs, autoApprove: true });
    const r = await importRows(db.sql, tcb, [['2026-11-28', '-260000', 'NETFLIX.COM', 'R5']]);
    expect(r.outcomes.auto_approved).toBe(1);
    const p = await proposalFor('NETFLIX.COM');
    expect(p.status).toBe('approved');
    const t = await getTransaction(db.sql, p.transactionId!);
    expect(t.postings.map((x) => [x.accountId, x.amount.toFixed()])).toEqual([[tcb, '-260000'], [subs, '260000']]);
    expect(t.source).toBe('inbox');
  });

  it('"next time, approve automatically" creates a rule that also clears matching pending lines', async () => {
    await importRows(db.sql, tcb, [
      ['2026-11-03', '-55000', 'HIGHLANDS COFFEE 0123', 'R6'],
      ['2026-11-04', '-59000', 'Highlands Coffee 0456', 'R7'],
    ]);
    const first = await proposalFor('HIGHLANDS COFFEE 0123');
    const res = await approveProposal(db.sql, first.id, { counterAccountId: food, learn: {} });
    expect(res.ruleId).not.toBeNull();
    expect(res.alsoApproved).toBe(1);
    const rule = (await listMatchRules(db.sql)).find((x) => x.id === res.ruleId);
    expect(rule).toMatchObject({ pattern: 'highlands coffee', accountId: tcb, sign: -1, counterAccountId: food, autoApprove: true, source: 'csv' });
    expect((await proposalFor('Highlands Coffee 0456')).status).toBe('approved');
    const next = await importRows(db.sql, tcb, [['2026-11-20', '-45000', 'HIGHLANDS COFFEE 0789', 'R8']]);
    expect(next.outcomes.auto_approved).toBe(1);
  });

  it('edit keeps a proposal pending; skip records the line without an entry; decided ones refuse changes', async () => {
    const p = await proposalFor('Circle K');
    await updateProposal(db.sql, p.id, { counterAccountId: food, description: 'Circle K Q3' });
    const edited = await proposalFor('Circle K');
    expect(edited).toMatchObject({ status: 'pending', description: 'Circle K Q3' });
    expect(counterOf(edited)).toBe(food);
    await skipProposal(db.sql, p.id);
    expect((await proposalFor('Circle K')).status).toBe('skipped');
    await rejectsWith(approveProposal(db.sql, p.id), 'invalid_input');
    await rejectsWith(approveProposal(db.sql, (await proposalFor('BE CAR')).id), 'invalid_input'); // no counter yet
    await rejectsWith(updateProposal(db.sql, (await proposalFor('BE CAR')).id, { counterAccountId: fx.acc('business', 'Chi phí:Chi phí vận hành:Công cụ').id }), 'invalid_input');
    await rejectsWith(updateProposal(db.sql, (await proposalFor('BE CAR')).id, { counterAccountId: fx.acc('personal', 'Chi phí').id }), 'invalid_input');
  });

  it('refuses an empty pattern, a broken regex, a counter in another book', async () => {
    await rejectsWith(createMatchRule(db.sql, { pattern: '  ', counterAccountId: food }), 'invalid_input');
    await rejectsWith(createMatchRule(db.sql, { pattern: '(', kind: 'regex', counterAccountId: food }), 'invalid_input');
    await rejectsWith(
      createMatchRule(db.sql, { pattern: 'x', accountId: tcb, counterAccountId: fx.acc('business', 'Chi phí:Chi phí vận hành:Công cụ').id }),
      'invalid_input',
    );
  });
});
