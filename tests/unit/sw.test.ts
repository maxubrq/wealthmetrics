import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type Listener = (e: unknown) => void;

function load(fetchImpl: (req: unknown) => Promise<unknown>) {
  const listeners: Record<string, Listener> = {};
  const calls = { put: 0, add: [] as string[], deleted: [] as string[], opened: [] as string[] };
  const caches = {
    async open(name: string) {
      calls.opened.push(name);
      return {
        async put() { calls.put++; },
        async addAll(urls: string[]) { calls.add.push(...urls); },
        async add(url: string) { calls.add.push(url); },
      };
    },
    async match(url: string) { return { matched: url }; },
    async delete(name: string) { calls.deleted.push(name); return true; },
    async keys() { return ['wm-offline-v1', 'wm-snapshot-v1', 'old-cache']; },
  };
  const self = { addEventListener: (t: string, fn: Listener) => { listeners[t] = fn; }, skipWaiting: () => {}, clients: { claim: async () => {} } };
  const ctx = vm.createContext({ self, caches, fetch: fetchImpl, Response, URL });
  vm.runInContext(readFileSync(path.resolve(import.meta.dirname, '../../public/sw.js'), 'utf8'), ctx);
  return { listeners, calls };
}

function fetchEvent(request: unknown) {
  const out: { responded?: Promise<unknown> } = {};
  return { event: { request, respondWith: (p: Promise<unknown>) => { out.responded = p; }, waitUntil: () => {} }, out };
}

describe('service worker', () => {
  it('passes a navigation response through without caching it', async () => {
    const net = new Response('ok', { status: 200 });
    const { listeners, calls } = load(async () => net);
    const { event, out } = fetchEvent({ mode: 'navigate', url: 'https://x/' });
    listeners.fetch!(event);
    expect(await out.responded).toBe(net);
    expect(calls.put).toBe(0);
  });
  it('serves /offline.html when the network fails', async () => {
    const { listeners } = load(async () => { throw new TypeError('offline'); });
    const { event, out } = fetchEvent({ mode: 'navigate', url: 'https://x/' });
    listeners.fetch!(event);
    expect(await out.responded).toEqual({ matched: '/offline.html' });
  });
  it('clears the snapshot on a 401 and returns the response intact', async () => {
    const net = new Response('no', { status: 401 });
    const { listeners, calls } = load(async () => net);
    const { event, out } = fetchEvent({ mode: 'navigate', url: 'https://x/' });
    listeners.fetch!(event);
    expect(await out.responded).toBe(net);
    expect(calls.deleted).toContain('wm-snapshot-v1');
  });
  it('ignores non-navigation requests', () => {
    const { listeners } = load(async () => new Response('x'));
    for (const url of ['https://x/api/foo', 'https://x/icon/192']) {
      const { event, out } = fetchEvent({ mode: 'cors', url, method: 'GET' });
      listeners.fetch!(event);
      expect(out.responded).toBeUndefined();
    }
  });
  it('precaches only /offline.html on install', async () => {
    const { listeners, calls } = load(async () => new Response('x'));
    let p: Promise<unknown> | undefined;
    listeners.install!({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
    expect(calls.add).toEqual(['/offline.html']);
    expect(calls.put).toBe(0);
  });
  it('on activate deletes old caches except offline and snapshot', async () => {
    const { listeners, calls } = load(async () => new Response('x'));
    let p: Promise<unknown> | undefined;
    listeners.activate!({ waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
    expect(calls.deleted).toEqual(['old-cache']);
  });
});
