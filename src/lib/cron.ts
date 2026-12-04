import { safeEqual } from './basic-auth';

/**
 * Vercel Cron calls /api/cron/* with "Authorization: Bearer $CRON_SECRET" (CLAUDE.md rule 6).
 * Constant-time compare; a missing or short secret never authorises.
 */
export function cronAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 16) return false;
  return safeEqual(header ?? '', `Bearer ${secret}`);
}
