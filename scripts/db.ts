/**
 * `npm run db:migrate` / `db:seed` / `db:check` as wm_owner, via MIGRATION_DATABASE_URL (.env.local).
 * db:check reads the catalog only and lists every CLAUDE.md rule-7 problem (none = exit 0).
 */
import { config } from 'dotenv';
import { catalogProblems } from '../src/db/catalog';
import { createSql } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { seed } from '../src/db/seed';

config({ path: '.env.local', quiet: true });
config({ quiet: true });

async function main() {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is not set (wm_owner; see docs/DEPLOY.md)');
  const cmd = process.argv[2];
  if (cmd === 'migrate') {
    await runMigrations(url);
    console.log('migrations applied');
  } else if (cmd === 'seed') {
    const sql = createSql(url, { max: 1 });
    try {
      const r = await seed(sql);
      console.log(`seed: ${r.accountsCreated} account(s) created`);
    } finally {
      await sql.end();
    }
  } else if (cmd === 'check') {
    const sql = createSql(url, { max: 1 });
    try {
      const problems = await catalogProblems(sql);
      for (const p of problems) console.log(`LỖI  ${p}`);
      console.log(problems.length === 0 ? 'roles, grants, RLS: ĐẠT' : `${problems.length} problem(s)`);
      if (problems.length > 0) process.exitCode = 1;
    } finally {
      await sql.end();
    }
  } else {
    throw new Error(`unknown command: ${cmd ?? '(none)'}`);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
