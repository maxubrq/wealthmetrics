/**
 * Test-restore a backup made by scripts/backup.sh into a new, empty local database, then check the
 * ledger invariants and that the contents match the manifest written at backup time.
 *
 *   npm run backup:restore -- <wealthmetrics-….tar.age> [--identity <age key file>] [--drop]
 *
 *   --identity  age private key (default: $AGE_IDENTITY, else ~/.config/age/wealthmetrics.txt)
 *   --drop      drop the restored database after checking (default: keep it for inspection)
 *   RESTORE_ADMIN_URL  local superuser database (default postgres://localhost:5432/postgres)
 *
 * Exit code 0 only if every check passes.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createSql, type Sql } from '../src/db/client';

const ROLES = ['wm_owner', 'wm_app', 'wm_backup'] as const;

interface Manifest {
  created_at: string;
  server_version: string;
  ledger: unknown;
}

function run(cmd: string, args: string[]): void {
  execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
}

function withDatabase(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/** JSON with object keys sorted, so two manifests compare by content. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

async function sqlFile(sql: Sql, file: string) {
  return sql.unsafe(readFileSync(path.join(process.cwd(), 'scripts', 'sql', file), 'utf8'));
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { identity: { type: 'string' }, drop: { type: 'boolean', default: false } },
  });
  const file = positionals[0];
  if (!file) {
    console.error('usage: npm run backup:restore -- <backup.tar.age> [--identity key.txt] [--drop]');
    return 2;
  }
  const identity =
    values.identity ?? process.env.AGE_IDENTITY ?? path.join(homedir(), '.config', 'age', 'wealthmetrics.txt');
  const adminUrl = process.env.RESTORE_ADMIN_URL ?? 'postgres://localhost:5432/postgres';

  const work = mkdtempSync(path.join(tmpdir(), 'wm-restore-'));
  try {
    // 1. Decrypt and unpack.
    run('age', ['--decrypt', '--identity', identity, '--output', path.join(work, 'backup.tar'), file]);
    run('tar', ['-xf', path.join(work, 'backup.tar'), '-C', work]);
    const manifest = JSON.parse(readFileSync(path.join(work, 'manifest.json'), 'utf8')) as Manifest;
    console.log(`backup of ${manifest.created_at}, server ${manifest.server_version}`);

    // 2. An empty database. Policies name the wm_ roles, so they must exist (no login needed).
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    const dbName = `wm_restore_${stamp}`;
    const admin = createSql(adminUrl, { max: 1 });
    try {
      for (const role of ROLES) {
        const [r] = await admin<{ n: number }[]>`select count(*)::int as n from pg_roles where rolname = ${role}`;
        if (!r?.n) await admin.unsafe(`create role ${role} nologin`);
      }
      await admin.unsafe(`create database "${dbName}"`);
    } finally {
      await admin.end();
    }
    const url = withDatabase(adminUrl, dbName);
    console.log(`restoring into ${dbName}`);

    // 3. Restore. Objects end up owned by the local superuser; grants are not restored (local copy).
    const target = createSql(url, { max: 1 });
    let failed = 0;
    try {
      await target.unsafe('drop schema if exists public cascade');
      run('pg_restore', [
        '--exit-on-error',
        '--single-transaction',
        '--no-owner',
        '--no-acl',
        '--dbname',
        url,
        path.join(work, 'dump.pgc'),
      ]);

      // 4. Same manifest as at backup time.
      const [m] = await sqlFile(target, 'manifest.sql');
      const restored = JSON.parse(String(Object.values(m ?? {})[0])) as unknown;
      const same = canonical(restored) === canonical(manifest.ledger);
      console.log(`${same ? 'ĐẠT ' : 'LỖI '} contents match the backup manifest`);
      if (!same) {
        failed++;
        console.log(`      backup:   ${canonical(manifest.ledger)}`);
        console.log(`      restored: ${canonical(restored)}`);
      }

      // 5. Ledger invariants.
      const checks = (await sqlFile(target, 'verify-ledger.sql')) as unknown as { check: string; ok: boolean; detail: string }[];
      for (const c of checks) {
        console.log(`${c.ok ? 'ĐẠT ' : 'LỖI '} ${c.check}${c.detail ? `: ${c.detail}` : ''}`);
        if (!c.ok) failed++;
      }
      console.log(`      ${JSON.stringify(restored)}`);
    } finally {
      await target.end();
    }

    if (values.drop) {
      const a = createSql(adminUrl, { max: 1 });
      try {
        await a.unsafe(`drop database "${dbName}" with (force)`);
      } finally {
        await a.end();
      }
      console.log(`dropped ${dbName}`);
    } else {
      console.log(`kept ${dbName} (drop it with: dropdb ${dbName})`);
    }

    console.log(failed === 0 ? 'Khôi phục thử: bất biến ĐẠT' : `Khôi phục thử: ${failed} kiểm tra LỖI`);
    return failed === 0 ? 0 : 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
