import { connection } from 'next/server';
import { Suspense } from 'react';
import { archiveGoalAction, createGoalAction, updateGoalAction } from '../actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Frame, FrameSkeleton, NewEntryButton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { goalProgress, type Decimal, type GoalMetric, type GoalProgress, type GoalStatus } from '@/src/ledger';
import { timeVN, todayVN } from '@/src/lib/dates';
import { formatDate, formatExact, formatPercent, tableDecimals, unitOf } from '@/src/lib/format';

const METRIC_LABEL: Record<GoalMetric, string> = {
  net_worth: 'Tài sản ròng',
  savings_rate: 'Tỷ lệ tiết kiệm',
  max_debt: 'Nợ tối đa',
  net_take_home: 'Thực nhận từ doanh thu app',
};
const STATUS_LABEL: Record<GoalStatus, string> = {
  reached: 'Đã đạt',
  overdue: 'Quá hạn',
  on_track: 'Kịp',
  behind: 'Chưa kịp',
  unknown: 'Chưa đủ dữ liệu',
};
const CURRENCIES = ['VND', 'USD'];

export default function Page() {
  return (
    <Suspense fallback={<FrameSkeleton active="goals" title="Mục tiêu" />}>
      <Goals />
    </Suspense>
  );
}

function money(v: Decimal | null, ccy: string): string {
  return v ? `${formatExact(v, { decimals: tableDecimals(ccy) })} ${unitOf(ccy)}` : '–';
}

/** Figures of one goal as text: ratio goals in percent, the rest in the goal's currency. */
function figures(p: GoalProgress) {
  const g = p.goal;
  if (g.metric === 'savings_rate') {
    return {
      target: formatPercent(g.target),
      current: p.current ? formatPercent(p.current) : '–',
      gap: p.gap ? formatPercent(p.gap, { sign: 'always' }) : '–',
      perMonth: p.perMonth && p.monthsLeft > 0 ? `${money(p.perMonth, 'VND')} để dành` : '–',
    };
  }
  const ccy = g.currency ?? 'VND';
  const needs = p.status !== 'reached' && p.perMonth;
  return {
    target: money(g.target, ccy),
    current: money(p.current, ccy),
    gap: money(p.gap, ccy),
    perMonth: needs ? money(p.perMonth, ccy) : '–',
  };
}

async function Goals() {
  await connection(); // request-time data
  const now = new Date();
  const today = todayVN(now);
  const rows = await goalProgress(getSql(), { today });

  return (
    <>
      <TopBar active="goals" right={<NewEntryButton />} />
      <Frame title="Mục tiêu" foot={['Mục tiêu', `${rows.length} mục tiêu`, `Cập nhật ${timeVN(now)} · ${formatDate(today)}`]}>
        <section className="col-1-8 block" aria-labelledby="goals-title">
          <div className="head">
            <span id="goals-title" className="head__title">
              Mục tiêu
            </span>
            <span className="meta">Dự báo theo giả định ở màn Dự báo</span>
          </div>
          {rows.length === 0 ? <p className="empty">Chưa có mục tiêu nào.</p> : null}
          {rows.map((p) => {
            const f = figures(p);
            const g = p.goal;
            const bad = p.status === 'behind' || p.status === 'overdue';
            return (
              <div key={g.id} className="row" style={{ display: 'block', padding: '16px 0' }}>
                <div className="inline" style={{ justifyContent: 'space-between' }}>
                  <span>
                    {g.name} <span className="meta">{METRIC_LABEL[g.metric]}</span>
                  </span>
                  <span className={bad ? 'out' : undefined}>{STATUS_LABEL[p.status]}</span>
                </div>
                <div className="meta num">
                  Mức {f.target} · hạn {formatDate(g.dueOn)}
                  {p.monthsLeft > 0 ? ` · còn ${p.monthsLeft} tháng` : ''}
                </div>
                <div className="inline" style={{ justifyContent: 'space-between' }}>
                  <span className="meta">Hiện tại</span>
                  <span className="num">{f.current}</span>
                </div>
                <div className="inline" style={{ justifyContent: 'space-between' }}>
                  <span className="meta">Khoảng cách</span>
                  <span className="num">{f.gap}</span>
                </div>
                <div className="inline" style={{ justifyContent: 'space-between' }}>
                  <span className="meta">Cần mỗi tháng</span>
                  <span className="num">{f.perMonth}</span>
                </div>
                <details className="minor">
                  <summary>Sửa</summary>
                  <ActionForm action={updateGoalAction} submit="Lưu">
                    <input type="hidden" name="id" value={g.id} />
                    <input type="hidden" name="metric" value={g.metric} />
                    <GoalFields
                      metric={g.metric}
                      defaults={{
                        name: g.name,
                        target: g.metric === 'savings_rate' ? g.target.times(100).toFixed() : formatExact(g.target),
                        currency: g.currency ?? 'VND',
                        dueOn: g.dueOn,
                      }}
                    />
                  </ActionForm>
                  <ActionForm action={archiveGoalAction} submit="Lưu trữ" buttonClass="btn btn--quiet" confirm={{ arm: 'Bấm lần nữa để lưu trữ', note: 'Mục tiêu rời khỏi danh sách đang theo dõi.' }} className="inline">
                    <input type="hidden" name="id" value={g.id} />
                  </ActionForm>
                </details>
              </div>
            );
          })}
        </section>

        <section className="col-9-12 block block--side" aria-labelledby="new-title">
          <div className="head">
            <span id="new-title" className="head__title">
              Thêm mục tiêu
            </span>
          </div>
          <ActionForm action={createGoalAction} submit="Thêm">
            <label className="field">
              <span className="meta">Chỉ số</span>
              <select className="input" name="metric" defaultValue="net_worth">
                <option value="net_worth">{METRIC_LABEL.net_worth}</option>
                <option value="savings_rate">{METRIC_LABEL.savings_rate} (%)</option>
                <option value="max_debt">{METRIC_LABEL.max_debt}</option>
                <option value="net_take_home" disabled>
                  {METRIC_LABEL.net_take_home} (giai đoạn 2b)
                </option>
              </select>
            </label>
            <GoalFields defaults={{ name: '', target: '', currency: 'VND', dueOn: `${today.slice(0, 4)}-12-31` }} />
            <p className="meta">Với tỷ lệ tiết kiệm, mức nhập theo phần trăm (30 nghĩa là 30 %) và không chọn đơn vị tiền.</p>
          </ActionForm>
        </section>
      </Frame>
    </>
  );
}

function GoalFields({
  metric,
  defaults,
}: {
  metric?: GoalMetric;
  defaults: { name: string; target: string; currency: string; dueOn: string };
}) {
  const ratio = metric === 'savings_rate';
  return (
    <>
      <label className="field">
        <span className="meta">Tên</span>
        <input className="input" name="name" defaultValue={defaults.name} required />
      </label>
      <label className="field">
        <span className="meta">{ratio ? 'Mức (%)' : 'Mức'}</span>
        <input className="input num" name="target" inputMode="decimal" defaultValue={defaults.target} required />
      </label>
      {ratio ? null : (
        <label className="field">
          <span className="meta">Đơn vị tiền</span>
          <select className="input" name="currency" defaultValue={defaults.currency}>
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span className="meta">Kỳ hạn</span>
        <input className="input num" name="dueOn" type="date" defaultValue={defaults.dueOn} required />
      </label>
    </>
  );
}
