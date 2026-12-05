import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { costMethodAction, manualPriceAction, revalueAction, tradeAction, updatePricesAction } from '../actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Amount } from '@/src/components/Amount';
import { Frame, FrameSkeleton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { Decimal, LedgerError, listAccounts, portfolio, priceSources, type Portfolio } from '@/src/ledger';
import { timeVN, todayVN } from '@/src/lib/dates';
import { formatDate, formatExact, formatPercent, formatShortDate, unitOf } from '@/src/lib/format';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<FrameSkeleton active="investments" title="Đầu tư" />}>
      <Investments searchParams={searchParams} />
    </Suspense>
  );
}

const KIND_LABEL: Record<string, string> = {
  stock: 'Cổ phiếu',
  etf: 'ETF',
  fund: 'Quỹ mở',
  bond: 'Trái phiếu',
  crypto: 'Crypto',
  metal: 'Vàng',
  other: 'Khác',
};

const SOURCE_LABEL: Record<string, string> = { manual: 'nhập tay', provider: 'tự động', trade: 'giá khớp', cost: 'giá vốn' };

const qty = (q: Decimal) => formatExact(q, { decimals: Math.min(q.decimalPlaces(), 8) });
/** Allocation bar fills, in order (DESIGN_STYLE: no colour, only ink, hatch, grey, outline). */
const FILLS = [
  { background: 'var(--ink)' },
  { background: 'repeating-linear-gradient(135deg, var(--ink-2) 0 2px, transparent 2px 6px)' },
  { background: 'var(--ink-3)' },
  { boxShadow: 'inset 0 0 0 1px var(--ink-3)' },
];

