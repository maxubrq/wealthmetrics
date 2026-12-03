import { connection } from 'next/server';
import { Suspense } from 'react';
import { createEntryAction } from '../../actions';
import { JournalForm, type PickAccount } from '@/src/components/JournalForm';
import { Frame, FrameSkeleton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import { listAccounts, listBooks } from '@/src/ledger';
import { todayVN, timeVN } from '@/src/lib/dates';
import { formatDate } from '@/src/lib/format';

export default function Page() {
  return (
    <Suspense fallback={<FrameSkeleton active="ledger" title="Bút toán mới" />}>
      <NewEntry />
    </Suspense>
  );
}

async function NewEntry() {
  await connection();
  const sql = getSql();
  const now = new Date();
  const today = todayVN(now);
  const [books, accounts] = await Promise.all([listBooks(sql), listAccounts(sql)]);
  const bookName = new Map(books.map((b) => [b.id, b.name]));
  const pick: PickAccount[] = accounts
    .filter((a) => !a.isPlaceholder && !a.hidden)
    .map((a) => {
      const [root = '', ...rest] = a.path.split(':');
      return {
        id: a.id,
        bookId: a.bookId,
        bookName: bookName.get(a.bookId) ?? '',
        root,
        label: rest.join(' · '),
        currency: a.currency,
      };
    });

  return (
    <>
      <TopBar active="ledger" />
      <Frame
        title="Bút toán mới"
        foot={['03 Sổ cái · Bút toán mới', 'Ghi xong là khoá; sửa sai bằng bút toán đảo', `${timeVN(now)} · ${formatDate(today)}`]}
      >
        <section className="col-1-8 block">
          <div className="head">
            <span className="head__title">Bút toán mới</span>
            <span className="meta num">nhập tay</span>
          </div>
          <JournalForm accounts={pick} today={today} action={createEntryAction} />
        </section>

        <aside className="col-9-12 block block--side" style={{ alignSelf: 'start' }}>
          <div className="head">
            <span className="head__title">Cách ghi</span>
          </div>
          <p style={{ marginTop: 0 }}>
            Tiền vào một tài khoản tài sản hoặc chi phí ghi số dương. Tiền ra khỏi tài sản, khoản nợ tăng, thu nhập ghi số
            âm. Mỗi sổ, mỗi loại tiền phải cộng lại bằng 0.
          </p>
          <div className="meta">Ví dụ: rút 5.000.000 tiền mặt từ Techcombank</div>
          <div className="row">
            <span>Tài sản · Tiền mặt VND</span>
            <span className="num">5.000.000</span>
          </div>
          <div className="row">
            <span>Tài sản · Techcombank</span>
            <span className="num">−5.000.000</span>
          </div>
          <div className="row row--total">
            <span>Cân bằng</span>
            <span className="num">0</span>
          </div>
          <p className="meta" style={{ marginTop: 12 }}>
            Rút tiền Kinh doanh về Cá nhân: ở sổ Kinh doanh ghi Payoneer âm và Vốn chủ · Rút về Cá nhân dương; ở sổ Cá
            nhân ghi tài khoản nhận dương và Thu nhập · Rút từ Kinh doanh âm.
          </p>
        </aside>
      </Frame>
    </>
  );
}
