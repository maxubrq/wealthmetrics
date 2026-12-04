/**
 * Minimal .xlsx reader for bank statements: unzip (stored / deflate, node:zlib), shared strings,
 * first worksheet → rows of cells. No formulas, no styles beyond telling date cells apart.
 * Numbers stay as the strings Excel wrote (never JS numbers), parsers turn them into Decimal.
 */
import { inflateRawSync } from 'node:zlib';
import { StatementError } from './types';

export interface XlsxCell {
  /** Text as stored: shared/inline string, or the number literal ("1500000", "12.5"). */
  value: string;
  /** True for numeric cells (t="n" or no type). */
  numeric: boolean;
  /** True when the cell's number format is a date or time format. */
  date: boolean;
}

/** Rows of the first sheet; `null` for empty cells, rows indexed from 0 (row 1 → index 0). */
export type XlsxRows = (XlsxCell | null)[][];

function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new StatementError('file không phải Excel .xlsx (không đọc được zip)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Uint8Array>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new StatementError('xlsx hỏng: mục lục zip sai');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(dataStart, dataStart + size);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, inflateRawSync(data));
    else throw new StatementError(`xlsx dùng kiểu nén ${method} chưa hỗ trợ`);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const decode = (s: string) =>
  s.replace(/&(lt|gt|amp|quot|apos|#x[0-9a-f]+|#\d+);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'amp') return '&';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    return String.fromCodePoint(k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
  });

/** All <t> texts inside a fragment, joined (rich text runs), without phonetic runs. */
const texts = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1] ?? '')).join('');

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function dateStyles(styles: string | undefined): Set<number> {
  if (!styles) return new Set();
  const custom = new Map<number, string>();
  for (const m of styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
    custom.set(parseInt(m[1] ?? '0', 10), decode(m[2] ?? ''));
  }
  const isDate = (id: number) => {
    if (BUILTIN_DATE_FORMATS.has(id)) return true;
    const code = custom.get(id);
    return code !== undefined && /[dmyhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, ''));
  };
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '';
  const out = new Set<number>();
  [...xfs.matchAll(/<xf\b([^>]*)\/?>/g)].forEach((m, i) => {
    const id = /numFmtId="(\d+)"/.exec(m[1] ?? '')?.[1];
    if (id && isDate(parseInt(id, 10))) out.add(i);
  });
  return out;
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function firstSheetPath(files: Map<string, Uint8Array>): string {
  const text = (name: string) => {
    const f = files.get(name);
    return f ? Buffer.from(f).toString('utf8') : '';
  };
  const rid = /<sheet\b[^>]*r:id="([^"]+)"/.exec(text('xl/workbook.xml'))?.[1];
  const rels = text('xl/_rels/workbook.xml.rels');
  if (rid) {
    for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const attrs = m[1] ?? '';
      if (attrs.includes(`Id="${rid}"`)) {
        const target = /Target="([^"]+)"/.exec(attrs)?.[1] ?? '';
        return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      }
    }
  }
  return 'xl/worksheets/sheet1.xml';
}

export function readXlsx(bytes: Uint8Array): XlsxRows {
  const files = unzip(bytes);
  const str = (name: string) => {
    const f = files.get(name);
    return f ? Buffer.from(f).toString('utf8') : undefined;
  };
  const shared = [...(str('xl/sharedStrings.xml') ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1] ?? ''));
  const dates = dateStyles(str('xl/styles.xml'));
  const sheet = str(firstSheetPath(files));
  if (!sheet) throw new StatementError('xlsx không có trang tính');

  const rows: XlsxRows = [];
  for (const rm of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = parseInt(/\br="(\d+)"/.exec(rm[1] ?? '')?.[1] ?? String(rows.length + 1), 10) - 1;
    const cells: (XlsxCell | null)[] = [];
    let next = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] ?? '';
      const body = cm[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const c = ref ? colIndex(ref) : next;
      next = c + 1;
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? 'n';
      const s = parseInt(/\bs="(\d+)"/.exec(attrs)?.[1] ?? '0', 10);
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: string | undefined;
      if (t === 's') value = v === undefined ? undefined : shared[parseInt(v, 10)];
      else if (t === 'inlineStr') value = texts(body);
      else value = v === undefined ? undefined : decode(v);
      if (value === undefined || value === '') continue;
      const numeric = t === 'n';
      cells[c] = { value, numeric, date: numeric && dates.has(s) };
    }
    rows[r] = cells;
  }
  return Array.from({ length: rows.length }, (_, i) => rows[i] ?? []);
}

/** Excel serial day (1900 system) → 'YYYY-MM-DD'. Integer part only; times are dropped. */
export function excelSerialToIso(serial: string): string {
  const days = parseInt(serial, 10);
  return new Date(Date.UTC(1899, 11, 30 + days)).toISOString().slice(0, 10);
}

/** A cell as plain text (dates as ISO). */
export function cellText(c: XlsxCell | null | undefined): string {
  if (!c) return '';
  return c.date ? excelSerialToIso(c.value) : c.value.trim();
}
