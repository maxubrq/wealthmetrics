import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { RegisterSw } from '@/src/components/RegisterSw';

// CDA Independence (words) and NW Mono = Cascadia Mono renamed under the OFL (numbers).
// Subsets with wght 400–700 built by fonts/subset-fonts.py; licences in app/fonts/*-OFL.txt.
const text = localFont({
  src: './fonts/cda-independence.woff2',
  variable: '--font-text',
  weight: '400 700',
  display: 'swap',
  preload: true,
  fallback: ['Inter', 'system-ui', 'sans-serif'],
});

const mono = localFont({
  src: './fonts/nw-mono.woff2',
  variable: '--font-mono',
  weight: '400 700',
  display: 'swap',
  preload: true,
  fallback: ['ui-monospace', 'SF Mono', 'Menlo', 'monospace'],
});

export const metadata: Metadata = {
  title: 'WealthMetrics',
  description: 'Sổ cái tài chính cá nhân',
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: 'WealthMetrics', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = { themeColor: '#0B0B0B' };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="vi" className={`${text.variable} ${mono.variable}`}>
      <body>
        {children}
        <RegisterSw />
      </body>
    </html>
  );
}
