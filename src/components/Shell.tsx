import Link from 'next/link';
import type { ReactNode } from 'react';
import { BottomNavLinks } from './BottomNavLinks';

export type Tab = 'overview' | 'ledger' | 'accounts' | 'investments' | 'budget' | 'goals';

const TABS: { key: Tab; href: string; label: string }[] = [
  { key: 'overview', href: '/', label: 'Tổng quan' },
  { key: 'ledger', href: '/so-cai', label: 'Sổ cái' },
  { key: 'accounts', href: '/tai-khoan', label: 'Tài khoản' },
  { key: 'investments', href: '/dau-tu', label: 'Đầu tư' },
  { key: 'budget', href: '/ngan-sach', label: 'Ngân sách' },
  { key: 'goals', href: '/muc-tieu', label: 'Mục tiêu' },
];

/** Top bar (§4.3): brand cols 1–2, tabs cols 3–9, page controls cols 10–12. */
export function TopBar({ active, right }: { active: Tab; right?: ReactNode }) {
  return (
    <header className="grid topbar">
      <Link href="/" className="topbar__brand">
        WealthMetrics
      </Link>
      <nav className="topbar__nav" aria-label="Màn hình">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            className="tab"
            data-label={t.label}
            aria-current={t.key === active ? 'page' : undefined}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <div className="topbar__right">{right}</div>
    </header>
  );
}

/** A frame: one screen tall, 12-column body, metadata line at the foot (§4.1, §4.4). */
export function Frame({
  title,
  children,
  foot,
}: {
  title: string;
  children: ReactNode;
  foot: [left: ReactNode, middle: ReactNode, right: ReactNode];
}) {
  return (
    <main className="frame">
      <h1 className="sr-only">{title}</h1>
      <div className="grid frame__body">{children}</div>
      <footer className="frame__foot">
        <span>{foot[0]}</span>
        <span>{foot[1]}</span>
        <span>{foot[2]}</span>
      </footer>
    </main>
  );
}

export function NewEntryButton() {
  return (
    <Link href="/so-cai/moi" className="btn">
      + Bút toán
    </Link>
  );
}

/** Right side of the ledger bar (Ledger.dc.html): import link, then the new-entry button. */
export function LedgerActions() {
  return (
    <>
      <Link href="/so-cai/import" className="topbar__link">
        Import sao kê
      </Link>
      <NewEntryButton />
    </>
  );
}

/** Placeholder with the frame's shape while the request-time part streams in. */
export function FrameSkeleton({ active, title }: { active: Tab; title: string }) {
  return (
    <>
      <TopBar active={active} />
      <Frame title={title} foot={['', '', 'Đang tải…']}>
        <div className="col-1-8 block">
          <div className="skeleton" style={{ height: 24, width: 160 }} />
          <div className="skeleton" style={{ height: 112, marginTop: 48 }} />
        </div>
      </Frame>
    </>
  );
}

/** Phone bottom bar (visible at 640 px and below): four screens and the quick expense button. */
export function BottomNav() {
  return (
    <nav className="bottomnav" aria-label="Điều hướng nhanh">
      <BottomNavLinks />
    </nav>
  );
}
