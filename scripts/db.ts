/** `npm run db:migrate` / `npm run db:seed` against DATABASE_URL (.env.local). */
import { config } from 'dotenv';
import { createSql } from '../src/db/client';
import { runMigrations } from '../src/db/migrate';
import { seed } from '../src/db/seed';

config({ path: '.env.local', quiet: true });
config({ quiet: true });

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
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
  } else {
    throw new Error(`unknown command: ${cmd ?? '(none)'}`);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
