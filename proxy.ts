/**
 * Basic Auth in front of every route (CLAUDE.md rule 6). Webhooks and cron are let through here
 * and must authenticate themselves (signature / CRON_SECRET). Server actions re-check the same
 * credentials in src/lib/auth-server.ts, because a matcher change could silently drop coverage.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { Lockout, authorize, isPublicPath } from '@/src/lib/basic-auth';

const lockout = new Lockout();

const UNAUTHORIZED_HTML =
  '<!doctype html><html lang="vi"><meta charset="utf-8"><title>Cần đăng nhập</title><p>Cần đăng nhập.</p>' +
  "<script>if('caches' in self)caches.delete('wm-snapshot-v1')</script></html>";

function clientIp(req: Request): string {
  // On Vercel x-forwarded-for is set by the platform; elsewhere it can be spoofed, which only
  // weakens the best-effort lockout, not the password check.
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

export function proxy(req: NextRequest) {
  if (isPublicPath(req.nextUrl.pathname)) return NextResponse.next();

  const result = authorize({ authorization: req.headers.get('authorization'), ip: clientIp(req) }, { AUTH_USERNAME: process.env.AUTH_USERNAME, AUTH_PASSWORD: process.env.AUTH_PASSWORD }, lockout);
  switch (result) {
    case 'ok':
      return NextResponse.next();
    case 'misconfigured':
      return new NextResponse('AUTH_USERNAME / AUTH_PASSWORD chưa được đặt.', { status: 500 });
    case 'locked':
      return new NextResponse('Sai quá nhiều lần. Thử lại sau 15 phút.', {
        status: 429,
        headers: { 'Retry-After': '900' },
      });
    case 'unauthorized':
      // The script drops the saved offline figures when sign-in fails (fallback for a browser that
      // does not go through the service worker).
      return new NextResponse(UNAUTHORIZED_HTML, {
        status: 401,
        headers: {
          'WWW-Authenticate': 'Basic realm="WealthMetrics", charset="UTF-8"',
          'content-type': 'text/html; charset=utf-8',
        },
      });
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
