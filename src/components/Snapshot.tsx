'use client';

import { useEffect } from 'react';
import { SNAPSHOT_CACHE, SNAPSHOT_URL, type Snapshot as SnapshotValue } from '@/src/pwa/snapshot';

/** Renders nothing; saves the formatted figures once on mount so the offline page can show them. */
export function Snapshot({ value }: { value: SnapshotValue }) {
  const json = JSON.stringify(value);
  useEffect(() => {
    if (!('caches' in window)) return;
    void caches
      .open(SNAPSHOT_CACHE)
      .then((c) => c.put(SNAPSHOT_URL, new Response(json, { headers: { 'content-type': 'application/json' } })))
      .catch(() => {});
  }, [json]);
  return null;
}
