import { beforeAll, describe, expect, it } from 'vitest';
import { recordTransaction, type TransactionInput } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
let input: (key: string, source?: string) => TransactionInput;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  const cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
  const food = fx.acc('personal', 'Chi phí:Ăn uống').id;
  input = (key, source = 'csv:techcombank') => ({
    bookId: fx.personal.id,
    occurredOn: '2026-12-02',
    description: 'Highlands Coffee',
    source,
    idempotencyKey: key,
    postings: [
      { accountId: food, amount: '69000', commodity: 'VND' },
      { accountId: cash, amount: '-69000', commodity: 'VND' },
    ],
  });
});

const count = async (key: string) =>
  (await db.sql<{ n: number }[]>`select count(*)::int as n from wm_transactions where idempotency_key = ${key}`)[0]?.n;

describe('idempotency', () => {
  it('a repeated (source, key) writes nothing and returns the first entry', async () => {
    const a = await recordTransaction(db.sql, input('FT2612020001'));
    const b = await recordTransaction(db.sql, input('FT2612020001'));
    expect(a.created).toBe(true);
    expect(b).toEqual({ id: a.id, created: false });
    expect(await count('FT2612020001')).toBe(1);
    const lines = await db.sql`select 1 from wm_postings where transaction_id = ${a.id}`;
    expect(lines.length).toBe(2);
  });

  it('concurrent repeats still produce one entry', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => recordTransaction(db.sql, input('FT-RACE'))));
    expect(results.filter((r) => r.created).length).toBe(1);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(await count('FT-RACE')).toBe(1);
  });

  it('the database refuses a duplicate written with plain SQL', async () => {
    await recordTransaction(db.sql, input('FT-RAW'));
    await rejectsWith(
      db.sql`insert into wm_transactions (book_id, occurred_on, description, source, idempotency_key)
             values (${fx.personal.id}, '2026-12-02', 'dup', 'csv:techcombank', 'FT-RAW')`,
      '23505',
    );
  });

  it('the same key from another source is a different entry', async () => {
    const a = await recordTransaction(db.sql, input('SAME', 'csv:vib'));
    const b = await recordTransaction(db.sql, input('SAME', 'csv:leobank'));
    expect(a.id).not.toBe(b.id);
    expect(b.created).toBe(true);
  });
});
