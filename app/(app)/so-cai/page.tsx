import { connection } from 'next/server';
import { Suspense } from 'react';
import { reverseAction } from '../actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Frame, FrameSkeleton, LedgerActions, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { Decimal, listAccounts, listBooks, listTransactions, type Account, type TransactionView } from '@/src/ledger';
import { todayVN, timeVN } from '@/src/lib/dates';
import { Inbox } from './Inbox';
import { formatDate, formatExact, formatShortDate, tableDecimals, unitOf } from '@/src/lib/format';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<FrameSkeleton active="ledger" title="Sổ cái" />}>
      <Ledger searchParams={searchParams} />
    </Suspense>
  );
}

const SOURCE: Record<string, string> = {
  manual: 'nhập tay',
  opening: 'đầu kỳ',
  reversal: 'đảo',
  inbox: 'hộp duyệt',
};

const isBalanceSheet = (a: Account | undefined) => a?.type === 'asset' || a?.type === 'liability';

/**
 * "From → To": accounts with negative lines → accounts with positive lines. When both sides hold
 * asset or debt accounts (a transfer, e.g. Payoneer → VIB USD with a fee and the withdrawal pair),
 * only those are named.
 */
function flow(t: TransactionView, byId: Map<number, Account>): string {
  const side = (neg: boolean) => t.postings.filter((p) => p.amount.isNegative() === neg).map((p) => byId.get(p.accountId));
  const from = side(true);
  const to = side(false);
  const transfer = from.some(isBalanceSheet) && to.some(isBalanceSheet);
  const names = (xs: (Account | undefined)[]) => [
    ...new Set(xs.filter((a) => !transfer || isBalanceSheet(a)).map((a) => a?.name ?? '?')),
  ];
  const short = (xs: string[]) => (xs.length > 2 ? `${xs.slice(0, 2).join(', ')} +${xs.length - 2}` : xs.join(', '));
  return `${short(names(from))} → ${short(names(to))}`;
}

/**
 * The amount shown for an entry, in its main commodity. A transfer between own accounts shows the
 * amount that left the source, unsigned. Otherwise it is the change to assets and debts: money out
 * is −, red (DESIGN_STYLE §2.1); money in is +.
 */
function headline(t: TransactionView, byId: Map<number, Account>) {
  const commodity = t.postings[0]?.commodity ?? 'VND';
  const bs = t.postings.filter((p) => p.commodity === commodity && isBalanceSheet(byId.get(p.accountId)));
  const dp = tableDecimals(commodity);
  const unit = commodity === 'VND' ? '' : ` ${unitOf(commodity)}`;
  const outflow = bs.filter((p) => p.amount.isNegative()).reduce((s, p) => s.plus(p.amount), new Decimal(0));
  const inflow = bs.filter((p) => p.amount.isPositive()).reduce((s, p) => s.plus(p.amount), new Decimal(0));
  if (!outflow.isZero() && !inflow.isZero()) {
    return { text: `${formatExact(outflow.abs(), { decimals: dp })}${unit}`, out: false };
  }
  const effect = outflow.plus(inflow);
  return { text: `${formatExact(effect, { decimals: dp, sign: 'always' })}${unit}`, out: effect.isNegative() };
}

async function Ledger({ searchParams }: { searchParams: SearchParams }) {
  await connection(); // request-time data: balances, today's date
  const sp = await searchParams;
  const sql = getSql();
  const now = new Date();
  const asOf = todayVN(now);
  const [txns, accounts, books] = await Promise.all([listTransactions(sql, { limit: 300 }), listAccounts(sql), listBooks(sql)]);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const written = typeof sp.ghi === 'string' ? sp.ghi : null;
  const picked = typeof sp.p === 'string' ? Number.parseInt(sp.p, 10) : null;

  return (
    <>
      <TopBar active="ledger" right={<LedgerActions />} />
      <Frame
        title="Sổ cái"
        foot={[
          '03 Sổ cái',
          'Bút toán đã ghi không sửa được, chỉ đảo',
          `Cập nhật ${timeVN(now)} · ${formatDate(asOf)}`,
        ]}
      >
        <Inbox sql={sql} selectedId={picked} accounts={accounts} books={books} />
        <section className="span-all block">
          <div className="head">
            <span className="head__title">Sổ cái</span>
            <span className="meta num">
              {written ? `Đã ghi #${written} · ` : ''}Tất cả sổ · {txns.length} bút toán gần nhất
            </span>
          </div>
          {txns.length === 0 ? (
            <p className="empty">Chưa có bút toán. Bấm “+ Bút toán” để ghi khoản đầu tiên.</p>
          ) : (
            <div className="scroll-x">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Ngày</th>
                    <th className="left">Diễn giải</th>
                    <th className="left">Từ → Đến</th>
                    <th>Số tiền</th>
                    <th>Nguồn</th>
                    <th>
                      <span className="sr-only">Thao tác</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {txns.map((t) => {
                    const h = headline(t, byId);
                    const reversible = t.status === 'posted' && t.reversedById === null;
                    return (
                      <tr key={t.id}>
                        <td className="num quiet" style={{ width: 96 }}>
                          {formatShortDate(t.occurredOn)}
                        </td>
                        <td className="left">
                          {t.description}
                          {t.payee ? <span className="meta"> · {t.payee}</span> : null}
                        </td>
                        <td className="left quiet">{flow(t, byId)}</td>
                        <td>
                          <span className={`num${h.out ? ' out' : ''}`}>{h.text}</span>
                        </td>
                        <td className="meta num" style={{ width: 160 }}>
                          {t.status === 'draft' ? 'nháp · ' : ''}
                          {SOURCE[t.source] ?? t.source} · #{t.id}
                          {t.reversesId ? ` · đảo #${t.reversesId}` : ''}
                          {t.reversedById ? ` · đã đảo bằng #${t.reversedById}` : ''}
                        </td>
                        <td style={{ width: 96 }}>
                          {reversible ? (
                            <ActionForm
                              action={reverseAction}
                              submit="Đảo"
                              buttonClass="btn btn--quiet"
                              className="inline"
                              confirm={`Đảo bút toán #${t.id} “${t.description}”? Một bút toán ngược dấu sẽ được ghi; bản gốc giữ nguyên.`}
                            >
                              <input type="hidden" name="id" value={t.id} />
                            </ActionForm>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </Frame>
    </>
  );
}
