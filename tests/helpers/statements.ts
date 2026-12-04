import type { Sql } from '@/src/db/client';
import { importStatement, type ImportResult } from '@/src/ledger';

/** [date, amount, description, ref?, balance?, fee?] — synthetic statement rows, made-up numbers. */
export type Row = [string, string, string, string?, string?, string?];

const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** A statement in the app's standard CSV format. */
export function csv(rows: Row[]): Uint8Array {
  const lines = ['ngay,so_tien,mo_ta,ma_gd,so_du,phi', ...rows.map((r) => [r[0], r[1], r[2], r[3] ?? '', r[4] ?? '', r[5] ?? ''].map(q).join(','))];
  return new TextEncoder().encode(`${lines.join('\n')}\n`);
}

export function importRows(sql: Sql, accountId: number, rows: Row[], fileName = 'test.csv'): Promise<ImportResult> {
  return importStatement(sql, { parserId: 'csv', accountId, fileName, bytes: csv(rows) });
}

export async function count(sql: Sql, table: string, where = 'true'): Promise<number> {
  const [r] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${table} where ${where}`);
  return r?.n ?? 0;
}
