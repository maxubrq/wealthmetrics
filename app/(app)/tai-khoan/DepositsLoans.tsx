import Link from 'next/link';
import { closeDepositEarlyAction, closeManualDepositAction, loanAction, recordDepositInterestAction, rescheduleLoanAction } from '../actions';
import { RescheduleFields } from './ScheduleRows';
import { ActionForm } from '@/src/components/ActionForm';
import { Amount } from '@/src/components/Amount';
import type { Tx } from '@/src/db/client';
import { accruedToDate, balanceOf, depositYield, earlyCloseSuggestion, installmentsOf, listDeposits, listLoans, loanStatus, type Account } from '@/src/ledger';
import { formatDate, formatExact, formatPercent } from '@/src/lib/format';

const MODE: Record<string, string> = { at_maturity: 'lãi cuối kỳ', periodic: 'lãi định kỳ', manual: 'nhập lãi tay' };
const ROLL: Record<string, string> = { none: 'không tái tục', principal: 'tái tục gốc', principal_interest: 'tái tục gốc và lãi' };
const REPAY: Record<string, string> = { bullet: 'trả một lần', equal_principal: 'gốc đều', annuity: 'niên kim', custom: 'lịch riêng' };

/** Net interest and net %/year of a manual-interest deposit, or a note when nothing is booked yet. */
function ManualYield({ m }: { m: { deposit: { currency: string }; yield: Awaited<ReturnType<typeof depositYield>> } | undefined }) {
  if (!m) return null;
  const y = m.yield;
  if (y.annualNetRate === null) return <span className="meta">chưa ghi lãi</span>;
  return (
    <>
      <Amount value={y.net} commodity={m.deposit.currency} sign="always" />
      <div className="meta num">{formatPercent(y.annualNetRate)}/năm ròng</div>
    </>
  );
}

