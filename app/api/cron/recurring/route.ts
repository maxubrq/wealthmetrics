/**
 * Daily: turn recurring payments that fell due into review-inbox proposals (SPEC "Khoản định kỳ"),
 * book month-end interest accruals, and put interest dates, coupons, maturities and loan
 * instalments due within 31 days into the inbox (SPEC "Lãi dồn tích", "Cho vay").
 * Outside Basic Auth (proxy.ts); authenticates with CRON_SECRET. Idempotent: running it twice
 * the same day creates nothing new.
 */
import { getSql } from '@/src/db/client';
import { runRecurring, runSchedules } from '@/src/ledger';
import { cronAuthorized } from '@/src/lib/cron';
import { todayVN } from '@/src/lib/dates';

export async function GET(request: Request): Promise<Response> {
  if (!cronAuthorized(request.headers.get('authorization'), process.env.CRON_SECRET)) {
    return new Response('unauthorized', { status: 401 });
  }
  const today = todayVN();
  const sql = getSql();
  const result = await runRecurring(sql, today);
  const schedules = await runSchedules(sql, today);
  return Response.json({ today, ...result, schedules });
}
