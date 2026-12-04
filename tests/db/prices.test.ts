import { beforeAll, describe, expect, it } from 'vitest';
import {
  buy,
  createAccount,
  Decimal,
  ensureInstrument,
  getRate,
  netWorth,
  setManualPrice,
  setManualRate,
  setOpeningBalance,
  stalePrices,
} from '@/src/ledger';
import { runPriceUpdate } from '@/src/prices/run';
import type { Fetch } from '@/src/prices/sources';
import { setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
const d = (s: string) => new Decimal(s);
const TODAY = '2026-12-04';

/** A fake network: URL fragment → body, or an error. Never touches the real sources. */
function fakeFetch(routes: Record<string, string | Error>): Fetch & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const hit = Object.entries(routes).find(([k]) => url.includes(k));
    if (!hit) return new Response('<!DOCTYPE html>Just a moment...', { status: 403 });
    if (hit[1] instanceof Error) throw hit[1];
    return new Response(hit[1], { status: 200 });
  }) as Fetch & { calls: string[] };
  f.calls = calls;
  return f;
}

const VCB = `<ExrateList><DateTime>12/4/2026 9:00:00 AM</DateTime><Exrate CurrencyCode="USD" Buy="25,100.00" Transfer="25,130.00" Sell="25,500.00" /></ExrateList>`;
const VNDIRECT = JSON.stringify({ data: [{ code: 'FPT', date: '2026-12-03', close: 46.1 }] });
const COINGECKO = JSON.stringify({ bitcoin: { usd: 50000, last_updated_at: 1796352006 } });

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  const tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  await setOpeningBalance(db.sql, { accountId: tcb, amount: d('500000000'), asOf: '2025-12-31' });
  await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: '2026-11-01', price: d('25000') });
  await ensureInstrument(db.sql, { code: 'FPT', name: 'FPT', kind: 'stock', quote: 'VND' });
  await ensureInstrument(db.sql, { code: 'SJC', name: 'Vàng SJC', kind: 'metal', quote: 'VND', unit: 'lượng' });
  await ensureInstrument(db.sql, { code: 'BTC', name: 'Bitcoin', kind: 'crypto', quote: 'USD' });
  const acc = (await createAccount(db.sql, { parentId: fx.acc('personal', 'Tài sản:Đầu tư').id, name: 'Danh mục', subtype: 'investment' })).id;
  await buy(db.sql, { accountId: acc, cashAccountId: tcb, commodity: 'FPT', quantity: d('100'), price: d('40000'), occurredOn: '2026-10-01' });
  await buy(db.sql, { accountId: acc, cashAccountId: tcb, commodity: 'SJC', quantity: d('1'), price: d('120000000'), occurredOn: '2026-10-01' });
});

describe('the price job', () => {
  it('takes the first source that answers, logs failures, and keeps the old price when all fail', async () => {
    const f = fakeFetch({ vietcombank: VCB, vndirect: VNDIRECT, coingecko: COINGECKO, 'edge-api.pnj.io': new Error('network down') });
    const r = await runPriceUpdate(db.sql, { today: TODAY, fetch: f });
    expect(r.fx).toMatchObject({ provider: 'vcb', rows: 1, error: null });
    const byCode = Object.fromEntries(r.items.map((i) => [i.commodity, i]));
    // VPS answers with a challenge page, VNDirect has it.
    expect(byCode.FPT).toMatchObject({ ok: true, provider: 'vndirect' });
    expect(byCode.BTC).toMatchObject({ ok: true, provider: 'coingecko' });
    // SJC is blocked, PNJ is down: logged, no price written.
    expect(byCode.SJC).toMatchObject({ ok: false, provider: null });
    expect(byCode.SJC?.error).toContain('pnj');
    const log = await db.sql<{ provider: string; commodity: string | null; ok: boolean }[]>`select provider, commodity, ok from wm_price_fetches order by id`;
    expect(log).toContainEqual({ provider: 'vcb', commodity: null, ok: true });
    expect(log).toContainEqual({ provider: 'vndirect', commodity: 'FPT', ok: true });
    expect(log).toContainEqual({ provider: 'pnj', commodity: 'SJC', ok: false });

    // The page still values gold at the last price it had (the purchase), flagged as stale.
    const nw = await netWorth(db.sql, { asOf: TODAY, display: 'VND' });
    expect(nw.prices.find((p) => p.commodity === 'SJC')).toMatchObject({ source: 'trade', onDate: '2026-10-01', ageDays: 64 });
    expect(nw.prices.find((p) => p.commodity === 'FPT')).toMatchObject({ source: 'provider', onDate: '2026-12-03' });
    expect(stalePrices(nw).map((s) => [s.commodity, s.kind])).toEqual([['SJC', 'price']]);
  });

  it('a manual price beats the provider on the same day', async () => {
    expect((await getRate(db.sql, 'USD', 'VND', TODAY))?.source).toBe('provider');
    await setManualRate(db.sql, { commodity: 'USD', quote: 'VND', onDate: TODAY, price: d('25200') });
    await setManualPrice(db.sql, { commodity: 'FPT', onDate: '2026-12-03', price: d('47000') });
    const rate = await getRate(db.sql, 'USD', 'VND', TODAY);
    expect([rate?.source, rate?.price.toFixed()]).toEqual(['manual', '25200']);
    const nw = await netWorth(db.sql, { asOf: TODAY, display: 'VND' });
    expect(nw.prices.find((p) => p.commodity === 'FPT')).toMatchObject({ source: 'manual' });
    // Running the job again does not overwrite it.
    await runPriceUpdate(db.sql, { today: TODAY, fetch: fakeFetch({ vietcombank: VCB }) });
    expect((await getRate(db.sql, 'USD', 'VND', TODAY))?.source).toBe('manual');
  });

  it('weekly groups wait 7 days after a success; failures are retried the next run; force runs everything', async () => {
    const next = new Date(Date.now() + 86_400_000);
    const f = fakeFetch({ vietcombank: VCB });
    const r = await runPriceUpdate(db.sql, { today: '2026-12-05', fetch: f, now: next });
    const byCode = Object.fromEntries(r.items.map((i) => [i.commodity, i]));
    expect(byCode.FPT).toMatchObject({ skipped: true });
    expect(byCode.BTC).toMatchObject({ skipped: true });
    expect(byCode.SJC).toMatchObject({ ok: false });
    expect(f.calls.some((u) => u.includes('coingecko'))).toBe(false);

    const g = fakeFetch({ vietcombank: VCB, coingecko: COINGECKO });
    await runPriceUpdate(db.sql, { today: '2026-12-05', fetch: g, now: next, force: true });
    expect(g.calls.some((u) => u.includes('coingecko'))).toBe(true);
  });

  it('a source that throws or answers garbage never breaks the run', async () => {
    const r = await runPriceUpdate(db.sql, { today: TODAY, fetch: fakeFetch({ vietcombank: new Error('ECONNRESET'), 'open.er-api': 'not json' }), force: true });
    expect(r.fx.provider).toBeNull();
    expect(r.fx.error).toBeTruthy();
    expect(r.items.every((i) => i.ok === false)).toBe(true);
  });
});
