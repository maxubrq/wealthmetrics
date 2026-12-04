/**
 * MoMo "Lịch sử giao dịch" export (.xlsx, or the CSV of that sheet): one header row
 * STT · Thời gian · Mã giao dịch · Loại giao dịch · Tài khoản chuyển · Tên định danh tài khoản chuyển ·
 * Tài khoản nhận · Tên định danh tài khoản nhận · Số Tiền (signed) · Số Dư Sau giao dịch · Trạng Thái GD,
 * newest first, no header block (no printed opening or closing balance).
 *
 * "Số Dư Sau giao dịch" mixes two balances: the main wallet and Túi Thần Tài (a savings pocket the
 * ledger leaves out, by the owner's choice). Each line is placed by the wallet's running balance:
 * - wallet balance + amount = balance after → a wallet line;
 * - otherwise a line about Túi Thần Tài (daily interest, refunds into it) → skipped;
 * - otherwise the wallet balance did not move → paid from (or received into) a linked bank account:
 *   MoMo only relayed it, the bank's own statement carries the money. It becomes two wallet lines,
 *   a top-up from the linked source and the payment, so the top-up pairs with the bank's line as an
 *   internal transfer and the payment keeps the merchant's name;
 * - anything else is refused, rather than guessed.
 *
 * Transfer pairing (pairWith): a top-up or withdrawal names its bank ("techcom09.bank", "vib22.bank" in
 * the account columns), so it pairs only with an account at that bank; a linked-source relay pairs
 * with any account; everything else (payments, "Nhận từ"/"Chuyển đến" a person, phone top-ups) is with
 * someone else and never pairs.
 */
import { Decimal } from '@/src/ledger/money';
import { fold } from '@/src/ledger/inbox/text';
import { cellAmount, cellDate, checkBalances, column, findRow, rawOf, readGrid, tryGrid } from '../sheet';
import { StatementError, type PairWith, type StatementLine, type StatementParser } from '../types';
import { amountString } from '../values';
import { cellText, type XlsxCell } from '../xlsx';

const POCKET = 'tui than tai';

/** "vib22.bank" → "vib", "techcom09.bank" → "techcom"; null for wallets, phone numbers, merchants. */
function bankCode(account: string): string | null {
  const m = /^([a-z]+)\d*\.bank$/i.exec(account.trim());
  return m?.[1] ?? null;
}

export const momo: StatementParser = {
  id: 'momo',
  label: 'MoMo: lịch sử giao dịch ví (.xlsx hoặc .csv)',
  extensions: ['xlsx', 'csv'],
  detect(bytes) {
    const rows = tryGrid(bytes);
    if (!rows) return false;
    const h = findRow(rows, 'loai giao dich');
    const header = rows[h];
    return !!header && column(header, (t) => t.startsWith('so du sau giao dich')) !== undefined && column(header, (t) => t.startsWith('tai khoan chuyen')) !== undefined;
  },
  parse(bytes) {
    const rows = readGrid(bytes);
    const h = findRow(rows, 'stt');
    const header = rows[h];
    if (h < 0 || !header) throw new StatementError('không thấy bảng lịch sử giao dịch MoMo');
    const col = {
      time: column(header, (t) => t.startsWith('thoi gian')),
      ref: column(header, (t) => t.startsWith('ma giao dich')),
      kind: column(header, (t) => t.startsWith('loai giao dich')),
      from: column(header, (t) => t.startsWith('tai khoan chuyen')),
      to: column(header, (t) => t.startsWith('tai khoan nhan')),
      fromName: column(header, (t) => t.startsWith('ten dinh danh') && t.includes('chuyen')),
      toName: column(header, (t) => t.startsWith('ten dinh danh') && t.includes('nhan')),
      amount: column(header, (t) => t.startsWith('so tien')),
      balance: column(header, (t) => t.startsWith('so du sau')),
      status: column(header, (t) => t.startsWith('trang thai')),
    };
    if (col.time === undefined || col.kind === undefined || col.amount === undefined || col.balance === undefined) {
      throw new StatementError('bảng MoMo thiếu cột Thời gian, Loại giao dịch, Số tiền hoặc Số dư sau giao dịch');
    }
    const timeCol = col.time;
    const at = (row: (XlsxCell | null)[], i: number | undefined) => (i === undefined ? '' : cellText(row[i]));

    // Newest first in the export: walk oldest first.
    const data = rows.slice(h + 1).filter((r) => /^\d{1,2}\/\d{1,2}\/\d{4}/.test(at(r, col.time))).reverse();
    const lines: StatementLine[] = [];
    let wallet: Decimal | null = null;
    let opening: Decimal | null = null;
    for (const row of data) {
      const status = fold(at(row, col.status));
      if (status && !status.startsWith('thanh cong')) continue;
      const amount = cellAmount(row[col.amount]);
      const after = cellAmount(row[col.balance]);
      if (!amount || amount.isZero() || !after) continue;
      const kind = at(row, col.kind);
      const ref = at(row, col.ref) || null;
      const party = amount.isNegative() ? at(row, col.toName) : at(row, col.fromName);
      const description = party && !fold(kind).includes(fold(party)) ? `${kind} · ${party}` : kind;
      const bank = bankCode(at(row, col.from)) ?? bankCode(at(row, col.to));
      const own: PairWith = bank ? { institution: bank } : 'none';
      const line = (amt: Decimal, desc: string, r: string | null, bal: Decimal | null, pairWith: PairWith = own): StatementLine => ({
        occurredOn: cellDate(row[timeCol]),
        amount: amountString(amt),
        description: desc,
        ref: r,
        fee: null,
        balanceAfter: bal ? amountString(bal) : null,
        raw: rawOf(header, row),
        pairWith,
      });
      const pocket = fold(kind).includes(POCKET);

      if (wallet === null) {
        if (pocket) continue;
        opening = after.minus(amount);
        wallet = after;
        lines.push(line(amount, description, ref, after));
      } else if (wallet.plus(amount).eq(after)) {
        wallet = after;
        lines.push(line(amount, description, ref, after));
      } else if (pocket) {
        continue;
      } else if (wallet.eq(after)) {
        const relay = amount.isNegative() ? 'Nạp từ nguồn liên kết để thanh toán' : 'Chuyển về nguồn liên kết';
        const linked = line(amount.neg(), `${relay}: ${description}`, ref ? `${ref}:lienket` : null, null, null);
        const own = line(amount, description, ref, null);
        lines.push(...(amount.isNegative() ? [linked, { ...own, balanceAfter: amountString(after) }] : [own, { ...linked, balanceAfter: amountString(after) }]));
      } else {
        throw new StatementError(
          `dòng ${at(row, column(header, (t) => t === 'stt')) || '?'} (${cellDate(row[timeCol])}): số dư ví ${wallet.toFixed()} cộng ${amount.toFixed()} không ra ${after.toFixed()}`,
        );
      }
    }
    const closing = wallet;
    checkBalances(opening, lines, closing);
    const from = lines[0]?.occurredOn ?? null;
    const to = lines.at(-1)?.occurredOn ?? null;
    return {
      lines,
      periodFrom: from,
      periodTo: to,
      opening: opening && from ? { onDate: from, amount: amountString(opening) } : null,
      closing: closing && to ? { onDate: to, amount: amountString(closing) } : null,
      currency: 'VND',
    };
  },
};
