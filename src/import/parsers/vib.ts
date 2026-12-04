/**
 * VIB exports (.xlsx, or the CSV export of the same sheet), two layouts:
 * - account statement "GIAO DỊCH TÀI KHOẢN": header block with ": value" cells (currency, period,
 *   opening/closing balance), table Ngày giao dịch · Nội dung · Ghi nợ · Ghi có · Số dư cuối,
 *   newest line first, numeric cells;
 * - credit card statement "Sao kê giao dịch thẻ tín dụng": summary (statement date, previous and
 *   end balance owed), table Ngày giao dịch · Ngày hạch toán · Diễn giải · MCC · Ghi nợ · Ghi có,
 *   with "Số thẻ / Số tài khoản" sub-headings; credits are printed negative.
 * The card is a debt: a purchase makes the ledger balance more negative, a payment less.
 */
import { Decimal } from '@/src/ledger/money';
import { cellAmount, cellDate, checkBalances, column, findRow, ftext, isDateCell, rawOf, readGrid, tryGrid, valueAfter } from '../sheet';
import { StatementError, type StatementLine, type StatementParser } from '../types';
import { amountString } from '../values';
import { cellText } from '../xlsx';


export const vibAccount: StatementParser = {
  id: 'vib',
  label: 'VIB: giao dịch tài khoản (.xlsx hoặc .csv)',
  extensions: ['xlsx', 'csv'],
  detect(bytes) {
    const rows = tryGrid(bytes);
    return !!rows && findRow(rows, 'giao dich tai khoan') >= 0 && findRow(rows, 'ngay giao dich/transaction date') >= 0;
  },
  parse(bytes) {
    const rows = readGrid(bytes);
    const h = findRow(rows, 'ngay giao dich');
    const header = rows[h];
    if (h < 0 || !header) throw new StatementError('không thấy bảng giao dịch VIB (cột "Ngày giao dịch")');
    const col = {
      date: column(header, (t) => t.startsWith('ngay giao dich')),
      details: column(header, (t) => t.startsWith('noi dung')),
      debit: column(header, (t) => t.startsWith('ghi no')),
      credit: column(header, (t) => t.startsWith('ghi co')),
      balance: column(header, (t) => t.startsWith('so du')),
    };
    if (col.date === undefined || col.details === undefined || col.debit === undefined || col.credit === undefined) {
      throw new StatementError('bảng VIB thiếu cột Nội dung, Ghi nợ hoặc Ghi có');
    }
    const fileOrder: StatementLine[] = [];
    for (let i = h + 1; i < rows.length; i++) {
      const row = rows[i] ?? [];
      if (!isDateCell(row[col.date])) continue;
      const debit = cellAmount(row[col.debit]) ?? new Decimal(0);
      const credit = cellAmount(row[col.credit]) ?? new Decimal(0);
      const amount = credit.abs().minus(debit.abs());
      if (amount.isZero()) continue;
      const balance = col.balance === undefined ? null : cellAmount(row[col.balance]);
      fileOrder.push({
        occurredOn: cellDate(row[col.date]),
        amount: amountString(amount),
        description: cellText(row[col.details]),
        ref: null,
        fee: null,
        balanceAfter: balance ? amountString(balance) : null,
        raw: rawOf(header, row),
      });
    }
    // Newest first on the statement; the ledger wants oldest first.
    const newestFirst = fileOrder.length > 1 && (fileOrder[0]?.occurredOn ?? '') > (fileOrder.at(-1)?.occurredOn ?? '');
    const lines = newestFirst ? [...fileOrder].reverse() : fileOrder;

    const periodText = cellText(valueAfter(rows, 'thoi gian sao ke'));
    const period = [...periodText.matchAll(/\d{1,2}\/\d{1,2}\/\d{4}/g)].map((m) => cellDate({ value: m[0], numeric: false, date: false }));
    const opening = cellAmount(valueAfter(rows, 'so du dau ky'));
    const closing = cellAmount(valueAfter(rows, 'so du cuoi ky'));
    checkBalances(opening, lines, closing);
    const from = period[0] ?? lines[0]?.occurredOn ?? null;
    const to = period[1] ?? lines.at(-1)?.occurredOn ?? null;
    const currency = cellText(valueAfter(rows, 'loai tien')).replace(/^:\s*/, '').toUpperCase() || null;
    return {
      lines,
      periodFrom: from,
      periodTo: to,
      opening: opening && from ? { onDate: from, amount: amountString(opening) } : null,
      closing: closing && to ? { onDate: to, amount: amountString(closing) } : null,
      currency,
    };
  },
};

export const vibCard: StatementParser = {
  id: 'vib-card',
  label: 'VIB: sao kê thẻ tín dụng (.xlsx hoặc .csv)',
  extensions: ['xlsx', 'csv'],
  detect(bytes) {
    const rows = tryGrid(bytes);
    return !!rows && findRow(rows, 'sao ke giao dich the tin dung') >= 0;
  },
  parse(bytes) {
    const rows = readGrid(bytes);
    const h = findRow(rows, 'ngay giao dich');
    const header = rows[h];
    if (h < 0 || !header) throw new StatementError('không thấy bảng giao dịch thẻ VIB');
    const col = {
      date: column(header, (t) => t.startsWith('ngay giao dich')),
      post: column(header, (t) => t.startsWith('ngay hach toan')),
      details: column(header, (t) => t.startsWith('dien giai')),
      mcc: column(header, (t) => t.startsWith('mcc')),
      debit: column(header, (t) => t.startsWith('ghi no')),
      credit: column(header, (t) => t.startsWith('ghi co')),
    };
    if (col.date === undefined || col.details === undefined || col.debit === undefined || col.credit === undefined) {
      throw new StatementError('bảng thẻ VIB thiếu cột Diễn giải, Ghi nợ hoặc Ghi có');
    }
    const lines: StatementLine[] = [];
    for (let i = h + 1; i < rows.length; i++) {
      const row = rows[i] ?? [];
      if (ftext(row[col.date]).startsWith('phat sinh no')) break;
      if (!isDateCell(row[col.date])) continue;
      const debit = cellAmount(row[col.debit]) ?? new Decimal(0);
      const credit = cellAmount(row[col.credit]) ?? new Decimal(0);
      const amount = credit.abs().minus(debit.abs());
      if (amount.isZero()) continue;
      const posted = col.post !== undefined && isDateCell(row[col.post]) ? row[col.post] : row[col.date];
      lines.push({
        occurredOn: cellDate(posted),
        amount: amountString(amount),
        description: cellText(row[col.details]),
        ref: null,
        fee: null,
        balanceAfter: null,
        raw: rawOf(header, row),
      });
    }
    lines.sort((a, b) => a.occurredOn.localeCompare(b.occurredOn));
    const statementDate = cellDate(valueAfter(rows, 'ngay sao ke'));
    const previous = cellAmount(valueAfter(rows, 'du no ky truoc'));
    const end = cellAmount(valueAfter(rows, 'du no cuoi ky'));
    // Owed amounts are printed positive; in the ledger a debt is negative.
    const opening = previous ? previous.neg() : null;
    const closing = end ? end.neg() : null;
    checkBalances(opening, lines, closing);
    return {
      lines,
      periodFrom: lines[0]?.occurredOn ?? null,
      periodTo: statementDate,
      opening: opening ? { onDate: lines[0]?.occurredOn ?? statementDate, amount: amountString(opening) } : null,
      closing: closing ? { onDate: statementDate, amount: amountString(closing) } : null,
      currency: findRow(rows, 'du no cuoi ky (vnd)') >= 0 ? 'VND' : null,
    };
  },
};
