import type { ReactNode } from 'react';
import { BottomNav } from '@/src/components/Shell';

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <BottomNav />
    </>
  );
}
