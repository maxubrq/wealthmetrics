/**
 * Idempotent seed: commodities VND/USD, the two books, and the sample account tree.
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
  };

  await sql.begin(run);
  return { accountsCreated };
}
