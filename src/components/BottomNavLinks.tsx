'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS = [
  { href: '/', label: 'Tổng quan' },
  { href: '/so-cai', label: 'Sổ cái' },
  { href: '/tai-khoan', label: 'Tài khoản' },
  { href: '/muc-tieu', label: 'Mục tiêu' },
];

/** Four destinations plus the "+" to the quick expense screen; the current one is marked. */
export function BottomNavLinks() {
  const path = usePathname();
  const current = (href: string) => (href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`));
  return (
    <>
      {LINKS.map((l) => (
        <Link key={l.href} href={l.href} className="bottomnav__link" aria-current={current(l.href) ? 'page' : undefined}>
          {l.label}
        </Link>
      ))}
      <Link href="/nhap-nhanh" className="bottomnav__add" aria-label="Thêm khoản chi">
        +
      </Link>
    </>
  );
}
