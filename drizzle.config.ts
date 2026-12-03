import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  // Migrations run as wm_owner only; the runtime DATABASE_URL (wm_app) cannot do DDL.
  dbCredentials: { url: process.env.MIGRATION_DATABASE_URL ?? '' },
  migrations: { table: 'drizzle_migrations', schema: 'public' },
});
