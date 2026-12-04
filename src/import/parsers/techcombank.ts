/**
 * Techcombank "Sổ phụ kiêm phiếu báo nợ/có" exported as .xlsx (bilingual header block, table with
 * Ngày giao dịch · Đối tác · NH đối tác · Diễn giải · Số bút toán · Nợ TKTT · Có TKTT · Số dư,
 * page-break rows inside the table, "Số dư đầu kỳ" / "Cộng doanh số" / "Số dư cuối kỳ" rows).
 * Amounts are text with ',' grouping thousands. The CSV export of the same sheet reads the same. The "Sinh lời tự động" appendix after the
 * table only shows how the balance is allocated; it is not read.
 */
import { Decimal } from '@/src/ledger/money';
import { cellAmount, cellDate, checkBalances, column, findRow, ftext, isDateCell, rawOf, readGrid, tryGrid, valueAfter } from '../sheet';
import { StatementError, type StatementLine, type StatementParser } from '../types';
import { amountString } from '../values';
import { cellText } from '../xlsx';

export const techcombank: StatementParser = {
  id: 'techcombank',
  label: 'Techcombank: sổ phụ tài khoản (.xlsx hoặc .csv)',
  extensions: ['xlsx', 'csv'],
  detect(bytes) {
    const rows = tryGrid(bytes);
    return !!rows && findRow(rows, 'ngan hang tmcp ky thuong') >= 0 && findRow(rows, 'ngay giao dich') >= 0;
  },
  parse(bytes) {
    const rows = readGrid(bytes);
    const h = findRow(rows, 'ngay giao dich');
    const header = rows[h];
    if (h < 0 || !header) throw new StatementError('không thấy bảng giao dịch Techcombank (cột "Ngày giao dịch")');
    const col = {
      date: column(header, (t) => t.startsWith('ngay giao dich')),
      party: column(header, (t) => t.startsWith('doi tac')),
      details: column(header, (t) => t.startsWith('dien giai')),
      ref: column(header, (t) => t.startsWith('so but toan')),
      debit: column(header, (t) => t.startsWith('no tktt')),
      credit: column(header, (t) => t.startsWith('co tktt')),
      balance: column(header, (t) => t.startsWith('so du')),
    };
    if (col.date === undefined || col.details === undefined || col.debit === undefined || col.credit === undefined || col.balance === undefined) {
      throw new StatementError('bảng Techcombank thiếu cột Diễn giải, Nợ, Có hoặc Số dư');
    }

    const period = rows.flatMap((r) => r.filter(isDateCell)).slice(0, 2).map(cellDate);
    let opening: Decimal | null = null;
    let closing: Decimal | null = null;
    const lines: StatementLine[] = [];
    for (let i = h + 1; i < rows.length; i++) {
      const row = rows[i] ?? [];
      const first = row[col.date];
      const label = ftext(first);
      if (label.startsWith('so du dau ky')) opening = cellAmount(row[col.balance]);
      else if (label.startsWith('so du cuoi ky')) {
        closing = Array.from(row.slice(col.date + 1), (c) => cellAmount(c)).find((v) => v !== null) ?? null;
        break;
      } else if (isDateCell(first) && !/\d:\d/.test(cellText(first))) {
        const debit = cellAmount(row[col.debit]) ?? new Decimal(0);
        const credit = cellAmount(row[col.credit]) ?? new Decimal(0);
        const amount = credit.abs().minus(debit.abs());
        if (amount.isZero()) continue;
        const details = cellText(row[col.details]);
        const party = col.party === undefined ? '' : cellText(row[col.party]);
        const balance = cellAmount(row[col.balance]);
        lines.push({
          occurredOn: cellDate(first),
          amount: amountString(amount),
          description: party && !details.toUpperCase().includes(party.toUpperCase()) ? `${details} · ${party}` : details,
          ref: col.ref === undefined ? null : cellText(row[col.ref]) || null,
          fee: null,
          balanceAfter: balance ? amountString(balance) : null,
          raw: rawOf(header, row),
        });
      }
    }
    if (lines.length === 0 && opening === null) throw new StatementError('không đọc được dòng giao dịch nào');
    checkBalances(opening, lines, closing);
    const from = period[0] ?? lines[0]?.occurredOn ?? null;
    const to = period[1] ?? lines.at(-1)?.occurredOn ?? null;
    const currency = cellText(valueAfter(rows, 'loai tien')).toUpperCase() || null;
    return {
      lines,
      periodFrom: from,
      periodTo: to,
      opening: opening && from ? { onDate: from, amount: amountString(opening) } : null,
      // The export can stop short of its "Đến ngày" (lines of the last day or two are not booked
      // yet and show up, with their own dates, in the next export): the printed ending balance is
      // only certain as of the last line, so the balance assertion goes there.
      closing: closing && to ? { onDate: lines.at(-1)?.occurredOn ?? to, amount: amountString(closing) } : null,
      currency,
    };
  },
};
