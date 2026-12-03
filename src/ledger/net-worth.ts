import type { Tx } from '@/src/db/client';
import { balances } from './balances';
import { LedgerError } from './errors';
import { Decimal } from './money';
import { conversionFactor, type Rate } from './prices';
import type { IsoDate } from './types';

export interface NetWorth {
  asOf: IsoDate;
  display: string;
  /** Sum of asset balances, converted. */
  assets: Decimal;
  /** Sum of liability balances, converted. Negative (liabilities carry a credit sign). */
  liabilities: Decimal;
  /** assets + liabilities, i.e. total assets − total debt. */
  netWorth: Decimal;
  /** Unconverted totals per commodity. */
  byCommodity: { commodity: string; assets: Decimal; liabilities: Decimal }[];
  /** Rates used, one per foreign commodity held. */
  rates: Rate[];
  /** Asset and liability accounts with a non-zero balance. */
  assetAccounts: number;
  liabilityAccounts: number;
}

/**
 * Consolidated net worth over both books at the end of `asOf`, shown in `display`.
 * The withdrawal pair (Vốn chủ:Rút về Cá nhân / Thu nhập:Rút từ Kinh doanh) lives in equity and
 * income, so it never enters this sum; money moved between books is counted once.
 * A foreign commodity with no rate raises `missing_rate`: the number is not guessed.
 */
export async function netWorth(sql: Tx, opts: { asOf: IsoDate; display: string }): Promise<NetWorth> {
  const rows = await sql<{ accountId: number; type: 'asset' | 'liability' }[]>`
    select id as "accountId", type from wm_accounts where type in ('asset', 'liability')`;
  const typeOf = new Map(rows.map((r) => [r.accountId, r.type]));
  const bal = (await balances(sql, { asOf: opts.asOf })).filter((b) => typeOf.has(b.accountId));

  const per = new Map<string, { assets: Decimal; liabilities: Decimal }>();
  const assetIds = new Set<number>();
  const liabilityIds = new Set<number>();
  for (const b of bal) {
    const t = per.get(b.commodity) ?? { assets: new Decimal(0), liabilities: new Decimal(0) };
    if (typeOf.get(b.accountId) === 'asset') {
      t.assets = t.assets.plus(b.amount);
      assetIds.add(b.accountId);
    } else {
      t.liabilities = t.liabilities.plus(b.amount);
      liabilityIds.add(b.accountId);
    }
    per.set(b.commodity, t);
  }

  let assets = new Decimal(0);
  let liabilities = new Decimal(0);
  const rates: Rate[] = [];
  for (const [commodity, t] of per) {
    let factor = new Decimal(1);
    if (commodity !== opts.display) {
      const conv = await conversionFactor(sql, commodity, opts.display, opts.asOf);
      if (!conv) {
        throw new LedgerError('missing_rate', `chưa có tỷ giá ${commodity}/${opts.display} đến ngày ${opts.asOf}`);
      }
      factor = conv.factor;
      rates.push(conv.rate);
    }
    assets = assets.plus(t.assets.times(factor));
    liabilities = liabilities.plus(t.liabilities.times(factor));
  }

  return {
    asOf: opts.asOf,
    display: opts.display,
    assets,
    liabilities,
    netWorth: assets.plus(liabilities),
    byCommodity: [...per].map(([commodity, t]) => ({ commodity, ...t })),
    rates,
    assetAccounts: assetIds.size,
    liabilityAccounts: liabilityIds.size,
  };
}
