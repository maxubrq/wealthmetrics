import { momo } from './parsers/momo';
import { standardCsv } from './parsers/standard-csv';
import { techcombank } from './parsers/techcombank';
import { vibAccount, vibCard } from './parsers/vib';
import type { StatementParser } from './types';

export * from './types';

/** Every statement format the import screen offers. Bank parsers join as their samples arrive. */
export const PARSERS: StatementParser[] = [techcombank, vibAccount, vibCard, momo, standardCsv];

export function parserById(id: string): StatementParser | undefined {
  return PARSERS.find((p) => p.id === id);
}

/** The parser whose `detect` recognises the file; the standard CSV for .csv files without a match. */
export function detectParser(bytes: Uint8Array, fileName: string): StatementParser | undefined {
  const hit = PARSERS.find((p) => p.detect?.(bytes, fileName));
  if (hit) return hit;
  return /\.(csv|txt)$/i.test(fileName) ? standardCsv : undefined;
}
