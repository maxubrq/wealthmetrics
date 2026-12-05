/**
 * Basic Auth for the whole app (CLAUDE.md rule 6): one user, credentials from AUTH_USERNAME /
 * AUTH_PASSWORD, compared in constant time. Webhooks and cron are outside it and must verify
 * their own signature / CRON_SECRET.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

export function parseBasic(header: string | null | undefined): { user: string; pass: string } | null {
  if (!header) return null;
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(header.trim());
  if (!m?.[1]) return null;
  const decoded = Buffer.from(m[1], 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  if (i < 0) return null;
  return { user: decoded.slice(0, i), pass: decoded.slice(i + 1) };
}

/** Constant-time string equality. Hashing first makes lengths equal, so length does not leak. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Temporary per-IP lock after repeated failures. In-memory, so best effort: each server instance
 * (each Vercel function instance) counts on its own and forgets on restart.
 */
export class Lockout {
  private failures = new Map<string, { count: number; first: number; lockedUntil: number }>();
  constructor(private readonly opts = { maxFailures: 10, windowMs: 15 * 60_000, lockMs: 15 * 60_000 }) {}

  isLocked(ip: string, now: number): boolean {
    const f = this.failures.get(ip);
    return Boolean(f && f.lockedUntil > now);
  }

  fail(ip: string, now: number): void {
    let f = this.failures.get(ip);
    if (!f || now - f.first > this.opts.windowMs) f = { count: 0, first: now, lockedUntil: 0 };
    f.count++;
    if (f.count >= this.opts.maxFailures) f.lockedUntil = now + this.opts.lockMs;
    this.failures.set(ip, f);
    if (this.failures.size > 10_000) this.failures.clear(); // bound memory under a spray
  }

  succeed(ip: string): void {
    this.failures.delete(ip);
  }
}

export type AuthResult = 'ok' | 'unauthorized' | 'locked' | 'misconfigured';

export function authorize(
  req: { authorization: string | null; ip: string },
  env: { AUTH_USERNAME?: string; AUTH_PASSWORD?: string },
  lockout: Lockout,
  now: number = Date.now(),
): AuthResult {
  const user = env.AUTH_USERNAME;
  const pass = env.AUTH_PASSWORD;
  if (!user || !pass) return 'misconfigured';
  if (lockout.isLocked(req.ip, now)) return 'locked';
  const given = parseBasic(req.authorization);
  // Compare both fields every time; no short-circuit on the user name.
  const userOk = safeEqual(given?.user ?? '', user);
  const passOk = safeEqual(given?.pass ?? '', pass);
  if (given && userOk && passOk) {
    lockout.succeed(req.ip);
    return 'ok';
  }
  if (given) lockout.fail(req.ip, now);
  return 'unauthorized';
}

/**
 * Paths outside Basic Auth. Webhooks and cron must authenticate themselves (signature or
 * CRON_SECRET); the PWA files carry no data. All matches are anchored and exact: the icon URLs are
 * the ones Next generates for app/icon.tsx (/icon/192, /icon/512) and app/apple-icon.tsx.
 */
const PUBLIC_PATHS = [
  /^\/api\/(webhooks|cron)(\/|$)/,
  /^\/manifest\.webmanifest$/,
  /^\/sw\.js$/,
  /^\/offline\.html$/,
  /^\/icon\/(192|512)$/,
  /^\/apple-icon$/,
];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((re) => re.test(pathname));
}
