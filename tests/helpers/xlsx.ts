/**
 * Build a synthetic .xlsx in memory (shared strings, numeric cells, optional date-styled cells),
 * so parser tests use made-up statements in the banks' layouts and no real file is ever committed.
 */
import { crc32, deflateRawSync } from 'node:zlib';
import { Decimal } from '@/src/ledger/money';

/** string → shared string; {n} → number literal as Excel stores it; {d} → date-styled serial. */
export type Cell = string | { n: string } | { d: number } | null;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

function zip(files: [string, string][], deflate: boolean): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text, 'utf8');
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    local.push(lh, nameBuf, data);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, cd, end]));
}

export function makeXlsx(rows: Cell[][], opts: { deflate?: boolean } = {}): Uint8Array {
  const strings: string[] = [];
  const sst = (s: string) => {
    let i = strings.indexOf(s);
    if (i < 0) i = strings.push(s) - 1;
    return i;
  };
  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((c, j) => {
          if (c === null || c === '') return '';
          const ref = `${colName(j)}${r + 1}`;
          if (typeof c === 'string') return `<c r="${ref}" t="s"><v>${sst(c)}</v></c>`;
          if ('n' in c) return `<c r="${ref}" s="0"><v>${c.n}</v></c>`;
          return `<c r="${ref}" s="1"><v>${c.d}</v></c>`;
        })
        .join('');
      return cells ? `<row r="${r + 1}">${cells}</row>` : '';
    })
    .join('');
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const rel = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return zip(
    [
      ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
      ['xl/workbook.xml', `<?xml version="1.0"?><workbook ${ns} ${rel}><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="worksheets/data.xml"/></Relationships>'],
      ['xl/styles.xml', `<?xml version="1.0"?><styleSheet ${ns}><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`],
      ['xl/sharedStrings.xml', `<?xml version="1.0"?><sst ${ns}>${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`],
      ['xl/worksheets/data.xml', `<?xml version="1.0"?><worksheet ${ns}><sheetData>${sheetRows}</sheetData></worksheet>`],
    ],
    opts.deflate ?? true,
  );
}

/**
 * The same grid as a CSV export (Google Sheets / Excel "Save as CSV"): every cell is the text the
 * sheet shows, numbers with ',' grouping and `decimals` places.
 */
export function makeCsv(rows: Cell[][], decimals = 0): Uint8Array {
  const show = (c: Cell): string => {
    if (c === null) return '';
    if (typeof c === 'string') return c;
    if ('n' in c) {
      const [int = '', frac] = new Decimal(c.n).toFixed(decimals).split('.');
      return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac ? `.${frac}` : ''}`;
    }
    throw new Error('date cells are not used in CSV fixtures');
  };
  const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return new TextEncoder().encode(rows.map((r) => r.map((c) => q(show(c))).join(',')).join('\r\n') + '\r\n');
}

export type Format = 'xlsx' | 'csv';
const emit = (rows: Cell[][], format: Format, decimals = 0) => (format === 'csv' ? makeCsv(rows, decimals) : makeXlsx(rows));

// ── Synthetic statements in each bank's layout. Names, numbers and references are made up. ──

const pad = (n: number) => Array<Cell>(n).fill(null);

/** Techcombank: header block, bilingual table header, opening row, page break, totals, closing, appendix. */
export function techcombankXlsx(
  lines: { date: string; party?: string; details: string; ref?: string; debit?: string; credit?: string; balance: string }[],
  o: { from: string; to: string; opening: string; closing: string; currency?: string },
  format: Format = 'xlsx',
): Uint8Array {
  // Columns as in the export: B date, H party, Q bank, Y details, AA ref, AN debit, AV credit, BT balance.
  const at = (cells: Record<number, Cell>): Cell[] => {
    const row = pad(72);
    for (const [k, v] of Object.entries(cells)) row[Number(k)] = v;
    return row;
  };
  const B = 1, H = 7, Q = 16, Y = 24, AA = 26, AN = 39, AV = 47, BT = 71;
  return emit([
    [],
    [],
    at({ 3: 'NGÂN HÀNG TMCP KỸ THƯƠNG VIỆT NAM' }),
    at({ 22: 'SỔ PHỤ KIÊM PHIẾU BÁO NỢ/ CÓ' }),
    at({ 25: 'Từ ngày/ From:', 30: o.from, 34: 'Đến ngày/ To:', 38: o.to }),
    at({ 6: 'Loại tiền/ Currency:', 18: o.currency ?? 'VND' }),
    at({ 6: 'Số tài khoản/ Account no.:', 18: '1900000000' }),
    at({ [B]: 'Ngày giao dịch (1)\nTransaction Date', [H]: 'Đối tác\nRemitter', [Q]: 'NH Đối tác\nRemitter Bank', [Y]: 'Diễn giải\nDetails', [AA]: 'Số bút toán\nTransaction No', [AN]: 'Nợ TKTT\nDebit', [AV]: 'Có TKTT\nCredit', [BT]: 'Số dư (2)\nBalance' }),
    at({ [B]: 'Số dư đầu kỳ/ Opening balance', [BT]: o.opening }),
    ...lines.flatMap((l, i) => [
      at({ [B]: l.date, [H]: l.party ?? null, [Q]: 'TECHCOMBANK', [Y]: l.details, [AA]: l.ref ?? null, [AN]: l.debit ?? null, [AV]: l.credit ?? null, [BT]: l.balance }),
      ...(i === 1 ? [at({ 2: `${o.to} 07:33:18`, 15: 'Phiếu này được in từ dịch vụ ngân hàng điện tử', 60: '1', 64: '/2' })] : []),
    ]),
    at({ [B]: 'Cộng doanh số/Total volume', [AN]: '0', [AV]: '0' }),
    at({ [B]: 'Số dư cuối kỳ/ Ending balance', [AN]: o.closing }),
    at({ [B]: 'Diễn giải/ Description:' }),
    at({ 14: 'SỔ PHỤ KIÊM PHIẾU BÁO NỢ/ CÓ GIAO DỊCH SINH LỜI' }),
    at({ [B]: 'Ngày giao dịch (1)\nTransaction Date', 60: 'Biến động TKTT\nAccount Balance Update' }),
    at({ [B]: lines[0]?.date ?? o.from, 60: '(1,000,000)' }),
  ], format);
}

/** VIB account statement: ": value" header block, newest line first, numeric cells. */
export function vibAccountXlsx(
  lines: { date: string; details: string; debit?: string; credit?: string; balance: string }[],
  o: { from: string; to: string; opening: string; closing: string; currency?: string },
  format: Format = 'xlsx',
): Uint8Array {
  const ccy = o.currency ?? 'VND';
  return emit([
    [],
    [null, 'GIAO DỊCH TÀI KHOẢN'],
    [null, 'ACCOUNT STATEMENT'],
    [],
    [null, 'Số tài khoản (Account number)', ': 600000000000000'],
    [null, 'Loại tiền (Currency)', `: ${ccy}`],
    [null, 'Chủ tài khoản (Account holder)', ': NGUYEN VAN A'],
    [null, 'Thời gian sao kê (Period covered)', `: ${o.from} - ${o.to}`],
    [null, 'Phát sinh nợ (Total debit)', `: 0 ${ccy}`, 'Số dư đầu kỳ (Opening balance)', `: ${o.opening} ${ccy}`],
    [null, 'Phát sinh có (Total credit)', `: 0 ${ccy}`, 'Số dư cuối kỳ (Closing balance)', `: ${o.closing} ${ccy}`],
    [],
    [null, 'Ngày giao dịch/Transaction date', 'Nội dung/Description', 'Ghi nợ/Debit', 'Ghi có/Credit', 'Số dư cuối/Running balance'],
    ...[...lines].reverse().map((l): Cell[] => [null, l.date, l.details, l.debit ? { n: l.debit } : null, l.credit ? { n: l.credit } : null, { n: l.balance }]),
  ], format, ccy === 'VND' ? 0 : 2);
}

/** VIB credit card: summary with owed balances, sub-headings per card, credits printed negative, E-notation numbers. */
export function vibCardXlsx(
  lines: { date: string; post?: string; details: string; debit?: string; credit?: string }[],
  o: { statementDate: string; previous: string; end: string },
  format: Format = 'xlsx',
): Uint8Array {
  return emit([
    ['Sao kê giao dịch thẻ tín dụng VIB'],
    ['Credit Card Monthly Statement'],
    ['Số thẻ chính (Primary Card Number)', null, '500000******0000'],
    ['Ngày sao kê (Statement Date)', null, o.statementDate],
    ['Dư nợ kỳ trước (VND) (Previous Balance)', null, { n: o.previous }],
    ['Dư nợ cuối kỳ (VND) (End Balance)', null, { n: o.end }],
    ['Ngày giao dịch\nTransaction date', 'Ngày hạch toán\nPost date', 'Diễn giải\nDetails', 'MCC\nMCC', 'Ghi nợ/Debit\n(VND)', 'Ghi có/Credit\n(VND)'],
    ['Số thẻ/ Số tài khoản\nCard number / Account number', null, 'C000000000000'],
    ...lines.map((l): Cell[] => [l.date, l.post ?? l.date, l.details, null, { n: l.debit ?? '0.0' }, { n: l.credit ? `-${l.credit}` : '0.0' }]),
    ['Phát sinh nợ trong kỳ (VND) (Total Debit Transaction)', null, null, null, { n: '0' }],
    ['Dư nợ cuối kỳ (VND) (End Balance)', null, null, null, { n: o.end }],
  ], format, 2);
}

export interface MomoRow {
  time: string;
  ref: string;
  kind: string;
  amount: string;
  balance: string;
  from?: string;
  fromName?: string;
  to?: string;
  toName?: string;
  status?: string;
}

/** MoMo "Lịch sử giao dịch": one header row, newest first, signed amounts, wallet and pocket balances mixed. */
export function momoXlsx(lines: MomoRow[], format: Format = 'xlsx'): Uint8Array {
  const fmt = (v: string) => {
    const d = new Decimal(v);
    const s = d.abs().toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return d.isNegative() ? `-${s}` : s;
  };
  return emit(
    [
      ['STT', 'Thời gian', 'Mã giao dịch', 'Loại giao dịch', 'Tài khoản chuyển', 'Tên định danh\n Tài khoản chuyển', 'Tài khoản nhận', 'Tên định danh \nTài khoản nhận', 'Số Tiền', 'Số Dư Sau giao dịch', 'Trạng Thái GD'],
      ...[...lines].reverse().map((l, i): Cell[] => [
        String(i + 1), l.time, l.ref, l.kind, l.from ?? '0900000000', l.fromName ?? 'NGUYEN VAN A', l.to ?? '0900000000', l.toName ?? 'NGUYEN VAN A',
        fmt(l.amount), fmt(l.balance), l.status ?? 'Thành công',
      ]),
    ],
    format,
  );
}
