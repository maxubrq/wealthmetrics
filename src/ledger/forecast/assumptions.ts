/** Growth assumptions per kind of holding (SPEC "Dự báo 31/12"): an annual rate applied to today's value. */
import type { Sql, Tx } from '@/src/db/client';
import { LedgerError } from '../errors';
import { Decimal, dec, toDb } from '../money';
import type { CommodityInfo } from '../valuation';

type Kind = CommodityInfo['kind'];

export const ASSUMPTION_KINDS: readonly Kind[] = ['stock', 'etf', 'fund', 'bond', 'crypto', 'metal', 'other'];

export async function listAssumptions(sql: Tx): Promise<{ kind: Kind; annualRate: Decimal }[]> {
  const rows = await sql<{ kind: Kind; annualRate: string }[]>`
    select kind, annual_rate::text as "annualRate" from wm_forecast_assumptions order by kind`;
  return rows.map((r) => ({ kind: r.kind, annualRate: dec(r.annualRate) }));
}

export async function setAssumption(sql: Sql, kind: string, annualRate: Decimal): Promise<void> {
  if (!(ASSUMPTION_KINDS as readonly string[]).includes(kind)) {
    throw new LedgerError('invalid_input', `không đặt giả định tăng giá cho loại "${kind}"`);
  }
  if (!annualRate.isFinite() || annualRate.abs().gt(1)) {
    throw new LedgerError('invalid_input', 'tỷ lệ tăng giá hằng năm phải trong khoảng −100 % đến 100 %');
  }
  await sql`
    insert into wm_forecast_assumptions (kind, annual_rate) values (${kind}, ${toDb(annualRate)})
    on conflict (kind) do update set annual_rate = excluded.annual_rate`;
}
