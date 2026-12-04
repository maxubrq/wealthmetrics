import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { createRecurringAction, setBudgetAction, setRecurringEnabledAction } from '../actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Frame, FrameSkeleton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { budgetReport, Decimal, listAccounts, listRecurringRules, monthStart, type Account } from '@/src/ledger';
import { todayVN, timeVN } from '@/src/lib/dates';
import { formatDate, formatExact, formatShortDate, tableDecimals } from '@/src/lib/format';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<FrameSkeleton active="budget" title="Ngân sách" />}>
      <Budget searchParams={searchParams} />
    </Suspense>
  );
}

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map((x) => parseInt(x, 10)) as [number, number];
  const t = y * 12 + (m - 1) + by;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

const pct = (d: Decimal) => `${d.times(100).toDecimalPlaces(0).toFixed()} %`;

async function Budget({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const sp = await searchParams;
  const sql = getSql();
  const now = new Date();
  const today = todayVN(now);
  const ym = typeof sp.thang === 'string' && /^\d{4}-\d{2}$/.test(sp.thang) ? sp.thang : today.slice(0, 7);
  const editing = sp.sua === '1';
  const [r, rules, accounts] = await Promise.all([
    budgetReport(sql, { month: `${ym}-01`, today }),
    listRecurringRules(sql),
    listAccounts(sql),
  ]);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const [y, m] = ym.split('-');
  const left = r.totalLimit.minus(r.totalSpent);
  const days = new Date(Date.UTC(parseInt(y ?? '0', 10), parseInt(m ?? '0', 10), 0)).getUTCDate();
  const upcoming = r.rows.flatMap((row) => row.upcoming.map((u) => ({ ...u, category: row.account.name }))).sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  const payFrom = accounts.filter((a) => !a.isPlaceholder && !a.hidden && a.currency && (a.type === 'asset' || a.type === 'liability'));
  const counters = accounts.filter((a) => !a.isPlaceholder && !a.hidden && (a.type === 'expense' || a.type === 'income' || a.type === 'liability'));
  const label = (a: Account) => a.path.replace(/:/g, ' · ');

  return (
    <>
      <TopBar
        active="budget"
        right={
          <>
            <span className="num">
              <Link href={`/ngan-sach?thang=${shiftMonth(ym, -1)}`} className="topbar__link" aria-label="Tháng trước">‹</Link> {m}/{y}{' '}
              <Link href={`/ngan-sach?thang=${shiftMonth(ym, 1)}`} className="topbar__link" aria-label="Tháng sau">›</Link>
            </span>
            <Link href={`/ngan-sach?thang=${ym}${editing ? '' : '&sua=1'}`} className="btn btn--ghost">
              {editing ? 'Xong' : 'Sửa hạn mức'}
            </Link>
          </>
        }
      />
      <Frame title="Ngân sách" foot={['07 Ngân sách', 'Sổ Cá nhân · 10 hạng mục', `Cập nhật ${timeVN(now)} · ${formatDate(today)}`]}>
        <section className="col-1-8 block">
          <div className="head">
            <span className="head__title">Chi tiêu tháng {m}</span>
            <span className="meta num">
              đã qua {r.pace.times(days).toDecimalPlaces(0).toFixed()} / {days} ngày · vạch dọc = nhịp đều
            </span>
          </div>
          <div className="figures">
            <div>
              <div className="meta">Đã chi</div>
              <div className={`figure${r.totalSpent.isZero() ? '' : ' out'}`}>{formatExact(r.totalSpent.neg())}</div>
            </div>
            <div>
              <div className="meta">Hạn mức</div>
              <div className="figure">{formatExact(r.totalLimit)}</div>
            </div>
            <div>
              <div className="meta">Còn lại</div>
              <div className={`figure${left.isNegative() ? ' out' : ''}`}>{formatExact(left)}</div>
            </div>
          </div>
          {r.missingRates.length ? (
            <p className="hint">Thiếu tỷ giá {r.missingRates.join(', ')}/VND: các khoản chi bằng loại tiền này chưa được tính.</p>
          ) : null}
          <div className={`budget-row budget-row--head${editing ? ' budget-row--edit' : ''}`}>
            <span className="meta">Hạng mục</span>
            <span className="meta" />
            <span className="meta">Đã chi, ₫</span>
            <span className="meta">{editing ? 'Hạn mức, ₫' : 'Còn lại, ₫'}</span>
          </div>
          {r.rows.map((row) => {
            const over = row.ratio?.gt(1) ?? false;
            const width = row.ratio ? Decimal.min(row.ratio, 1).times(100).toFixed(2) : '0';
            const rest = row.limit ? row.limit.minus(row.spent) : null;
            return (
              <div key={row.account.id} className={`budget-row${editing ? ' budget-row--edit' : ''}`}>
                <span>
                  {row.account.name}{' '}
                  {row.ratio ? <span className="meta num">{pct(row.ratio)}</span> : row.limit ? null : <span className="meta">chưa đặt</span>}
                </span>
                <span className="bar" aria-hidden="true">
                  <span className={`bar__fill${over ? ' bar__fill--over' : ''}`} style={{ width: `${width}%` }} />
                  <span className="bar__pace" style={{ left: `${r.pace.times(100).toFixed(2)}%` }} />
                </span>
                <span className="num">{formatExact(row.spent)}</span>
                {editing ? (
                  <ActionForm action={setBudgetAction} submit="Lưu" buttonClass="btn btn--small btn--ghost" className="inline-tight">
                    <input type="hidden" name="accountId" value={row.account.id} />
                    <input type="hidden" name="month" value={ym} />
                    <input className="input num" name="amount" aria-label={`Hạn mức ${row.account.name}`} defaultValue={row.limit ? formatExact(row.limit) : ''} style={{ height: 32, flex: 1 }} />
                  </ActionForm>
                ) : (
                  <span className={`num${rest?.isNegative() ? ' out' : ' quiet'}`}>{rest ? formatExact(rest) : '–'}</span>
                )}
              </div>
            );
          })}
          <div className="meta" style={{ marginTop: 8 }}>
            Thuế, trả gốc nợ và chuyển giữa các tài khoản không nằm trong ngân sách. Lãi vay thì có (ghi vào hạng mục của khoản vay, mặc định Khác).
          </div>
        </section>

        <section className="col-9-12 block block--side">
          <div className="head">
            <span className="head__title">Định kỳ sắp tới</span>
            <span className="meta num">tới {formatShortDate(`${ym}-${String(days).padStart(2, '0')}`)}</span>
          </div>
          {upcoming.length === 0 ? <p className="empty">Không có khoản nào tới cuối tháng.</p> : null}
          {upcoming.map((u, i) => (
            <div key={i} className="row" style={{ display: 'block', padding: '12px 0' }}>
              <div className="inline" style={{ justifyContent: 'space-between' }}>
                <span>{u.name}</span>
                <span className="num out">{formatExact(u.amount.neg())}</span>
              </div>
              <div className="meta inline" style={{ justifyContent: 'space-between' }}>
                <span className="num">{formatShortDate(u.dueOn)}</span>
                <span>{u.category}</span>
              </div>
            </div>
          ))}
          <div className="meta" style={{ marginTop: 12 }}>
            Đến hạn, app tạo bản nháp trong Hộp duyệt. Khớp với sao kê thì tự ghép, không tạo trùng.
          </div>

          <div className="minor">
            <div className="meta">Tất cả khoản định kỳ</div>
            {rules.map((rule) => {
              const amount = new Decimal(rule.amount);
              return (
                <div key={rule.id} className="row" style={{ display: 'block', padding: '12px 0' }}>
                  <div className="inline" style={{ justifyContent: 'space-between' }}>
                    <span className={rule.enabled ? undefined : 'quiet'}>{rule.name}</span>
                    <span className={`num${amount.isNegative() && rule.enabled ? ' out' : ' quiet'}`}>
                      {formatExact(amount, { decimals: tableDecimals(rule.commodity) })}
                    </span>
                  </div>
                  <div className="inline meta" style={{ justifyContent: 'space-between' }}>
                    <span>
                      {byId.get(rule.accountId)?.name} → {byId.get(rule.counterAccountId)?.name} ·{' '}
                      {rule.enabled ? <>kỳ tới <span className="meta num">{formatShortDate(rule.nextOn)}</span></> : 'đã tắt'}
                    </span>
                    <ActionForm action={setRecurringEnabledAction} submit={rule.enabled ? 'Tắt' : 'Bật'} buttonClass="btn btn--quiet" className="inline">
                      <input type="hidden" name="id" value={rule.id} />
                      <input type="hidden" name="enabled" value={rule.enabled ? 'false' : 'true'} />
                    </ActionForm>
                  </div>
                </div>
              );
            })}
          </div>

          <details className="minor">
            <summary>+ Thêm khoản định kỳ</summary>
            <ActionForm action={createRecurringAction} submit="Thêm">
              <label className="field">
                <span className="meta">Tên</span>
                <input className="input" name="name" required />
              </label>
              <label className="field">
                <span className="meta">Trả từ / nhận vào</span>
                <select className="input" name="accountId" required defaultValue="">
                  <option value="" disabled>Chọn tài khoản</option>
                  {payFrom.map((a) => (
                    <option key={a.id} value={a.id}>{label(a)}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="meta">Hạng mục / tài khoản đối ứng</span>
                <select className="input" name="counterAccountId" required defaultValue="">
                  <option value="" disabled>Chọn tài khoản</option>
                  {counters.map((a) => (
                    <option key={a.id} value={a.id}>{label(a)}</option>
                  ))}
                </select>
              </label>
              <div className="grid-2">
                <label className="field">
                  <span className="meta">Số tiền</span>
                  <input className="input num" name="amount" required inputMode="decimal" />
                </label>
                <label className="field">
                  <span className="meta">Chiều</span>
                  <select className="input" name="direction" defaultValue="out">
                    <option value="out">Tiền ra</option>
                    <option value="in">Tiền vào</option>
                  </select>
                </label>
                <label className="field">
                  <span className="meta">Lặp</span>
                  <select className="input" name="freq" defaultValue="monthly">
                    <option value="monthly">Hằng tháng</option>
                    <option value="weekly">Hằng tuần</option>
                    <option value="yearly">Hằng năm</option>
                  </select>
                </label>
                <label className="field">
                  <span className="meta">Hạn đầu tiên</span>
                  <input className="input" type="date" name="startOn" required defaultValue={monthStart(today) === `${ym}-01` ? today : `${ym}-01`} />
                </label>
                <label className="field">
                  <span className="meta">Kết thúc (không bắt buộc)</span>
                  <input className="input" type="date" name="endOn" />
                </label>
              </div>
              <label className="inline" style={{ gap: 8 }}>
                <input type="checkbox" name="autoPost" style={{ accentColor: 'var(--ink)', width: 16, height: 16 }} />
                <span>Tự ghi sổ khi đến hạn (không chờ duyệt)</span>
              </label>
            </ActionForm>
          </details>
        </section>
      </Frame>
    </>
  );
}
