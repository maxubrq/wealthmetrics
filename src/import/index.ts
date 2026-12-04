import { standardCsv } from './parsers/standard-csv';
import type { StatementParser } from './types';

export * from './types';

/** Every statement format the import screen offers. Bank parsers join as their samples arrive. */
export const PARSERS: StatementParser[] = [standardCsv];

export function parserById(id: string): StatementParser | undefined {
  return PARSERS.find((p) => p.id === id);
}
