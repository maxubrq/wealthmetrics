import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import path from 'node:path';
import { createSql } from './client';

export const MIGRATIONS_FOLDER = path.join(process.cwd(), 'drizzle');

export async function runMigrations(url: string): Promise<void> {
  const sql = createSql(url, { max: 1 });
  try {
    await migrate(drizzle(sql), {
      migrationsFolder: MIGRATIONS_FOLDER,
      migrationsTable: 'drizzle_migrations',
      migrationsSchema: 'public',
    });
  } finally {
    await sql.end();
  }
}
