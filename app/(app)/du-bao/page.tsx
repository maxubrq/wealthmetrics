import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { setAssumptionAction } from '../actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Amount } from '@/src/components/Amount';
import { Frame, FrameSkeleton, NewEntryButton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import {
  ASSUMPTION_KINDS,
  LedgerError,
  PriceBook,
  endOfYear,
  forecast,
  listAssumptions,
  monthlyHistory,
  type Forecast,
  type History,
} from '@/src/ledger';
import { isIsoDate, timeVN, todayVN } from '@/src/lib/dates';
import { formatDate, formatExact, formatPercent, tableDecimals, unitOf } from '@/src/lib/format';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const KIND_LABEL: Record<string, string> = {
  stock: 'Cổ phiếu',
  etf: 'ETF',
  fund: 'Quỹ',
  bond: 'Trái phiếu',
  crypto: 'Tiền mã hoá',
  metal: 'Kim loại quý',
  other: 'Khác',
};
const SOURCE_LABEL: Record<string, string> = { recurring: 'định kỳ', deposit: 'tiền gửi', bond: 'trái phiếu', loan: 'khoản vay' };

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<FrameSkeleton active="overview" title="Dự báo" />}>
      <Breakdown searchParams={searchParams} />
    </Suspense>
  );
}

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');

async function Breakdown({ searchParams }: { searchParams: SearchParams }) {
  await connection(); // request-time data
  const sp = await searchParams;
  const display = one(sp.ccy) === 'USD' ? 'USD' : 'VND';
  const sql = getSql();
  const now = new Date();
  const today = todayVN(now);
  const denParam = one(sp.den);
  const to = isIsoDate(denParam) ? denParam : endOfYear(today);
  const dp = tableDecimals(display);
  const unit = unitOf(display);

  let fc: Forecast | null = null;
  let hist: History | null = null;
  let error: string | null = null;
  try {
    fc = await forecast(sql, { today, to, display });
    hist = await monthlyHistory(sql, { today, display, prices: await PriceBook.load(sql, today) });
  } catch (e) {
    if (e instanceof LedgerError) error = e.message;
    else throw e;
  }
  const assumptions = await listAssumptions(sql);
  const rateOf = new Map(assumptions.map((a) => [a.kind, a.annualRate]));
  const ccyParam = display === 'USD' ? '&ccy=USD' : '';

  return (
    <>
      <TopBar
        active="overview"
        right={
          <>
            <span className="num ccy">
              <Link href={`/du-bao?den=${to}&ccy=VND`} aria-current={display === 'VND'}>
                VND
              </Link>
              <span className="sep"> │ </span>
              <Link href={`/du-bao?den=${to}&ccy=USD`} aria-current={display === 'USD'}>
                USD
              </Link>
            </span>
            <NewEntryButton />
          </>
        }
      />
      <Frame
        title="Dự báo"
        foot={['Dự báo', fc ? `${fc.months.length} tháng · ${fc.basis.months} tháng lịch sử` : '', `Cập nhật ${timeVN(now)} · ${formatDate(today)}`]}
      >
        <section className="col-1-8 block" aria-labelledby="fc-title">
          <div className="head">
            <span id="fc-title" className="head__title">
              Dự báo tài sản ròng đến {formatDate(to)}
            </span>
            <Link href={display === 'USD' ? '/?ccy=USD' : '/'} className="meta">
              Về Tổng quan
            </Link>
          </div>

          <form method="get" className="inline" style={{ marginBottom: 24 }}>
            {display === 'USD' ? <input type="hidden" name="ccy" value="USD" /> : null}
            <label className="field">
              <span className="meta">Ngày cuối</span>
              <input name="den" type="date" className="input num" defaultValue={to} required />
            </label>
            <button type="submit" className="btn">
              Xem
            </button>
            <Link href={`/du-bao${ccyParam ? `?${ccyParam.slice(1)}` : ''}`} className="meta">
              31/12
            </Link>
          </form>
          {denParam && !isIsoDate(denParam) ? <p className="meta">Ngày không hợp lệ, đang dùng {formatDate(to)}.</p> : null}

          {error ? <p className="error">{error}</p> : null}
          {fc ? (
            <div className="scroll-x">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Tháng</th>
                    <th>Thu nhập dự kiến</th>
                    <th>Khoản đã biết</th>
                    <th>Chi biến động</th>
                    <th>Tăng giá giả định</th>
                    <th>Cộng</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Hiện tại ({formatDate(fc.today)})</td>
                    <td colSpan={4} />
                    <td>
                      <Amount value={fc.start} decimals={dp} out={fc.start.isNegative()} />
                    </td>
                  </tr>
                  {fc.months.map((m) => (
                    <tr key={m.month}>
                      <td className="num">
                        {m.month.slice(5, 7)}/{m.month.slice(0, 4)}
                        {m.fraction.lt(1) ? <span className="meta"> {formatPercent(m.fraction)}</span> : null}
                      </td>
                      <td><Amount value={m.income} decimals={dp} sign="always" /></td>
                      <td><Amount value={m.known} decimals={dp} sign="always" out={m.known.isNegative()} /></td>
                      <td><Amount value={m.variable} decimals={dp} sign="always" out={m.variable.isNegative()} /></td>
                      <td><Amount value={m.growth} decimals={dp} sign="always" out={m.growth.isNegative()} /></td>
                      <td><Amount value={m.total} decimals={dp} sign="always" out={m.total.isNegative()} /></td>
                    </tr>
                  ))}
                  <tr className="group">
                    <td colSpan={5}>Tổng (đầu kỳ + cộng các tháng)</td>
                    <td>
                      <Amount value={fc.center} decimals={dp} strong out={fc.center.isNegative()} />
                    </td>
                  </tr>
                </tbody>
              </table>
              <p className="meta num">
                {fc.band
                  ? `Dải ${formatExact(fc.band.low, { decimals: dp })} – ${formatExact(fc.band.high, { decimals: dp })} ${unit}`
                  : 'Chưa đủ dữ liệu cho dải'}
              </p>
            </div>
          ) : null}

          {fc ? <Sources fc={fc} hist={hist} dp={dp} unit={unit} /> : null}
        </section>

        <section className="col-9-12 block block--side" aria-labelledby="as-title">
          <div className="head">
            <span id="as-title" className="head__title">
              Giả định tăng giá
            </span>
            <span className="meta">% mỗi năm</span>
          </div>
          {ASSUMPTION_KINDS.map((kind) => {
            const r = rateOf.get(kind);
            return (
              <ActionForm key={kind} action={setAssumptionAction} submit="Lưu" className="inline" buttonClass="btn btn--ghost">
                <input type="hidden" name="kind" value={kind} />
                <label className="field" style={{ flex: 1 }}>
                  <span className="meta">{KIND_LABEL[kind] ?? kind}</span>
                  <input
                    name="percent"
                    className="input num"
                    inputMode="decimal"
                    defaultValue={r ? formatExact(r.times(100), { decimals: 2 }).replace(/,00$/, '') : '0'}
                    required
                  />
                </label>
              </ActionForm>
            );
          })}
          <p className="meta">Áp lên giá trị hiện tại của từng loại tài sản; tiền mặt không có giả định.</p>
        </section>
      </Frame>
    </>
  );
}

