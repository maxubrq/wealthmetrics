import { describe, expect, it } from 'vitest';
import { Lockout, authorize, isPublicPath, parseBasic, safeEqual } from './basic-auth';

const env = { AUTH_USERNAME: 'chu', AUTH_PASSWORD: 'mật khẩu dài' };
const header = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`, 'utf8').toString('base64')}`;

describe('parseBasic', () => {
  it('reads user and password, password may contain ":"', () => {
    expect(parseBasic(header('chu', 'a:b'))).toEqual({ user: 'chu', pass: 'a:b' });
  });
  it.each([null, '', 'Bearer x', 'Basic', 'Basic !!!', `Basic ${Buffer.from('nocolon').toString('base64')}`])(
    'rejects %s',
    (h) => expect(parseBasic(h)).toBeNull(),
  );
});

describe('safeEqual', () => {
  it('compares any lengths without throwing', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', 'x')).toBe(false);
  });
});

describe('authorize', () => {
  it('accepts the right credentials', () => {
    expect(authorize({ authorization: header('chu', 'mật khẩu dài'), ip: '1.1.1.1' }, env, new Lockout())).toBe('ok');
  });
  it('rejects a wrong user or password', () => {
    const l = new Lockout();
    expect(authorize({ authorization: header('chu', 'sai'), ip: '1.1.1.1' }, env, l)).toBe('unauthorized');
    expect(authorize({ authorization: header('khac', 'mật khẩu dài'), ip: '1.1.1.1' }, env, l)).toBe('unauthorized');
    expect(authorize({ authorization: null, ip: '1.1.1.1' }, env, l)).toBe('unauthorized');
  });
  it('fails closed when the environment is not configured', () => {
    expect(authorize({ authorization: header('', ''), ip: 'x' }, {}, new Lockout())).toBe('misconfigured');
    expect(authorize({ authorization: header('a', ''), ip: 'x' }, { AUTH_USERNAME: 'a', AUTH_PASSWORD: '' }, new Lockout())).toBe(
      'misconfigured',
    );
  });
  it('locks an IP after repeated failures, even for the right password, then releases it', () => {
    const l = new Lockout({ maxFailures: 3, windowMs: 60_000, lockMs: 60_000 });
    const bad = { authorization: header('chu', 'sai'), ip: '9.9.9.9' };
    const good = { authorization: header('chu', 'mật khẩu dài'), ip: '9.9.9.9' };
    for (let i = 0; i < 3; i++) expect(authorize(bad, env, l, 1000)).toBe('unauthorized');
    expect(authorize(good, env, l, 2000)).toBe('locked');
    expect(authorize({ ...good, ip: '8.8.8.8' }, env, l, 2000)).toBe('ok');
    expect(authorize(good, env, l, 1000 + 60_001)).toBe('ok');
  });
});

describe('isPublicPath', () => {
  it('lets webhooks and cron through (they verify their own secret)', () => {
    expect(isPublicPath('/api/webhooks/paddle')).toBe(true);
    expect(isPublicPath('/api/cron/rates')).toBe(true);
    expect(isPublicPath('/')).toBe(false);
    expect(isPublicPath('/api/webhooksx')).toBe(false);
    expect(isPublicPath('/tai-khoan')).toBe(false);
  });
  it('lets only the exact data-free PWA files through', () => {
    for (const p of ['/manifest.webmanifest', '/sw.js', '/offline.html', '/icon/192', '/icon/512', '/apple-icon']) {
      expect(isPublicPath(p), p).toBe(true);
    }
    for (const p of [
      '/du-bao', '/sw.js.map', '/sw.jsx', '/sw.js/', '/offline.html/../', '/offline.htmlx', '/manifest.webmanifestx',
      '/icon', '/icon/', '/icon/1', '/icon/192x', '/icon/192/x', '/iconx', '/icons-admin', '/apple-icon/x', '/apple-iconx',
      '/x/sw.js', '/manifest.webmanifest/',
    ]) {
      expect(isPublicPath(p), p).toBe(false);
    }
  });
});
