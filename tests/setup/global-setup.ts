/**
 * Real Postgres, no mocks (CLAUDE.md rule 8). Builds `wm_template` once, the way production is
 * built: roles exist first, migrations and seed run as wm_owner. Each test file then clones it
 * (CREATE DATABASE … TEMPLATE), so files are isolated and commit for real, which is what deferred
 * constraint triggers need. Tests talk to the clone as wm_app, the runtime role.
 *
 * TEST_DATABASE_URL points at an admin (superuser) database on the server, default
 * postgres://localhost:5432/postgres. The admin connection only creates roles and databases.
 */
import { config } from 'dotenv';
import type { TestProject } from 'vitest/node';
import { createSql, type Sql } from '../../src/db/client';
import { runMigrations } from '../../src/db/migrate';
import { seed } from '../../src/db/seed';
import { asRole, TEMPLATE_DB, TEST_ROLES, withDatabase } from '../helpers/urls';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
  }
}

/** Same statements as docs/DEPLOY.md step 2, with test passwords. */
export async function ensureRoles(admin: Sql): Promise<void> {
  for (const [role, password] of Object.entries(TEST_ROLES)) {
    const [exists] = await admin<{ n: number }[]>`select count(*)::int as n from pg_roles where rolname = ${role}`;
    if (!exists?.n) {
      await admin.unsafe(
        `create role ${role} login password '${password}' nosuperuser nocreatedb nocreaterole noinherit nobypassrls`,
      );
    }
  }
}

/** Schema access for a fresh database (DEPLOY.md step 2). */
export async function grantSchema(sql: Sql, database: string): Promise<void> {
  // drizzle's migrator runs CREATE SCHEMA IF NOT EXISTS, which needs CREATE on the database.
  await sql.unsafe(`grant create on database "${database}" to wm_owner`);
  await sql.unsafe(`revoke create on schema public from public`);
  await sql.unsafe(`grant usage, create on schema public to wm_owner`);
  await sql.unsafe(`grant usage on schema public to wm_app, wm_backup`);
}

export default async function setup(project: TestProject) {
  config({ path: '.env.test', quiet: true });
  const adminUrl = process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/postgres';
  const admin = createSql(adminUrl, { max: 1 });
  try {
    await ensureRoles(admin);
    // Leftovers from an interrupted run.
    const stale = await admin<{ datname: string }[]>`
      select datname from pg_database where datname like 'wm\\_t\\_%' or datname = ${TEMPLATE_DB}`;
    for (const { datname } of stale) await admin.unsafe(`drop database if exists "${datname}" with (force)`);
    await admin.unsafe(`create database "${TEMPLATE_DB}"`);
  } finally {
    await admin.end();
  }

  const templateUrl = withDatabase(adminUrl, TEMPLATE_DB);
  const templateAdmin = createSql(templateUrl, { max: 1 });
  try {
    await grantSchema(templateAdmin, TEMPLATE_DB);
  } finally {
    await templateAdmin.end();
  }

  const ownerUrl = asRole(templateUrl, 'wm_owner');
  await runMigrations(ownerUrl);
  const owner = createSql(ownerUrl, { max: 1 });
  try {
    await seed(owner);
  } finally {
    await owner.end();
  }

  project.provide('adminUrl', adminUrl);
}
