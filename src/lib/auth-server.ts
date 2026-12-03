import { headers } from 'next/headers';
import { Lockout, authorize } from './basic-auth';

const lockout = new Lockout();

/** Re-check Basic Auth inside a Server Action (the browser resends the credentials). */
export async function requireAuth(): Promise<void> {
  const h = await headers();
  const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  if (authorize({ authorization: h.get('authorization'), ip }, { AUTH_USERNAME: process.env.AUTH_USERNAME, AUTH_PASSWORD: process.env.AUTH_PASSWORD }, lockout) !== 'ok') {
    throw new Error('Unauthorized');
  }
}
