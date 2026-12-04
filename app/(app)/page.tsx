import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { setRateAction } from './actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Amount } from '@/src/components/Amount';
import { FitNumber } from '@/src/components/FitNumber';
import { Frame, FrameSkeleton, NewEntryButton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { LedgerError, addDays, decompose, getRate, lateLoans, listBooks, netWorth, stalePrices, type Decomposition, type NetWorth } from '@/src/ledger';
import { todayVN, timeVN } from '@/src/lib/dates';
import { formatDate, formatExact, formatPercent, formatShortDate, unitOf } from '@/src/lib/format';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<FrameSkeleton active="overview" title="Tổng quan" />}>
      <Overview searchParams={searchParams} />
    </Suspense>
  );
}

function CurrencySwitch({ display }: { display: string }) {
  return (
    <span className="num ccy">
      <Link href="/?ccy=VND" aria-current={display === 'VND'}>
        VND
      </Link>
      <span className="sep"> │ </span>
      <Link href="/?ccy=USD" aria-current={display === 'USD'}>
        USD
      </Link>
    </span>
  );
}

async function Overview({ searchParams }: { searchParams: SearchParams }) {
  await connection(); // request-time data: balances, today's date
  const sp = await searchParams;
  const display = sp.ccy === 'USD' ? 'USD' : 'VND';
  const sql = getSql();
  const now = new Date();
  const asOf = todayVN(now);

  let nw: NetWorth | null = null;
  let missing: string | null = null;
  try {
    nw = await netWorth(sql, { asOf, display });
  } catch (e) {
    if (e instanceof LedgerError && e.code === 'missing_rate') missing = e.message;
    else throw e;
  }
  const [rate, books, late] = await Promise.all([getRate(sql, 'USD', 'VND', asOf), listBooks(sql), lateLoans(sql, asOf)]);

  // "So với …": last month end by default, or the end of last year.
  const since = sp.so === 'nam' ? `${Number.parseInt(asOf.slice(0, 4), 10) - 1}-12-31` : addDays(`${asOf.slice(0, 7)}-01`, -1);
  let change: Decomposition | null = null;
  if (nw) {
    try {
      change = await decompose(sql, { from: since, to: asOf, display });
    } catch (e) {
      if (!(e instanceof LedgerError && e.code === 'missing_rate')) throw e;
    }
  }
  const stale = nw ? stalePrices(nw) : [];
  const warnings = [
    ...stale.map((x) => ({ key: `p:${x.commodity}`, text: `${x.kind === 'rate' ? `Tỷ giá ${x.commodity}/${x.quote}` : `Giá ${x.commodity}`} cũ ${x.ageDays} ngày`, href: '/dau-tu' })),
    ...late.map((x) => ({ key: `l:${x.loan.id}`, text: `${x.loan.counterparty} trễ ${x.status.lateDays} ngày`, href: '/tai-khoan' })),
  ];
  const unit = unitOf(display);
  const stamp = `${formatDate(asOf)} ${timeVN(now)}`;
  const empty = nw !== null && nw.assetAccounts + nw.liabilityAccounts === 0;

  return (
    <>
      <TopBar active="overview" right={<><CurrencySwitch display={display} /><NewEntryButton /></>} />
      <Frame
        title="Tổng quan"
        foot={[
          '01 Tổng quan',
          nw
            ? `${books.length} sổ · ${nw.assetAccounts} tài sản, ${nw.liabilityAccounts} khoản nợ${
                rate ? ` · USD/VND ${formatExact(rate.price)} ngày ${formatDate(rate.onDate)}` : ''
              }`
            : `${books.length} sổ`,
          `Cập nhật ${timeVN(now)} · ${formatDate(asOf)}`,
        ]}
      >
        {warnings.length > 0 ? (
          <div className="span-all strip" role="status">
            {warnings.map((w) => (
              <Link key={w.key} href={w.href} className="num">
                {w.text}
              </Link>
            ))}
          </div>
        ) : null}
        <section className="col-1-8 block" aria-labelledby="nw-title">
          <div className="head">
            <span id="nw-title" className="head__title">
              Tài sản ròng
            </span>
            <span className="meta num">{stamp}</span>
          </div>

          <div style={{ marginTop: 48 }}>
            {nw ? (
              <FitNumber text={formatExact(nw.netWorth)} unit={unit} out={nw.netWorth.isNegative()} />
            ) : (
              <p className="empty" style={{ margin: 0 }}>
                Chưa quy đổi được: {missing}. Nhập tỷ giá ở bên phải.
              </p>
            )}
          </div>

          {nw ? (
            <div className="inline" style={{ gap: 48, marginTop: 24, alignItems: 'flex-start' }}>
              <div>
                <div className="meta">Tài sản</div>
                <Amount value={nw.assets} decimals={0} />
              </div>
              <div>
                <div className="meta">Nợ</div>
                <Amount value={nw.liabilities} decimals={0} out={nw.liabilities.isNegative()} />
              </div>
              <div>
                <div className="meta">Nợ / tài sản</div>
                <span className="num">
                  {nw.assets.isPositive() ? formatPercent(nw.liabilities.abs().div(nw.assets)) : '—'}
                </span>
              </div>
            </div>
          ) : null}
          {empty ? (
            <p className="empty">
              Chưa có số dư nào. Nhập số dư đầu kỳ ở <Link href="/tai-khoan">Tài khoản</Link>.
            </p>
          ) : null}
        </section>

        <section className="col-9-12 block block--side" aria-labelledby="fx-title">
          {change ? <ChangeBlock change={change} display={display} other={sp.so === 'nam' ? '' : 'nam'} /> : null}
          <div className={change ? 'head minor' : 'head'}>
            <span id="fx-title" className="head__title">
              Tỷ giá USD/VND
            </span>
            <span className="meta num">{rate ? `${formatDate(rate.onDate)} · ${rate.source === 'manual' ? 'nhập tay' : 'tự động'}` : 'chưa có'}</span>
          </div>
          <div className="row">
            <span>1 USD</span>
            <span className="num">{rate ? `${formatExact(rate.price, { decimals: rate.price.decimalPlaces() > 0 ? 2 : 0 })} ₫` : '—'}</span>
          </div>
          {nw?.byCommodity.map((c) => (
            <div className="row" key={c.commodity}>
              <span>Đang giữ {c.commodity}</span>
              <Amount
                value={c.assets.plus(c.liabilities)}
                commodity={c.commodity}
                out={c.assets.plus(c.liabilities).isNegative()}
              />
            </div>
          ))}

          <div className="minor">
            <ActionForm action={setRateAction} submit="Lưu tỷ giá">
              <label className="field">
                <span className="meta">USD/VND, nhập tay</span>
                <input name="price" className="input num" inputMode="decimal" placeholder="25.400" required />
              </label>
              <label className="field">
                <span className="meta">Tại ngày</span>
                <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
              </label>
            </ActionForm>
          </div>
        </section>
      </Frame>
    </>
  );
}

