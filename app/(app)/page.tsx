import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { setRateAction } from './actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Amount } from '@/src/components/Amount';
import { FitNumber } from '@/src/components/FitNumber';
import { Snapshot } from '@/src/components/Snapshot';
import { Frame, FrameSkeleton, NewEntryButton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import {
  LedgerError,
  PriceBook,
  addDays,
  days,
  decompose,
  endOfYear,
  forecast,
  getRate,
  lateLoans,
  listBooks,
  listProposals,
  monthlyHistory,
  netWorth,
  stalePrices,
  type Decomposition,
  type Forecast,
  type History,
  type NetWorth,
} from '@/src/ledger';
import { todayVN, timeVN } from '@/src/lib/dates';
import { formatCompact, formatDate, formatExact, formatPercent, formatShortDate, unitOf } from '@/src/lib/format';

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

  // Second row: cash flow of this month and the forecast to year end. Either may be unvaluable without a rate.
  const to = endOfYear(asOf);
  let flow: History | null = null;
  let fc: Forecast | null = null;
  try {
    flow = await monthlyHistory(sql, { today: asOf, display, prices: await PriceBook.load(sql, asOf) });
    fc = await forecast(sql, { today: asOf, to, display });
  } catch (e) {
    if (!(e instanceof LedgerError && e.code === 'missing_rate')) throw e;
  }
  const pending = (await listProposals(sql, { status: 'pending' })).length;
  const stale = nw ? stalePrices(nw) : [];
  const warnings = [
    ...stale.map((x) => ({ key: `p:${x.commodity}`, text: `${x.kind === 'rate' ? `Tỷ giá ${x.commodity}/${x.quote}` : `Giá ${x.commodity}`} cũ ${x.ageDays} ngày`, href: '/dau-tu' })),
    ...(pending > 0 ? [{ key: 'proposals', text: `${pending} giao dịch chờ duyệt`, href: '/so-cai' }] : []),
    ...late.map((x) => ({ key: `l:${x.loan.id}`, text: `${x.loan.counterparty} trễ ${x.status.lateDays} ngày`, href: '/tai-khoan' })),
  ];
  const unit = unitOf(display);
  const stamp = `${formatDate(asOf)} ${timeVN(now)}`;
  const snapshot = {
    at: now.toISOString(),
    netWorth: nw ? { text: formatExact(nw.netWorth), unit } : null,
    takeHome: null, // no revenue source until phase 2b
    forecast: fc ? { text: formatExact(fc.center, { decimals: display === 'USD' ? 2 : 0 }), unit, to } : null,
  };
  const empty = nw !== null && nw.assetAccounts + nw.liabilityAccounts === 0;

  return (
    <>
      {nw ? <Snapshot value={snapshot} /> : null}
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

          <div className="nw-figure" style={{ marginTop: 48 }}>
            {nw ? (
              <FitNumber text={formatExact(nw.netWorth)} unit={unit} out={nw.netWorth.isNegative()} />
            ) : (
              <p className="empty" style={{ margin: 0 }}>
                Chưa quy đổi được: {missing}. Nhập tỷ giá USD/VND để tính quy đổi.
              </p>
            )}
          </div>

          {change ? <PhoneChange change={change} display={display} /> : null}

          {nw ? (
            <div className="inline nw-parts" style={{ gap: 48, marginTop: 24, alignItems: 'flex-start' }}>
              <div>
                <div className="meta">Tài sản</div>
                <Amount value={nw.assets} decimals={0} />
              </div>
              <div>
                <div className="meta">Nợ</div>
                <Amount value={nw.liabilities} decimals={0} out={nw.liabilities.isNegative()} />
              </div>
              <div className="only-wide">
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

        <section className="col-9-12 block block--side only-wide" aria-labelledby="fx-title">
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
            <RateForm asOf={asOf} />
          </div>
        </section>

        {nw ? null : (
          <section className="span-all block only-phone" style={{ flexDirection: 'column' }} aria-label="Nhập tỷ giá">
            <RateForm asOf={asOf} />
          </section>
        )}

        <div className="span-all tiles">
          <RealisedTile month={asOf.slice(5, 7)} />
          <FlowTile flow={flow} asOf={asOf} display={display} />
          <ForecastTile fc={fc} to={to} asOf={asOf} display={display} missing={fc?.missingRates ?? flow?.missingRates ?? []} />
        </div>
      </Frame>
    </>
  );
}

function RateForm({ asOf }: { asOf: string }) {
  return (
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
  );
}

/** Phone only: the change since the reference date as one line (amount, percent, date). */
function PhoneChange({ change, display }: { change: Decomposition; display: string }) {
  const dp = display === 'USD' ? 2 : 0;
  return (
    <div className="only-phone inline phone-change">
      <Amount value={change.change} decimals={dp} sign="always" out={change.change.isNegative()} />
      {change.start.isPositive() ? (
        <span className="num tag">{formatPercent(change.change.div(change.start.toDecimalPlaces(dp)), { sign: 'always' })}</span>
      ) : null}
      <span className="meta">so với {formatShortDate(change.from)}</span>
    </div>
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

const monthNo = (iso: string) => Number.parseInt(iso.slice(5, 7), 10);

/** Net receipts from app revenue: no source exists until phase 2b, so no number and no bar. */
function RealisedTile({ month }: { month: string }) {
  return (
    <section className="tile" aria-labelledby="real-title">
      <div className="head">
        <span id="real-title" className="head__title">
          Thực nhận tháng {Number.parseInt(month, 10)}
        </span>
        <span className="meta num">mục tiêu $40.000</span>
      </div>
      <p className="empty" style={{ margin: 0 }}>
        Chưa có nguồn doanh thu. Bật ở giai đoạn 2b.
      </p>
    </section>
  );
}

function FlowTile({ flow, asOf, display }: { flow: History | null; asOf: string; display: string }) {
  const dp = display === 'USD' ? 2 : 0;
  const cur = flow?.current;
  return (
    <section className="tile tile--side only-wide" aria-labelledby="flow-title">
      <div className="head">
        <span id="flow-title" className="head__title">
          Dòng tiền tháng {monthNo(asOf)}
        </span>
        <span className="meta num">
          1–{Number.parseInt(asOf.slice(8, 10), 10)}/{monthNo(asOf)}
        </span>
      </div>
      {cur ? (
        <>
          <div className="row">
            <span>Thu</span>
            <Amount value={cur.income} decimals={dp} sign="always" />
          </div>
          <div className="row">
            <span>Chi</span>
            <Amount value={cur.expense} decimals={dp} out />
          </div>
          <div className="row row--total">
            <span>Ròng</span>
            <Amount value={cur.net} decimals={dp} sign="always" strong out={cur.net.isNegative()} />
          </div>
        </>
      ) : (
        <p className="empty" style={{ margin: 0 }}>
          Chưa quy đổi được: thiếu tỷ giá.
        </p>
      )}
    </section>
  );
}

function ForecastTile({ fc, to, asOf, display, missing }: { fc: Forecast | null; to: string; asOf: string; display: string; missing: string[] }) {
  const dp = display === 'USD' ? 2 : 0;
  const href = display === 'USD' ? '/du-bao?ccy=USD' : '/du-bao';
  return (
    <Link href={href} className="tile tile--side tile--link" aria-labelledby="fc-title">
      <div className="head">
        <span id="fc-title" className="head__title">
          Dự báo {formatDate(to)}
        </span>
        <span className="meta num only-wide">{days(asOf, to)} ngày nữa</span>
        <span className="meta num only-phone">
          {fc?.band ? `dải ±${formatCompact(fc.band.high.minus(fc.band.low).div(2))}` : 'chưa đủ dữ liệu'}
        </span>
      </div>
      {fc ? (
        <>
          <div className="inline" style={{ alignItems: 'baseline', gap: 8 }}>
            <span className={`num figure${fc.center.isNegative() ? ' out' : ''}`}>{formatExact(fc.center, { decimals: dp })}</span>
            <span className="num quiet">{unitOf(display)}</span>
          </div>
          <div className="meta num only-wide" style={{ marginTop: 12 }}>
            {fc.band
              ? `Dải ${formatExact(fc.band.low, { decimals: dp })} – ${formatExact(fc.band.high, { decimals: dp })}`
              : 'Chưa đủ dữ liệu cho dải'}
          </div>
          <div className="meta only-wide">Dựa trên {fc.basis.months} tháng</div>
          {missing.length > 0 ? <div className="meta">Thiếu tỷ giá: {missing.join(', ')}</div> : null}
        </>
      ) : (
        <p className="empty" style={{ margin: 0 }}>
          Chưa dự báo được: thiếu tỷ giá{missing.length > 0 ? `: ${missing.join(', ')}` : ''}.
        </p>
      )}
    </Link>
  );
}
