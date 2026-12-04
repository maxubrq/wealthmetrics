import Link from 'next/link';
import { connection } from 'next/server';
import { Suspense } from 'react';
import { importStatementAction } from '../../actions';
import { ActionForm } from '@/src/components/ActionForm';
import { Frame, FrameSkeleton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { PARSERS } from '@/src/import';
import { isReconcilable, listAccounts, listBooks, listImports } from '@/src/ledger';
import { todayVN, timeVN } from '@/src/lib/dates';
import { formatDate, formatExact, formatShortDate, tableDecimals } from '@/src/lib/format';

export default function Page() {
  return (
    <Suspense fallback={<FrameSkeleton active="ledger" title="Import sao kê" />}>
      <ImportPage />
    </Suspense>
  );
}

async function ImportPage() {
  await connection();
  const sql = getSql();
  const now = new Date();
  const [accounts, books, imports] = await Promise.all([listAccounts(sql), listBooks(sql), listImports(sql)]);
  const bookName = new Map(books.map((b) => [b.id, b.name]));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const targets = accounts.filter((a) => isReconcilable(a) && !a.hidden && a.currency);

  return (
    <>
      <TopBar active="ledger" />
      <Frame title="Import sao kê" foot={['03 Sổ cái · Import', 'Import lại cùng file không tạo dòng mới', `Cập nhật ${timeVN(now)} · ${formatDate(todayVN(now))}`]}>
        <section className="col-1-4 block">
          <div className="head">
            <span className="head__title">Import sao kê</span>
            <Link href="/so-cai" className="meta">
              ← Hộp duyệt
            </Link>
          </div>
          <ActionForm action={importStatementAction} submit="Nhập">
            <label className="field">
              <span className="meta">Tài khoản của sao kê</span>
              <select className="input" name="accountId" required defaultValue="">
                <option value="" disabled>
                  Chọn tài khoản
                </option>
                {books.map((b) => (
                  <optgroup key={b.id} label={b.name}>
                    {targets
                      .filter((a) => a.bookId === b.id)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} · {a.currency}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="meta">Định dạng</span>
              <select className="input" name="parser" defaultValue="auto">
                <option value="auto">Tự nhận dạng</option>
                {PARSERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="meta">File ({[...new Set(PARSERS.flatMap((p) => p.extensions))].join(', ')})</span>
              <input className="input" type="file" name="file" required style={{ paddingTop: 12 }} />
            </label>
          </ActionForm>
          <p className="meta" style={{ marginTop: 16 }}>
            Mỗi dòng sao kê vào hộp thư một lần (theo mã giao dịch, hoặc theo nội dung khi ngân hàng không có mã). Số dư cuối kỳ thành số dư
            đối soát của tài khoản. Các dòng mới hiện trong Hộp duyệt.
          </p>
        </section>
        <section className="col-5-12 block block--side">
          <div className="head">
            <span className="head__title">Đã import</span>
            <span className="meta num">{imports.length} lần gần nhất</span>
          </div>
          {imports.length === 0 ? (
            <p className="empty">Chưa import file nào.</p>
          ) : (
            <div className="scroll-x">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Lúc</th>
                    <th className="left">Tài khoản</th>
                    <th className="left">File</th>
                    <th>Kỳ</th>
                    <th>Dòng</th>
                    <th>Mới</th>
                    <th>Số dư cuối</th>
                  </tr>
                </thead>
                <tbody>
                  {imports.map((i) => {
                    const a = byId.get(i.accountId);
                    return (
                      <tr key={i.id}>
                        <td className="num quiet">{formatShortDate(todayVN(i.createdAt))} {timeVN(i.createdAt)}</td>
                        <td className="left">
                          {a?.name}
                          <span className="meta"> · {bookName.get(a?.bookId ?? -1)}</span>
                        </td>
                        <td className="left quiet">{i.fileName}</td>
                        <td className="num quiet">
                          {i.periodFrom && i.periodTo ? `${formatShortDate(i.periodFrom)}–${formatShortDate(i.periodTo)}` : '–'}
                        </td>
                        <td className="num">{i.rowsTotal}</td>
                        <td className="num">{i.rowsNew}</td>
                        <td className="num">
                          {i.closingBalance ? formatExact(i.closingBalance, { decimals: tableDecimals(a?.currency ?? 'VND') }) : '–'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </Frame>
    </>
  );
}
