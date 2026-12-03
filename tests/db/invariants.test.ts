/**
 * Invariant: every posted entry sums to 0 per (book, commodity), enforced by Postgres at COMMIT.
 */
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { Decimal, recordTransaction, type Account } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { insertRaw, loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
});

type Line = [accountId: number, amount: string, commodity: string];
interface Gen {
  bookId: number;
  occurredOn: string;
  lines: Line[];
}

const COMMODITIES = ['VND', 'USD'] as const;
/** Up to 10 integer digits and 8 decimals, never zero. */
const amountArb = fc
  .bigInt({ min: -(10n ** 18n), max: 10n ** 18n })
  .filter((n) => n !== 0n)
  .map((n) => new Decimal(n.toString()).div(1e8));

function txnArb(leaves: Account[], bookIds: number[]): fc.Arbitrary<Gen> {
  const group = (bookId: number, commodity: string) => {
    const usable = leaves.filter((a) => a.bookId === bookId && (a.currency === null || a.currency === commodity));
    return fc
      .array(fc.tuple(fc.constantFrom(...usable), amountArb), { minLength: 1, maxLength: 4 })
      .chain((head) =>
        fc.constantFrom(...usable).map((last) => {
          const total = head.reduce((s, [, a]) => s.plus(a), new Decimal(0));
          // The closing line balances the group; if the head already sums to 0, add a pair.
          const tail: [Account, Decimal][] = total.isZero()
            ? [
                [last, new Decimal('1')],
                [last, new Decimal('-1')],
              ]
            : [[last, total.negated()]];
          return [...head, ...tail].map(([a, amt]): Line => [a.id, amt.toFixed(), commodity]);
        }),
      );
  };
  return fc
    .record({
      books: fc.subarray(bookIds, { minLength: 1 }),
      commodities: fc.subarray([...COMMODITIES], { minLength: 1 }),
      day: fc.integer({ min: 1, max: 28 }),
      month: fc.integer({ min: 1, max: 12 }),
    })
    .chain(({ books, commodities, day, month }) =>
      fc
        .tuple(...books.flatMap((b) => commodities.map((c) => group(b, c))))
        .map((groups) => ({
          bookId: books[0] ?? bookIds[0] ?? 0,
          occurredOn: `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
          lines: groups.flat(),
        })),
    );
}

async function unbalancedGroups(): Promise<number> {
  const rows = await db.sql`
    select p.transaction_id, a.book_id, p.commodity
    from wm_postings p
    join wm_transactions t on t.id = p.transaction_id
    join wm_accounts a on a.id = p.account_id
    where t.status = 'posted'
    group by p.transaction_id, a.book_id, p.commodity
    having sum(p.amount) <> 0`;
  return rows.length;
}

describe('balance invariant', () => {
  it('thousands of random entries, including cross-book ones: every entry and every book sums to 0', async () => {
    const leaves = fx.accounts.filter((a) => !a.isPlaceholder);
    const gens = fc.sample(txnArb(leaves, [fx.personal.id, fx.business.id]), { numRuns: 3000, seed: 20261203 });
    let rejected = 0;
    let crossBook = 0;

    // A few writers in parallel, like real traffic.
    const queue = gens.map((g, i) => ({ g, i }));
    const worker = async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const { g, i } = item;
        const books = new Set(g.lines.map(([id]) => leaves.find((a) => a.id === id)?.bookId));
        if (books.size > 1) crossBook++;
        if (i % 10 === 9) {
          // Every 10th entry: knock one line off by 1e-8 and write it with raw SQL. Must be refused.
          const nudge = (a: string) => {
            const up = new Decimal(a).plus('0.00000001');
            return (up.isZero() ? new Decimal(a).minus('0.00000001') : up).toFixed();
          };
          const lines = g.lines.map((l, k): Line => (k === 0 ? [l[0], nudge(l[1]), l[2]] : l));
          await rejectsWith(insertRaw(db.sql, { bookId: g.bookId, description: `bad-${i}`, lines }), 'WM001');
          rejected++;
        } else {
          const r = await recordTransaction(db.sql, {
            bookId: g.bookId,
            occurredOn: g.occurredOn,
            description: `random-${i}`,
            source: 'test',
            idempotencyKey: `random-${i}`,
            postings: g.lines.map(([accountId, amount, commodity]) => ({ accountId, amount, commodity })),
          });
          expect(r.created).toBe(true);
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    expect(rejected).toBe(300);
    expect(crossBook).toBeGreaterThan(500);
    const [{ n } = { n: -1 }] = await db.sql<{ n: number }[]>`
      select count(*)::int as n from wm_transactions where description like 'random-%' and status = 'posted'`;
    expect(n).toBe(2700);
    const [{ bad } = { bad: -1 }] = await db.sql<{ bad: number }[]>`
      select count(*)::int as bad from wm_transactions where description like 'bad-%'`;
    expect(bad).toBe(0);

    expect(await unbalancedGroups()).toBe(0);
    const totals = await db.sql<{ book_id: number; commodity: string; total: string }[]>`
      select a.book_id, p.commodity, sum(p.amount)::text as total
      from wm_postings p join wm_accounts a on a.id = p.account_id
      join wm_transactions t on t.id = p.transaction_id and t.status = 'posted'
      group by a.book_id, p.commodity`;
    expect(totals.length).toBeGreaterThan(0);
    for (const t of totals) expect(new Decimal(t.total).isZero()).toBe(true);
  });

  it('rejects an unbalanced entry at commit, bypassing the ledger module, and leaves nothing behind', async () => {
    const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
    const cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
    const err = await rejectsWith(
      insertRaw(db.sql, {
        bookId: fx.personal.id,
        description: 'lệch',
        lines: [
          [cash, '5000000', 'VND'],
          [tcb, '-4999999', 'VND'],
        ],
      }),
      'WM001',
    );
    expect(err.message).toMatch(/unbalanced/);
    const rows = await db.sql`select 1 from wm_transactions where description = 'lệch'`;
    expect(rows.length).toBe(0);
  });

  it('rejects an unbalanced entry through the ledger module too', async () => {
    const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
    const cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
    await rejectsWith(
      recordTransaction(db.sql, {
        bookId: fx.personal.id,
        occurredOn: '2026-12-01',
        description: 'lệch qua ledger',
        source: 'test',
        postings: [
          { accountId: cash, amount: '5000000', commodity: 'VND' },
          { accountId: tcb, amount: '-4000000', commodity: 'VND' },
        ],
      }),
      'unbalanced',
    );
  });

  it('rejects a posted entry with a single line', async () => {
    const cash = fx.acc('personal', 'Tài sản:Tiền:Tiền mặt VND').id;
    // A single line can only sum to 0 if it is 0, which the column check refuses; use two lines
    // and delete one inside the same transaction instead.
    await rejectsWith(
      db.sql.begin(async (tx) => {
        const [t] = await tx<{ id: number }[]>`
          insert into wm_transactions (book_id, occurred_on, description, source)
          values (${fx.personal.id}, '2026-01-01', 'một dòng', 'raw') returning id`;
        await tx`insert into wm_postings (transaction_id, line_no, account_id, amount, commodity)
                 values (${t?.id ?? 0}, 1, ${cash}, 0.5, 'VND')`;
        await tx`update wm_transactions set status = 'posted' where id = ${t?.id ?? 0}`;
      }),
      'WM001',
    );
  });

  it('rejects an entry that balances overall but not inside each book', async () => {
    const payoneer = fx.acc('business', 'Tài sản:Số dư chờ rút:Payoneer').id;
    const vibUsd = fx.acc('personal', 'Tài sản:Tiền:VIB USD').id;
    await rejectsWith(
      insertRaw(db.sql, {
        bookId: fx.business.id,
        description: 'liên sổ thiếu cặp rút vốn',
        lines: [
          [payoneer, '-1000', 'USD'],
          [vibUsd, '1000', 'USD'],
        ],
      }),
      'WM001',
    );
  });

  it('accepts a cross-book withdrawal that balances inside each book', async () => {
    const id = await insertRaw(db.sql, {
      bookId: fx.business.id,
      description: 'Rút Payoneer về VIB USD',
      lines: [
        [fx.acc('business', 'Tài sản:Số dư chờ rút:Payoneer').id, '-8380', 'USD'],
        [fx.acc('business', 'Chi phí:Phí chuyển tiền:Payoneer').id, '83.8', 'USD'],
        [fx.acc('business', 'Vốn chủ:Rút về Cá nhân').id, '8296.2', 'USD'],
        [fx.acc('personal', 'Tài sản:Tiền:VIB USD').id, '8296.2', 'USD'],
        [fx.acc('personal', 'Thu nhập:Rút từ Kinh doanh').id, '-8296.2', 'USD'],
      ],
    });
    expect(id).toBeGreaterThan(0);
  });
});
