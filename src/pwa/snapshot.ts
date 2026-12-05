import type { IsoDate } from '@/src/ledger/types';

export const SNAPSHOT_CACHE = 'wm-snapshot-v1';
export const SNAPSHOT_URL = '/__snapshot';

interface Figure {
  text: string;
  unit: string;
}

/** Only three formatted figures and the load time; no account names, no detail. */
export interface Snapshot {
  at: string; // ISO timestamp
  netWorth: Figure | null;
  takeHome: Figure | null;
  forecast: (Figure & { to: IsoDate }) | null;
}
