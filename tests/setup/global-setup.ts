/**
 * Real Postgres, no mocks (CLAUDE.md rule 8). Builds `wm_template` once: migrations + seed.
 * Each test file then clones it (CREATE DATABASE … TEMPLATE), so files are isolated and commit
 * for real, which is what deferred constraint triggers need.
 *
 * TEST_DATABASE_URL points at an admin database on the server, default postgres://localhost:5432/postgres.
 */
import { config } from 'dotenv';
import type { TestProject } from 'vitest/node';
import { createSql } from '../../src/db/client';
import { runMigrations } from '../../src/db/migrate';
import { seed } from '../../src/db/seed';
import { TEMPLATE_DB, withDatabase } from '../helpers/urls';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
  }
}

export default async function setup(project: TestProject) {
  config({ path: '.env.test', quiet: true });
  const adminUrl = process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/postgres';
  const admin = createSql(adminUrl, { max: 1 });
  try {
    // Leftovers from an interrupted run.
    const stale = await admin<{ datname: string }[]>`
      select datname from pg_database where datname like 'wm\\_t\\_%' or datname = ${TEMPLATE_DB}`;
    for (const { datname } of stale) await admin.unsafe(`drop database if exists "${datname}" with (force)`);
    await admin.unsafe(`create database "${TEMPLATE_DB}"`);
  } finally {
    await admin.end();
  }

  const templateUrl = withDatabase(adminUrl, TEMPLATE_DB);
  await runMigrations(templateUrl);
  const sql = createSql(templateUrl, { max: 1 });
  try {
    await seed(sql);
  } finally {
    await sql.end();
  }

  project.provide('adminUrl', adminUrl);
}