function Sources({ fc, hist, dp, unit }: { fc: Forecast; hist: History | null; dp: number; unit: string }) {
  const { income, variable } = fc.basis;
  const pct = (r: Forecast['basis']['income']['growth']) => formatPercent(r, { sign: 'always' });
  return (
    <div style={{ marginTop: 48 }}>
      <div className="head">
        <span className="head__title">Nguồn số liệu</span>
        <span className="meta num">{fc.basis.months} tháng trọn vẹn</span>
      </div>

      {hist && hist.complete.length > 0 ? (
        <div className="scroll-x">
          <table className="tbl">
            <thead>
              <tr>
                <th>Tháng</th>
                <th>Thu nhập</th>
                <th>Chi biến động</th>
                <th>Ròng</th>
              </tr>
            </thead>
            <tbody>
              {hist.complete.map((m) => (
                <tr key={m.month}>
                  <td className="num">
                    {m.month.slice(5, 7)}/{m.month.slice(0, 4)}
                  </td>
                  <td><Amount value={m.income} decimals={dp} /></td>
                  <td><Amount value={m.expense} decimals={dp} out={m.expense.isNegative()} /></td>
                  <td><Amount value={m.net} decimals={dp} sign="always" out={m.net.isNegative()} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">Chưa có tháng nào trọn vẹn.</p>
      )}

      <div className="row">
        <span>Thu nhập trung bình 3 tháng gần nhất</span>
        <Amount value={income.avg3} decimals={dp} />
      </div>
      <div className="row">
        <span>
          Tăng trưởng thu nhập mỗi tháng (trung vị{income.clamped ? ', đã kẹp ±30 %' : ''})
        </span>
        <span className="num">{pct(income.growth)}</span>
      </div>
      <div className="row">
        <span>Các tỷ lệ tháng sau so với tháng trước</span>
        <span className="num">{income.rates.length > 0 ? income.rates.map((r) => pct(r)).join(' · ') : '—'}</span>
      </div>
      <div className="row">
        <span>Chi biến động trung bình 6 tháng gần nhất ({variable.months} tháng)</span>
        <Amount value={variable.avg6} decimals={dp} out={variable.avg6.isNegative()} />
      </div>

      {fc.missingRates.length > 0 ? (
        <p className="meta">Thiếu tỷ giá, chưa tính vào dự báo: {fc.missingRates.join(', ')}.</p>
      ) : null}

      <div className="head" style={{ marginTop: 48 }}>
        <span className="head__title">Khoản đã biết</span>
        <span className="meta num">{fc.items.length} khoản</span>
      </div>
      {fc.items.length === 0 ? (
        <p className="empty">Không có khoản nào đến hạn trong kỳ.</p>
      ) : (
        <div className="scroll-x">
          <table className="tbl">
            <thead>
              <tr>
                <th>Ngày</th>
                <th className="left">Nguồn</th>
                <th className="left">Tên</th>
                <th>Số gốc</th>
                <th>Ảnh hưởng tài sản ròng ({unit})</th>
              </tr>
            </thead>
            <tbody>
              {fc.items.map((i) => (
                <tr key={`${i.source}:${i.refId}:${i.on}:${i.label}`}>
                  <td className="num">{formatDate(i.on)}</td>
                  <td className="left meta">{SOURCE_LABEL[i.source] ?? i.source}</td>
                  <td className="left">{i.label}</td>
                  <td><Amount value={i.amount} commodity={i.commodity} sign="always" out={i.amount.isNegative()} /> <span className="meta">{unitOf(i.commodity)}</span></td>
                  <td><Amount value={i.netWorth} decimals={dp} sign="always" out={i.netWorth.isNegative()} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
