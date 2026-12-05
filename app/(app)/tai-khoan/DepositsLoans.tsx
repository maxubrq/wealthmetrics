import { closeDepositEarlyAction, closeManualDepositAction, createDepositAction, createLoanAction, loanAction, recordDepositInterestAction } from '../actions';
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
export async function DepositsLoans({ sql, asOf, cashAccounts }: { sql: Tx; asOf: string; cashAccounts: Account[] }) {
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
        <details className="minor">
          <summary className="head__title">Mở sổ tiết kiệm</summary>
          <ActionForm action={createDepositAction} submit="Mở sổ" className="stack" buttonClass="btn btn--ghost">
            <input name="name" className="input" placeholder="Tên, ví dụ TCB 6 tháng 12/2026" required />
            <input name="institution" className="input" placeholder="Ngân hàng" />
            <div className="inline" style={{ gap: 12 }}>
              <label className="field" style={{ flex: 2 }}>
                <span className="meta">Số tiền gửi</span>
                <input name="principal" className="input num" inputMode="decimal" required />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="meta">Loại tiền</span>
                <select name="currency" className="input num" defaultValue="VND">
                  <option>VND</option>
                  <option>USD</option>
                </select>
              </label>
            </div>
            <div className="inline" style={{ gap: 12 }}>
              <label className="field" style={{ flex: 1 }}>
                <span className="meta">Lãi suất %/năm</span>
                <input name="rate" className="input num" inputMode="decimal" placeholder="6,2 (bỏ trống nếu nhập lãi tay)" />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="meta">Lãi rút trước hạn %/năm</span>
                <input name="earlyRate" className="input num" inputMode="decimal" placeholder="0,1" />
              </label>
            </div>
            <div className="inline" style={{ gap: 12 }}>
              <label className="field" style={{ flex: 1 }}>
                <span className="meta">Ngày gửi</span>
                <input name="openedOn" type="date" className="input num" defaultValue={asOf} required />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="meta">Kỳ hạn (tháng)</span>
                <input name="termMonths" className="input num" inputMode="numeric" placeholder="6" />
              </label>
            </div>
            <label className="field">
              <span className="meta">hoặc ngày đáo hạn</span>
              <input name="maturesOn" type="date" className="input num" />
            </label>
            <div className="inline" style={{ gap: 12 }}>
              <select name="interestMode" className="input" style={{ flex: 1 }}>
                <option value="at_maturity">Lãi cuối kỳ</option>
                <option value="periodic">Lãi định kỳ</option>
                <option value="manual">Nhập lãi tay (không kỳ hạn, không tái tục)</option>
              </select>
              <input name="periodMonths" className="input num" inputMode="numeric" placeholder="tháng/kỳ" style={{ flex: 1 }} />
            </div>
            <select name="rollover" className="input">
              <option value="none">Không tái tục</option>
              <option value="principal">Tái tục gốc, lãi về tài khoản</option>
              <option value="principal_interest">Tái tục gốc và lãi</option>
            </select>
            <label className="field">
              <span className="meta">Tiền từ</span>
              <select name="from" className="input">
                {cashOptions}
                <option value="opening">Đã gửi từ trước (số dư đầu kỳ)</option>
              </select>
            </label>
            <label className="field">
              <span className="meta">Lãi và gốc về</span>
              <select name="payoutAccountId" className="input">
                {cashOptions}
              </select>
            </label>
          </ActionForm>
        </details>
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
            <details className="minor">
              <summary className="head__title">Đóng khoản gửi nhập lãi tay</summary>
              <ActionForm action={closeManualDepositAction} submit="Đóng khoản gửi" className="stack" buttonClass="btn btn--ghost" confirm="Đóng khoản gửi? Chỉ đóng được khi số dư bằng 0.">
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
          <details className="minor">
            <summary className="head__title">Tất toán trước hạn</summary>
            <ActionForm action={closeDepositEarlyAction} submit="Ghi tất toán" className="stack" buttonClass="btn btn--ghost" confirm="Tất toán trước hạn? Lãi đã dồn tích sẽ được điều chỉnh theo số thực nhận.">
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
        <details className="minor">
          <summary className="head__title">Ghi khoản cho vay mới</summary>
          <ActionForm action={createLoanAction} submit="Ghi khoản vay" className="stack" buttonClass="btn btn--ghost">
            <input name="counterparty" className="input" placeholder="Người vay" required />
            <div className="inline" style={{ gap: 12 }}>
              <label className="field" style={{ flex: 2 }}>
                <span className="meta">Số tiền</span>
                <input name="principal" className="input num" inputMode="decimal" required />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="meta">Loại tiền</span>
                <select name="currency" className="input num" defaultValue="VND">
                  <option>VND</option>
                  <option>USD</option>
                </select>
              </label>
            </div>
            <div className="inline" style={{ gap: 12 }}>
              <label className="field" style={{ flex: 1 }}>
                <span className="meta">Lãi suất %/năm, 0 nếu không lãi</span>
                <input name="rate" className="input num" inputMode="decimal" defaultValue="0" />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span className="meta">Ngày giải ngân</span>
                <input name="disbursedOn" type="date" className="input num" defaultValue={asOf} required />
              </label>
            </div>
            <select name="repayment" className="input">
              <option value="bullet">Trả một lần cuối kỳ</option>
              <option value="equal_principal">Gốc đều mỗi kỳ</option>
              <option value="annuity">Niên kim (trả đều)</option>
            </select>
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
            <input name="collateral" className="input" placeholder="Tài sản bảo đảm (nếu có)" />
            <input name="note" className="input" placeholder="Ghi chú, nơi lưu giấy vay" />
            <label className="field">
              <span className="meta">Tiền đi từ</span>
              <select name="from" className="input">
                {cashOptions}
                <option value="opening">Đã cho vay từ trước (số dư đầu kỳ)</option>
              </select>
            </label>
          </ActionForm>
        </details>
        {loanRows.length > 0 ? (
          <details className="minor">
            <summary className="head__title">Thu nợ, dự phòng, xoá nợ</summary>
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
                <option value="writeoff">Xoá nợ phần còn lại</option>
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
      </section>
    </>
  );
}