/** Net worth change since a date, split into savings, price and FX (SPEC "Tách thay đổi tài sản ròng"). */
function ChangeBlock({ change, display, other }: { change: Decomposition; display: string; other: string }) {
  const dp = display === 'USD' ? 2 : 0;
  const rows: [string, Decomposition['savings']][] = [
    ['Để dành thêm', change.savings],
    ['Biến động giá', change.price],
    ['Biến động tỷ giá', change.fx],
  ];
  const ccy = display === 'USD' ? '&ccy=USD' : '';
  return (
    <div style={{ marginBottom: 24 }}>
      <div className="head">
        <span className="head__title">
          So với <Link href={`/?so=${other}${ccy}`} title={other ? 'Đổi sang cuối năm trước' : 'Đổi sang cuối tháng trước'}>{formatShortDate(change.from)}</Link>
        </span>
        <span className="meta num">{change.start.isPositive() ? formatPercent(change.change.div(change.start.toDecimalPlaces(dp)), { sign: 'always' }) : ''}</span>
      </div>
      {rows.map(([label, v]) => (
        <div className="row" key={label}>
          <span>{label}</span>
          <Amount value={v} decimals={dp} sign="always" out={v.isNegative()} />
        </div>
      ))}
      <div className="row row--total">
        <span>Thay đổi</span>
        <Amount value={change.change} decimals={dp} sign="always" out={change.change.isNegative()} strong />
      </div>
    </div>
  );
}
