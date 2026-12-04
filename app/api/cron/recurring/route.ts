/**
 * Daily: turn recurring payments that fell due into review-inbox proposals (SPEC "Khoản định kỳ").
 * Outside Basic Auth (proxy.ts); authenticates with CRON_SECRET. Idempotent: running it twice
 * the same day creates nothing new.
 */
import { getSql } from '@/src/db/client';
import { runRecurring } from '@/src/ledger';
import { cronAuthorized } from '@/src/lib/cron';
import { todayVN } from '@/src/lib/dates';

export async function GET(request: Request): Promise<Response> {
  if (!cronAuthorized(request.headers.get('authorization'), process.env.CRON_SECRET)) {
    return new Response('unauthorized', { status: 401 });
  }
  const today = todayVN();
  const result = await runRecurring(getSql(), today);
  return Response.json({ today, ...result });
}
