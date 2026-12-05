import { connection } from 'next/server';
import { Suspense } from 'react';
import { QuickEntry } from './QuickEntry';
import { Frame, FrameSkeleton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { quickOptions } from '@/src/ledger';
import { formatDate } from '@/src/lib/format';
import { todayVN } from '@/src/lib/dates';

export default function Page() {
  return (
    <Suspense fallback={<FrameSkeleton active="ledger" title="Thêm khoản chi" />}>
      <Quick />
    </Suspense>
  );
}

async function Quick() {
  await connection(); // request-time data: today's date and recent usage
  const today = todayVN();
  const o = await quickOptions(getSql(), { today });
  // The default must be among the buttons shown: it replaces the sixth button when it falls outside the first six.
  const def = o.categories.find((c) => c.id === o.defaultCategoryId);
  const shown = o.categories.slice(0, 6);
  if (def && !shown.some((c) => c.id === def.id)) shown[5] = def;
  const slim = (a: { id: number; name: string; path: string }) => ({ id: a.id, name: a.name, path: a.path });
  return (
    <>
      <TopBar active="ledger" />
      <Frame title="Thêm khoản chi" foot={['Thêm khoản chi', '', formatDate(today)]}>
        <section className="col-1-8 block quick" aria-labelledby="quick-title">
          <div className="head">
            <span id="quick-title" className="head__title">
              Thêm khoản chi
            </span>
            <span className="meta num">{formatDate(today)}</span>
          </div>
          <QuickEntry
            categories={shown.map(slim)}
            payAccounts={o.payAccounts.map(slim)}
            defaultCategoryId={o.defaultCategoryId}
            defaultPayAccountId={o.defaultPayAccountId}
          />
        </section>
      </Frame>
    </>
  );
}
