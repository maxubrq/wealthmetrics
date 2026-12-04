/**
 * Daily: exchange rates, and the weekly price groups whose last success is over 7 days old (SPEC
 * "Đầu tư và cập nhật giá"). Outside Basic Auth (proxy.ts); authenticates with CRON_SECRET. A
 * failing source is logged in wm_price_fetches and the old price stays; the job itself never fails
 * because of one.
 */
import { getSql } from '@/src/db/client';
import { cronAuthorized } from '@/src/lib/cron';
import { todayVN } from '@/src/lib/dates';
import { runPriceUpdate } from '@/src/prices/run';

export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  if (!cronAuthorized(request.headers.get('authorization'), process.env.CRON_SECRET)) {
    return new Response('unauthorized', { status: 401 });
  }
  const today = todayVN();
  const result = await runPriceUpdate(getSql(), { today, alphaVantageKey: process.env.ALPHA_VANTAGE_KEY });
  return Response.json({ today, ...result });
}