async function Investments({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const sp = await searchParams;
  const display = sp.ccy === 'USD' ? 'USD' : 'VND';
  const sql = getSql();
  const now = new Date();
  const asOf = todayVN(now);
  let p: Portfolio | null = null;
  let problem: string | null = null;
  try {
    p = await portfolio(sql, { asOf, display });
  } catch (e) {
    if (e instanceof LedgerError) problem = e.message;
    else throw e;
  }
  const [sources, accounts] = await Promise.all([priceSources(sql, asOf), listAccounts(sql)]);
  const personal = accounts.filter((a) => !a.isPlaceholder && !a.hidden && a.type === 'asset' && a.path.startsWith('Tài sản'));
  const investAccounts = personal.filter((a) => a.currency === null);
  const cashAccounts = personal.filter((a) => a.currency && ['bank', 'cash', 'wallet'].includes(a.subtype));
  const manualAssets = personal.filter((a) => a.currency && ['property', 'other', 'insurance'].includes(a.subtype));
  const dp = display === 'USD' ? 2 : 0;
  const total = p ? p.byKind.reduce((t, k) => t.plus(k.value), new Decimal(0)) : new Decimal(0);
  const instruments = p ? [...new Set(p.positions.map((x) => x.commodity))] : [];

  return (
    <>
      <TopBar active="investments" right={<span className="meta num">{display}</span>} />
      <Frame title="Đầu tư" foot={['06 Đầu tư', 'Giá đổi không tạo bút toán, chỉ đổi giá trị lúc xem', `Cập nhật ${timeVN(now)} · ${formatDate(asOf)}`]}>
        <section className="span-all block" aria-labelledby="pf-title">
          <div className="head">
            <span id="pf-title" className="head__title">
              Danh mục
            </span>
            <span className="meta num">giá thị trường mới nhất · {display}</span>
          </div>
          {p ? (
            <>
              <div className="figures">
                <div>
                  <div className="meta">Giá trị thị trường{p.accruedInterest.isZero() ? '' : ` · gồm ${formatExact(p.accruedInterest, { decimals: dp })} lãi TP dồn tích`}</div>
                  <div className="figure">{formatExact(p.value, { decimals: dp })}</div>
                </div>
                <div className="figures__sep">
                  <div className="meta">Giá vốn</div>
                  <div className="figure">{formatExact(p.cost, { decimals: dp })}</div>
                </div>
                <div className="figures__sep">
                  <div className="meta">Lãi chưa thực hiện · không tính vào thu nhập</div>
                  <div className="inline" style={{ gap: 8, alignItems: 'baseline' }}>
                    <span className={`figure${p.unrealised.isNegative() ? ' out' : ''}`}>{formatExact(p.unrealised, { decimals: dp, sign: 'always' })}</span>
                    {p.cost.isPositive() ? <span className="tag num">{formatPercent(p.unrealised.div(p.cost), { sign: 'always' })}</span> : null}
                  </div>
                </div>
                <div className="figures__sep">
                  <div className="meta">Lãi đã thực hiện {asOf.slice(0, 4)} · đã vào thu nhập</div>
                  <div className={`figure${p.realisedThisYear.isNegative() ? ' out' : ''}`}>{formatExact(p.realisedThisYear, { decimals: dp, sign: 'always' })}</div>
                </div>
              </div>
              {total.isPositive() ? (
                <>
                  <div className="alloc" aria-hidden>
                    {p.byKind.map((k, i) => (
                      <div key={k.kind} style={{ flex: k.value.div(total).times(1000).round().toNumber(), ...FILLS[i % FILLS.length] }} />
                    ))}
                  </div>
                  <div className="alloc__legend meta num">
                    {p.byKind.map((k) => (
                      <span key={k.kind} style={{ flex: k.value.div(total).times(1000).round().toNumber() }}>
                        {KIND_LABEL[k.kind] ?? k.kind} {formatPercent(k.value.div(total))}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <p className="empty">Chưa có vị thế nào. Ghi lệnh mua đầu tiên ở khung bên phải.</p>
              )}
            </>
          ) : (
            <p className="empty">Chưa định giá được: {problem}. Nhập giá tay ở khung bên phải.</p>
          )}
        </section>

        <section className="col-1-8 block" aria-labelledby="pos-title">
          <div className="head">
            <span id="pos-title" className="head__title">
              Vị thế
            </span>
            <span className="meta num">giá vốn bình quân gia quyền, hoặc FIFO theo tài khoản</span>
          </div>
          <div className="scroll-x">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Mã</th>
                  <th className="left">Loại</th>
                  <th>Số lượng</th>
                  <th>Giá vốn TB</th>
                  <th>Giá</th>
                  <th>Giá trị</th>
                  <th>Lãi/lỗ chưa TH</th>
                  <th>%</th>
                </tr>
              </thead>
              <tbody>
                {p?.positions.map((x) => {
                  const neg = x.unrealised?.isNegative() ?? false;
                  return (
                    <tr key={`${x.accountId}|${x.commodity}`}>
                      <td>
                        {x.commodity} <span className="meta">{x.accountName}</span>
                      </td>
                      <td className="left meta">
                        {KIND_LABEL[x.kind] ?? x.kind}
                        {x.price ? ` · ${SOURCE_LABEL[x.price.source] ?? x.price.source} ${formatShortDate(x.price.onDate)}` : ''}
                      </td>
                      <td className="num">{qty(x.quantity)}</td>
                      <td className="num quiet">{x.avgCost ? formatExact(x.avgCost, { decimals: x.costCommodity === 'USD' ? 2 : 0 }) : '—'}</td>
                      <td className="num">{x.price ? formatExact(x.price.price, { decimals: x.price.quote === 'USD' ? 2 : 0 }) : '—'}</td>
                      <td>{x.value ? <Amount value={x.value} decimals={dp} /> : <span className="num quiet">—</span>}</td>
                      <td>{x.unrealised ? <Amount value={x.unrealised} decimals={dp} sign="always" out={neg} /> : <span className="num quiet">—</span>}</td>
                      <td className={`num meta${neg ? ' out' : ''}`}>
                        {x.unrealised && x.costShown?.isPositive() ? formatPercent(x.unrealised.div(x.costShown), { sign: 'always' }) : '—'}
                      </td>
                    </tr>
                  );
                })}
                {p && p.positions.length > 0 ? (
                  <tr className="group">
                    <td colSpan={5}>Tổng</td>
                    <td>
                      <Amount value={p.value.minus(p.accruedInterest)} decimals={dp} strong />
                    </td>
                    <td>
                      <Amount value={p.unrealised} decimals={dp} sign="always" strong out={p.unrealised.isNegative()} />
                    </td>
                    <td className="num meta">{p.cost.isPositive() ? formatPercent(p.unrealised.div(p.cost), { sign: 'always' }) : ''}</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {p && p.bonds.length > 0 ? (
            <div style={{ marginTop: 48 }}>
              <div className="head">
                <span className="head__title">Trái phiếu</span>
                <span className="meta num">lãi dồn tích là thu nhập, không phải lãi chưa thực hiện</span>
              </div>
              <div className="scroll-x">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Mệnh giá</th>
                      <th>Số lượng</th>
                      <th>Coupon</th>
                      <th>Trả lãi</th>
                      <th>Đáo hạn</th>
                      <th>Lãi dồn tích</th>
                      <th>Kỳ lãi tới</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.bonds.map((b) => (
                      <tr key={`${b.accountId}|${b.code}`}>
                        <td>
                          {b.code} <span className="meta">{b.issuer ?? b.name}</span>
                        </td>
                        <td className="num">{formatExact(b.faceValue)}</td>
                        <td className="num">{qty(b.quantity)}</td>
                        <td className="num">{formatPercent(b.couponRate)}</td>
                        <td className="num meta">{12 / b.couponFreq} tháng/lần</td>
                        <td className="num">{formatDate(b.maturesOn)}</td>
                        <td>
                          <Amount value={b.accrued} commodity={b.currency} sign="always" />
                        </td>
                        <td className="num">{b.nextCoupon ? `${formatDate(b.nextCoupon.on)} · ${formatExact(b.nextCoupon.amount, { sign: 'always' })}` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="meta">Kỳ lãi và đáo hạn có bản nháp trong Hộp duyệt trước 31 ngày, tự ghép khi tiền về tài khoản.</p>
            </div>
          ) : null}
        </section>

        <aside className="col-9-12 block block--side" style={{ alignSelf: 'start' }}>
          <div className="head">
            <span className="head__title">Nguồn giá</span>
            <span className="meta num">tỷ giá hằng ngày · còn lại hàng tuần</span>
          </div>
          {sources.length === 0 ? <p className="meta">Chưa có mã nào lấy giá tự động.</p> : null}
          {sources.map((s) => (
            <div key={s.group} className="source">
              <div className="row" style={{ border: 0, padding: 0 }}>
                <span>{s.label}</span>
                <span className="num">{s.latest ? formatShortDate(s.latest) : '—'}</span>
              </div>
              {s.lastError ? (
                <div className="meta" style={{ color: 'var(--ink)' }}>
                  Lần lấy {formatShortDate(todayVN(s.lastError.at))} lỗi, đang giữ giá cũ{s.ageDays !== null ? ` ${s.ageDays} ngày` : ''}
                </div>
              ) : (
                <div className="meta">{s.group === 'fx' ? 'Vietcombank, dự phòng open.er-api' : 'Nguồn công khai, không chính thức'}</div>
              )}
            </div>
          ))}
          <ActionForm action={updatePricesAction} submit="Cập nhật giá ngay" buttonClass="btn btn--ghost" />

          {p && p.sales.length > 0 ? (
            <div className="minor">
              <div className="head">
                <span className="head__title">Bán gần nhất</span>
              </div>
              {p.sales.map((s) => (
                <div className="row" key={s.transactionId}>
                  <span>
                    {s.commodity} · {qty(s.quantity)} · {formatShortDate(s.occurredOn)}
                  </span>
                  <Amount value={s.realised} commodity={s.currency} sign="always" out={s.realised.isNegative()} />
                </div>
              ))}
            </div>
          ) : null}

          <div className="minor">
            <div className="head">
              <span className="head__title">Mua / Bán</span>
              <span className="meta">phí mua vào giá vốn; phí, thuế bán là dòng riêng</span>
            </div>
            <ActionForm action={tradeAction} submit="Ghi lệnh">
              <input type="hidden" name="key" value={`trade-form:${randomUUID()}`} />
              <label className="field">
                <span className="meta">Lệnh</span>
                <select name="side" className="input">
                  <option value="buy">Mua</option>
                  <option value="sell">Bán</option>
                </select>
              </label>
              <label className="field">
                <span className="meta">Mã, ví dụ FPT, E1VFVN30, BTC, SJC</span>
                <input name="commodity" className="input num" list="instruments" required autoCapitalize="characters" />
                <datalist id="instruments">
                  {instruments.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </label>
              <details>
                <summary className="meta">Mã mới: tên, loại, đồng yết giá</summary>
                <div className="stack" style={{ marginTop: 12 }}>
                  <input name="name" className="input" placeholder="Tên, ví dụ FPT Corp" />
                  <select name="kind" className="input" defaultValue="stock">
                    {Object.entries(KIND_LABEL)
                      .filter(([k]) => k !== 'bond')
                      .map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                  </select>
                  <select name="quote" className="input num" defaultValue="VND">
                    <option value="VND">VND</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
              </details>
              <Link className="meta" href="/tai-khoan?them=trai-phieu">
                Trái phiếu hoặc chứng chỉ tiền gửi mới: khai ở đây →
              </Link>
              <label className="field">
                <span className="meta">Tài khoản đầu tư</span>
                <select name="accountId" className="input" required>
                  {investAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.path.replace(/^Tài sản:/, '').replace(/:/g, ' · ')}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="meta">Tiền đi / về tài khoản</span>
                <select name="cashAccountId" className="input" required>
                  {cashAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.currency}
                    </option>
                  ))}
                  <option value="opening:VND">Đã mua từ trước, giá vốn bằng VND (số dư đầu kỳ)</option>
                  <option value="opening:USD">Đã mua từ trước, giá vốn bằng USD (số dư đầu kỳ)</option>
                </select>
              </label>
              <div className="inline" style={{ gap: 12 }}>
                <label className="field" style={{ flex: 1 }}>
                  <span className="meta">Số lượng</span>
                  <input name="quantity" className="input num" inputMode="decimal" required />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  <span className="meta">Giá khớp</span>
                  <input name="price" className="input num" inputMode="decimal" required />
                </label>
              </div>
              <div className="inline" style={{ gap: 12 }}>
                <label className="field" style={{ flex: 1 }}>
                  <span className="meta">Phí</span>
                  <input name="fee" className="input num" inputMode="decimal" />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  <span className="meta">Thuế bán</span>
                  <input name="tax" className="input num" inputMode="decimal" />
                </label>
              </div>
              <label className="field">
                <span className="meta">Ngày khớp</span>
                <input name="occurredOn" type="date" className="input num" defaultValue={asOf} required />
              </label>
            </ActionForm>
          </div>

          <div className="minor">
            <div className="head">
              <span className="head__title">Nhập giá tay</span>
              <span className="meta">thắng giá tự động cùng ngày</span>
            </div>
            <ActionForm action={manualPriceAction} submit="Lưu giá" buttonClass="btn btn--ghost">
              <label className="field">
                <span className="meta">Mã</span>
                <input name="commodity" className="input num" list="instruments" required />
              </label>
              <label className="field">
                <span className="meta">Giá theo đồng yết giá của mã ({unitOf('VND')} hoặc {unitOf('USD')})</span>
                <input name="price" className="input num" inputMode="decimal" required />
              </label>
              <label className="field">
                <span className="meta">Tại ngày</span>
                <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
              </label>
            </ActionForm>
          </div>

          {investAccounts.length > 0 ? (
            <div className="minor">
              <div className="head">
                <span className="head__title">Cách tính giá vốn</span>
              </div>
              <ActionForm action={costMethodAction} submit="Lưu" buttonClass="btn btn--ghost">
                <select name="accountId" className="input">
                  {investAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <select name="method" className="input">
                  <option value="avg">Bình quân gia quyền</option>
                  <option value="fifo">FIFO</option>
                </select>
              </ActionForm>
            </div>
          ) : null}

          {manualAssets.length > 0 ? (
            <div className="minor">
              <div className="head">
                <span className="head__title">Đánh giá lại tài sản</span>
                <span className="meta">BĐS, xe, tài sản khác</span>
              </div>
              <ActionForm action={revalueAction} submit="Ghi đánh giá lại" buttonClass="btn btn--ghost">
                <select name="accountId" className="input">
                  {manualAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.currency}
                    </option>
                  ))}
                </select>
                <label className="field">
                  <span className="meta">Giá trị mới</span>
                  <input name="value" className="input num" inputMode="decimal" required />
                </label>
                <label className="field">
                  <span className="meta">Tại ngày</span>
                  <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
                </label>
              </ActionForm>
            </div>
          ) : null}
        </aside>
      </Frame>
    </>
  );
}
