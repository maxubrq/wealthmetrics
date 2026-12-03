/**
 * Idempotent seed: commodities VND/USD, the two books, and the sample account tree.
 * Run as wm_owner (MIGRATION_DATABASE_URL).
 * Nodes are matched by (book, parent, name); missing ones are created, existing ones untouched.
 * Meant for initialising a database: an account the user has renamed will be recreated under
 * its seed name on a later run.
 */
import type { Sql, Tx } from './client';
import { SEED_BOOKS, SEED_COMMODITIES, type SeedNode, type SeedRoot } from './seed-tree';
import type { AccountType } from '@/src/ledger/types';

export async function seed(sql: Sql): Promise<{ accountsCreated: number }> {
  let accountsCreated = 0;

  const run = async (tx: Tx) => {
    // Every wm_ table has FORCE ROW LEVEL SECURITY and policies only for wm_app / wm_backup, so even
    // the owner cannot write. Lift FORCE for this transaction only: ALTER TABLE takes an exclusive
    // lock and is transactional, so no other session ever sees the tables unforced.
    const forced = await tx<{ name: string }[]>`
      select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'wm\\_%' and c.relforcerowsecurity`;
    for (const { name } of forced) await tx.unsafe(`alter table public."${name}" no force row level security`);

    for (const c of SEED_COMMODITIES) {
      await tx`
        insert into wm_commodities (code, name, kind, decimals)
        values (${c.code}, ${c.name}, ${c.kind}, ${c.decimals})
        on conflict (code) do nothing`;
    }

    for (const book of SEED_BOOKS) {
      await tx`
        insert into wm_books (code, name, base_currency)
        values (${book.code}, ${book.name}, ${book.baseCurrency})
        on conflict (code) do nothing`;
      const [row] = await tx<{ id: number }[]>`select id from wm_books where code = ${book.code}`;
      if (!row) throw new Error(`book ${book.code} missing after insert`);

      const visit = async (node: SeedNode, type: AccountType, parentId: number | null, order: number) => {
        const placeholder = Boolean(node.placeholder || node.children);
        const existing = await tx<{ id: number }[]>`
          select id from wm_accounts
          where book_id = ${row.id} and parent_id is not distinct from ${parentId} and name = ${node.name}`;
        let id = existing[0]?.id;
        if (id === undefined) {
          const [created] = await tx<{ id: number }[]>`
            insert into wm_accounts
              (book_id, parent_id, name, type, subtype, currency, institution, is_placeholder, sort_order)
            values (${row.id}, ${parentId}, ${node.name}, ${type}, ${node.subtype ?? 'other'},
                    ${node.currency ?? null}, ${node.institution ?? null}, ${placeholder}, ${order})
            returning id`;
          if (!created) throw new Error(`insert of ${node.name} returned nothing`);
          id = created.id;
          accountsCreated++;
        }
        let i = 0;
        for (const child of node.children ?? []) await visit(child, type, id, i++);
      };

      let i = 0;
      for (const root of book.roots as SeedRoot[]) await visit(root, root.type, null, i++);
    }

    for (const { name } of forced) await tx.unsafe(`alter table public."${name}" force row level security`);
  };

  await sql.begin(run);
  return { accountsCreated };
}
