import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { setRateAction } from './actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Amount } from '@/src/components/Amount';
import { FitNumber } from '@/src/components/FitNumber';
import { Frame, FrameSkeleton, NewEntryButton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { LedgerError, getRate, listBooks, netWorth, type NetWorth } from '@/src/ledger';
import { todayVN, timeVN } from '@/src/lib/dates';
import { formatDate, formatExact, formatPercent, unitOf } from '@/src/lib/format';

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
  const [rate, books] = await Promise.all([getRate(sql, 'USD', 'VND', asOf), listBooks(sql)]);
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
          <div className="head">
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
