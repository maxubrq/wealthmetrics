'use client';

import { useState } from 'react';
import { Decimal, parseUserAmount } from '@/src/ledger/money';
import { formatExact } from '@/src/lib/format';

interface Row {
  id: number;
  dueOn: string;
  principal: string;
  interest: string;
}

const sumOf = (rows: Row[]): Decimal | null => {
  try {
    return rows.reduce((t, r) => (r.principal.trim() ? t.plus(parseUserAmount(r.principal)) : t), new Decimal(0));
  } catch {
    return null;
  }
};

/**
 * One line per instalment (date, principal, interest), posted as repeated fields dueOn /
 * schedPrincipal / schedInterest. Shows the principal total against what it must equal.
 */
export function ScheduleRows({ target }: { target?: string }) {
  const [rows, setRows] = useState<Row[]>([{ id: 1, dueOn: '', principal: '', interest: '' }]);
  const set = (id: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const total = sumOf(rows);
  const goal = target ? new Decimal(target) : null;
  return (
    <div className="stack" style={{ gap: 8 }}>
      {rows.map((r, k) => (
        <div key={r.id} className="inline" style={{ gap: 8 }}>
          <input name="dueOn" type="date" className="input num" aria-label={`Kỳ ${k + 1}: ngày đến hạn`} value={r.dueOn} onChange={(e) => set(r.id, { dueOn: e.target.value })} style={{ flex: 3 }} />
          <input name="schedPrincipal" className="input num" inputMode="decimal" placeholder="gốc" aria-label={`Kỳ ${k + 1}: gốc`} value={r.principal} onChange={(e) => set(r.id, { principal: e.target.value })} style={{ flex: 3 }} />
          <input name="schedInterest" className="input num" inputMode="decimal" placeholder="lãi" aria-label={`Kỳ ${k + 1}: lãi`} value={r.interest} onChange={(e) => set(r.id, { interest: e.target.value })} style={{ flex: 2 }} />
          <button type="button" className="btn btn--ghost" aria-label={`Bỏ kỳ ${k + 1}`} disabled={rows.length === 1} onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}>
            ×
          </button>
        </div>
      ))}
      <div className="row">
        <button type="button" className="btn btn--ghost" onClick={() => setRows((rs) => [...rs, { id: Math.max(...rs.map((x) => x.id)) + 1, dueOn: '', principal: '', interest: '' }])}>
          + Thêm kỳ
        </button>
        <span className={`meta num${goal && total && !total.eq(goal) ? ' out' : ''}`}>
          {total === null ? 'số tiền chưa hợp lệ' : `tổng gốc ${formatExact(total, { decimals: total.decimalPlaces() })}${goal ? ` / cần ${formatExact(goal, { decimals: goal.decimalPlaces() })}` : ''}`}
        </span>
      </div>
    </div>
  );
}

/** The repayment choice of the loan form: generated schedules ask count and months, a custom one asks each line. */
export function RepaymentFields() {
  const [repayment, setRepayment] = useState('bullet');
  return (
    <>
      <select name="repayment" className="input" value={repayment} onChange={(e) => setRepayment(e.target.value)}>
        <option value="bullet">Trả một lần cuối kỳ</option>
        <option value="equal_principal">Gốc đều mỗi kỳ</option>
        <option value="annuity">Niên kim (trả đều)</option>
        <option value="custom">Lịch riêng (nhập từng kỳ)</option>
      </select>
      {repayment === 'custom' ? (
        <>
          <span className="meta">Mỗi dòng một kỳ: ngày đến hạn, gốc, lãi. Tổng gốc bằng số cho vay.</span>
          <ScheduleRows />
        </>
      ) : (
        <div className="inline" style={{ gap: 12 }}>
          <label className="field" style={{ flex: 1 }}>
            <span className="meta">Số kỳ</span>
            <input name="count" className="input num" inputMode="numeric" defaultValue="1" />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span className="meta">Tháng mỗi kỳ (một lần: cả kỳ hạn)</span>
            <input name="periodMonths" className="input num" inputMode="numeric" defaultValue="12" required />
          </label>
        </div>
      )}
    </>
  );
}

/** "Đổi lịch trả": pick an open loan; the new lines must add up to what it still owes. */
export function RescheduleFields({ loans }: { loans: { id: number; name: string; outstanding: string; currency: string }[] }) {
  const [loanId, setLoanId] = useState(String(loans[0]?.id ?? ''));
  const loan = loans.find((l) => String(l.id) === loanId);
  return (
    <>
      <select name="loanId" className="input" value={loanId} onChange={(e) => setLoanId(e.target.value)}>
        {loans.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name} · còn {formatExact(new Decimal(l.outstanding), { decimals: new Decimal(l.outstanding).decimalPlaces() })} {l.currency}
          </option>
        ))}
      </select>
      <span className="meta">Lịch mới cho phần còn nợ, tính từ hôm nay. Phần đã thu giữ nguyên; lịch cũ vẫn lưu.</span>
      <ScheduleRows key={loanId} {...(loan ? { target: loan.outstanding } : {})} />
    </>
  );
}