/** Term deposits and money lent (SPEC "Lãi dồn tích", "Cho vay"): terms, status, and their forms. */
export async function DepositsLoans({ sql, asOf, cashAccounts, addHref }: { sql: Tx; asOf: string; cashAccounts: Account[]; addHref: (kind: string) => string }) {
  const deposits = await listDeposits(sql, { open: true });
  const manualRows = await Promise.all(
    deposits
      .filter((d) => d.interestMode === 'manual')
      .map(async (d) => ({ deposit: d, yield: await depositYield(sql, d.id, asOf), balance: await balanceOf(sql, d.accountId, d.currency, asOf) })),
  );
  const manualById = new Map(manualRows.map((m) => [m.deposit.id, m]));
  const fixedDeposits = deposits.filter((d) => d.interestMode !== 'manual');
  const loans = await listLoans(sql, { open: true });
  const loanRows = await Promise.all(loans.map(async (l) => ({ loan: l, status: await loanStatus(sql, l, asOf), count: (await installmentsOf(sql, l.id)).length })));
  const cashOptions = cashAccounts.map((a) => (
    <option key={a.id} value={a.id}>
      {a.name} · {a.currency}
    </option>
  ));

  return (
    <>
      <section className="block">
        <div className="head">
          <span className="head__title">Tiền gửi có kỳ hạn</span>
          <span className="meta num">lãi dồn tích đến hôm nay, chưa ghi sổ phần sau cuối tháng</span>
          <Link className="btn btn--ghost" href={addHref('tiet-kiem')}>
            + Mở sổ
          </Link>
        </div>
        <div className="scroll-x">
          <table className="tbl">
            <thead>
              <tr>
                <th>Sổ</th>
                <th>Gốc</th>
                <th>Lãi suất</th>
                <th className="left">Kỳ hạn</th>
                <th>Đáo hạn</th>
                <th>Lãi dồn tích</th>
              </tr>
            </thead>
            <tbody>
              {deposits.length === 0 ? (
                <tr>
                  <td className="meta" colSpan={6}>
                    chưa có sổ tiết kiệm
                  </td>
                </tr>
              ) : null}
              {deposits.map((d) => (
                <tr key={d.id}>
                  <td>{d.name}</td>
                  <td>
                    <Amount value={d.principal} commodity={d.currency} />
                  </td>
                  <td className="num">{d.interestMode === 'manual' ? '—' : formatPercent(d.rate)}</td>
                  <td className="left meta">
                    {MODE[d.interestMode]}
                    {d.periodMonths ? ` ${d.periodMonths} tháng/lần` : ''}
                    {d.interestMode === 'manual' ? '' : ` · ${ROLL[d.rollover]}`}
                  </td>
                  <td className="num">{d.maturesOn ? formatDate(d.maturesOn) : '—'}</td>
                  <td>
                    {manualById.get(d.id) ? (
                      <ManualYield m={manualById.get(d.id)} />
                    ) : (
                      <Amount value={accruedToDate(d, asOf)} commodity={d.currency} sign="always" />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {manualRows.length > 0 ? (
          <>
            <details className="minor">
              <summary className="head__title">Ghi lãi khoản gửi nhập lãi tay</summary>
              <ActionForm action={recordDepositInterestAction} idempotent submit="Ghi lãi" className="stack" buttonClass="btn btn--ghost">
                <select name="depositId" className="input">
                  {manualRows.map((m) => (
                    <option key={m.deposit.id} value={m.deposit.id}>
                      {m.deposit.name}
                    </option>
                  ))}
                </select>
                <label className="field">
                  <span className="meta">Ngày nhận lãi</span>
                  <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
                </label>
                <label className="field">
                  <span className="meta">Lãi gộp</span>
                  <input name="gross" className="input num" inputMode="decimal" required />
                </label>
                <div className="inline" style={{ gap: 12 }}>
                  <input name="fee" className="input num" inputMode="decimal" placeholder="Phí" style={{ flex: 1 }} />
                  <input name="tax" className="input num" inputMode="decimal" placeholder="Thuế" style={{ flex: 1 }} />
                </div>
                <select name="into" className="input" defaultValue="deposit">
                  <option value="deposit">Nhập vào khoản gửi</option>
                  <option value="payout">Về tài khoản nhận</option>
                </select>
              </ActionForm>
            </details>
            <details className="danger">
              <summary className="head__title">Đóng khoản gửi nhập lãi tay</summary>
              <ActionForm
                action={closeManualDepositAction}
                submit="Đóng khoản gửi"
                className="stack"
                buttonClass="btn btn--ghost"
                confirm={{ arm: 'Bấm lần nữa để đóng {depositId}', note: 'Chỉ đóng được khi số dư bằng 0.' }}
              >
                <select name="depositId" className="input">
                  {manualRows
                    .filter((m) => m.balance.isZero())
                    .map((m) => (
                      <option key={m.deposit.id} value={m.deposit.id}>
                        {m.deposit.name}
                      </option>
                    ))}
                </select>
                <label className="field">
                  <span className="meta">Ngày đóng</span>
                  <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
                </label>
              </ActionForm>
            </details>
          </>
        ) : null}
        {fixedDeposits.length > 0 ? (
          <details className="danger">
            <summary className="head__title">Tất toán trước hạn</summary>
            <ActionForm
              action={closeDepositEarlyAction}
              submit="Ghi tất toán"
              className="stack"
              buttonClass="btn btn--ghost"
              confirm={{ arm: 'Bấm lần nữa để tất toán {depositId}', note: 'Lãi đã dồn tích được điều chỉnh theo số thực nhận.' }}
            >
              <select name="depositId" className="input">
                {fixedDeposits.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · gợi ý hôm nay {formatExact(earlyCloseSuggestion(d, asOf))}
                  </option>
                ))}
              </select>
              <label className="field">
                <span className="meta">Số tiền thực nhận</span>
                <input name="received" className="input num" inputMode="decimal" required />
              </label>
              <label className="field">
                <span className="meta">Ngày</span>
                <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
              </label>
            </ActionForm>
          </details>
        ) : null}
      </section>

      <section className="block">
        <div className="head">
          <span className="head__title">Cho vay</span>
          <span className="meta num">lãi ghi khi thực thu · trạng thái tính từ lịch trả</span>
          <Link className="btn btn--ghost" href={addHref('cho-vay')}>
            + Cho vay
          </Link>
        </div>
        <div className="scroll-x">
          <table className="tbl">
            <thead>
              <tr>
                <th>Người vay</th>
                <th>Còn phải thu</th>
                <th>Lãi suất</th>
                <th className="left">Lịch</th>
                <th>Kỳ tới</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {loanRows.length === 0 ? (
                <tr>
                  <td className="meta" colSpan={6}>
                    chưa có khoản cho vay
                  </td>
                </tr>
              ) : null}
              {loanRows.map(({ loan, status, count }) => (
                <tr key={loan.id}>
                  <td>{loan.counterparty}</td>
                  <td>
                    <Amount value={status.outstanding} commodity={loan.currency} />
                    {status.provision.isPositive() ? <span className="meta"> · dự phòng {formatExact(status.provision)}</span> : null}
                  </td>
                  <td className="num">{formatPercent(loan.rate)}</td>
                  <td className="left meta">
                    {REPAY[loan.repayment]} · {count} kỳ
                  </td>
                  <td className="num">{status.next ? `${formatDate(status.next.dueOn)} · ${formatExact(status.next.principal.plus(status.next.interest))}` : '—'}</td>
                  <td className={`num${status.lateDays > 0 ? ' out' : ' meta'}`}>{status.lateDays > 0 ? `Trễ ${status.lateDays} ngày` : 'Đúng hạn'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {loanRows.length > 0 ? (
          <details className="minor">
            <summary className="head__title">Thu nợ, dự phòng</summary>
            <ActionForm action={loanAction} submit="Ghi" className="stack" buttonClass="btn btn--ghost">
              <select name="loanId" className="input">
                {loanRows.map(({ loan }) => (
                  <option key={loan.id} value={loan.id}>
                    {loan.counterparty}
                  </option>
                ))}
              </select>
              <select name="op" className="input">
                <option value="collect">Thu gốc và lãi</option>
                <option value="provision">Trích dự phòng (nghi khó đòi)</option>
                <option value="writeback">Hoàn nhập dự phòng</option>
              </select>
              <div className="inline" style={{ gap: 12 }}>
                <label className="field" style={{ flex: 1 }}>
                  <span className="meta">Gốc thu</span>
                  <input name="principal" className="input num" inputMode="decimal" />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  <span className="meta">Lãi thu</span>
                  <input name="interest" className="input num" inputMode="decimal" />
                </label>
              </div>
              <label className="field">
                <span className="meta">Số tiền dự phòng / hoàn nhập</span>
                <input name="amount" className="input num" inputMode="decimal" />
              </label>
              <label className="field">
                <span className="meta">Tiền về (khi thu nợ)</span>
                <select name="cashAccountId" className="input">
                  {cashOptions}
                </select>
              </label>
              <label className="field">
                <span className="meta">Ngày</span>
                <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
              </label>
            </ActionForm>
          </details>
        ) : null}
        {loanRows.length > 0 ? (
          <details className="minor">
            <summary className="head__title">Đổi lịch trả</summary>
            <ActionForm action={rescheduleLoanAction} submit="Lưu lịch mới" className="stack" buttonClass="btn btn--ghost">
              <RescheduleFields
                loans={loanRows.map(({ loan, status }) => ({ id: loan.id, name: loan.counterparty, outstanding: status.outstanding.toFixed(), currency: loan.currency }))}
              />
            </ActionForm>
          </details>
        ) : null}
        {loanRows.length > 0 ? (
          <details className="danger">
            <summary className="head__title">Xoá nợ</summary>
            <ActionForm
              action={loanAction}
              submit="Xoá nợ"
              className="stack"
              buttonClass="btn btn--ghost"
              confirm={{ arm: 'Bấm lần nữa để xoá nợ {loanId}', note: 'Phần còn nợ trừ vào dự phòng, phần vượt ghi chi phí; khoản vay đóng.' }}
            >
              <input type="hidden" name="op" value="writeoff" />
              <select name="loanId" className="input">
                {loanRows.map(({ loan }) => (
                  <option key={loan.id} value={loan.id}>
                    {loan.counterparty}
                  </option>
                ))}
              </select>
              <label className="field">
                <span className="meta">Ngày</span>
                <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
              </label>
            </ActionForm>
          </details>
        ) : null}
      </section>
    </>
  );
}
