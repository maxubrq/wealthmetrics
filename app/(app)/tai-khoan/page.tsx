import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { connection } from 'next/server';
import { Fragment, Suspense } from 'react';
import { addAssertionAction, removeAccountAction, setHiddenAction, setOpeningAction, updateAccountAction } from '../actions';
import { AddPanel, isAddKind } from './AddForms';
import { DepositsLoans } from './DepositsLoans';
import { ActionForm } from '@/src/components/ActionForm';
import { Amount } from '@/src/components/Amount';
import { Frame, FrameSkeleton, TopBar } from '@/src/components/Shell';
import { getSql } from '@/src/db/client';
import {
  Decimal,
  assetGain,
  balances,
  isReconcilable,
  listAccounts,
  listBooks,
  livePostingCounts,
  reconcile,
  type Account,
  type Book,
  type ReconcileRow,
} from '@/src/ledger';
import { todayVN, timeVN } from '@/src/lib/dates';
import { formatDate, formatExact, formatShortDate, tableDecimals, unitOf } from '@/src/lib/format';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type View = 'personal' | 'business' | 'all';

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<FrameSkeleton active="accounts" title="Tài khoản" />}>
      <Accounts searchParams={searchParams} />
    </Suspense>
  );
}

function BookSwitch({ view }: { view: View }) {
  const opts: [View, string][] = [
    ['personal', 'Cá nhân'],
    ['business', 'Kinh doanh'],
    ['all', 'Hợp nhất'],
  ];
  return (
    <nav className="seg" aria-label="Sổ">
      {opts.map(([v, label]) => (
        <Link key={v} href={`/tai-khoan?book=${v}`} aria-current={v === view}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

interface Line {
  account: Account;
  label: string;
  commodity: string | null;
  ledger: Decimal;
  rec: ReconcileRow | null;
}

interface Group {
  name: string;
  lines: Line[];
  totals: Map<string, Decimal>;
}

/** Groups as on the approved screen: each child of "Tài sản", then all of "Nợ". */
function buildGroups(
  book: Book,
  accounts: Account[],
  bal: Map<string, Decimal>,
  recs: Map<string, ReconcileRow>,
  showHidden: boolean,
): Group[] {
  const mine = accounts.filter((a) => a.bookId === book.id && (showHidden || !a.hidden));
  const root = (name: string) => mine.find((a) => a.parentId === null && a.name === name);
  const assets = root('Tài sản');
  const debts = root('Nợ');
  const sections: { name: string; prefix: string }[] = [
    ...mine.filter((a) => assets && a.parentId === assets.id).map((a) => ({ name: a.name, prefix: a.path })),
    ...(debts ? [{ name: 'Nợ', prefix: debts.path }] : []),
  ];
  return sections.map(({ name, prefix }) => {
    const leaves = mine.filter((a) => !a.isPlaceholder && (a.path === prefix || a.path.startsWith(`${prefix}:`)));
    const lines: Line[] = [];
    for (const account of leaves) {
      const label = account.path === prefix ? account.name : account.path.slice(prefix.length + 1).replace(/:/g, ' · ');
      const commodities = new Set<string>();
      if (account.currency) commodities.add(account.currency);
      for (const k of [...bal.keys(), ...recs.keys()]) {
        const [id, c] = k.split('|');
        if (id === String(account.id) && c) commodities.add(c);
      }
      if (commodities.size === 0) lines.push({ account, label, commodity: null, ledger: new Decimal(0), rec: null });
      for (const c of commodities) {
        const key = `${account.id}|${c}`;
        lines.push({ account, label, commodity: c, ledger: bal.get(key) ?? new Decimal(0), rec: recs.get(key) ?? null });
      }
    }
    const totals = new Map<string, Decimal>();
    for (const l of lines) {
      if (l.commodity) totals.set(l.commodity, (totals.get(l.commodity) ?? new Decimal(0)).plus(l.ledger));
    }
    return { name, lines, totals };
  });
}

function Totals({ totals }: { totals: Map<string, Decimal> }) {
  const parts = [...totals].filter(([, v]) => !v.isZero());
  if (parts.length === 0) return <span className="num strong">0</span>;
  return (
    <>
      {parts.map(([c, v], i) => (
        <Fragment key={c}>
          {i > 0 ? <span className="quiet"> · </span> : null}
          <Amount value={v} commodity={c} out={v.isNegative()} strong />
          <span className="num unit"> {unitOf(c)}</span>
        </Fragment>
      ))}
    </>
  );
}

async function Accounts({ searchParams }: { searchParams: SearchParams }) {
  await connection(); // request-time data: balances, today's date
  const sp = await searchParams;
  const view: View = sp.book === 'business' || sp.book === 'all' ? sp.book : 'personal';
  const selectedId = typeof sp.acc === 'string' ? Number.parseInt(sp.acc, 10) : NaN;
  const showHidden = sp.an === '1';
  const q = (extra: string) => `/tai-khoan?book=${view}${showHidden ? '&an=1' : ''}${extra}`;
  const them = sp.them === 'chon' ? 'chon' : isAddKind(sp.them) ? sp.them : null;
  const addHref = (kind: string | null) => q(kind ? `&them=${kind}` : '');

  const sql = getSql();
  const now = new Date();
  const asOf = todayVN(now);
  const [books, accounts, balRows, recRows, counts] = await Promise.all([
    listBooks(sql),
    listAccounts(sql),
    balances(sql, { asOf }),
    reconcile(sql, { asOf }),
    livePostingCounts(sql),
  ]);
  const bal = new Map(balRows.map((b) => [`${b.accountId}|${b.commodity}`, b.amount]));
  const recs = new Map(recRows.map((r) => [`${r.account.id}|${r.commodity}`, r]));
  const shown = books.filter((b) => view === 'all' || b.code === view);
  const mismatches = recRows.filter((r) => r.status === 'mismatch' && shown.some((b) => b.id === r.account.bookId));

  const selected = accounts.find((a) => a.id === selectedId && !a.isPlaceholder);
  const selectedRecs = selected ? recRows.filter((r) => r.account.id === selected.id) : [];
  const parents = accounts.filter(
    (a) =>
      a.isPlaceholder &&
      shown.some((b) => b.id === a.bookId) &&
      (a.path.startsWith('Tài sản') || a.path.startsWith('Nợ')),
  );
  const bookName = (id: number) => books.find((b) => b.id === id)?.name ?? '';
  const personalBook = books.find((b) => b.code === 'personal');
  const cashAccounts = accounts.filter(
    (a) => !a.isPlaceholder && !a.hidden && a.type === 'asset' && a.currency !== null && ['bank', 'cash', 'wallet'].includes(a.subtype) && a.bookId === personalBook?.id,
  );

  return (
    <>
      <TopBar active="accounts" right={<BookSwitch view={view} />} />
      <Frame
        title="Tài khoản · Đối soát"
        foot={[
          '04 Tài khoản',
          mismatches.length
            ? `${mismatches.length} tài khoản lệch sao kê · lệch hiện đỏ cho tới khi xử lý`
            : 'Lệch khác 0 hiện đỏ cho tới khi xử lý',
          `Cập nhật ${timeVN(now)} · ${formatDate(asOf)}`,
        ]}
      >
        <div className="col-1-8 stack" style={{ gap: 48 }}>
          <AddPanel
            them={them}
            businessOnly={view === 'business'}
            href={addHref}
            accounts={accounts}
            personalBookId={personalBook?.id}
            parents={parents}
            bookLabel={(a) => (view === 'all' ? `${bookName(a.bookId)} · ` : '')}
            cashAccounts={cashAccounts}
            asOf={asOf}
          />
          {shown.map((book) => (
            <section key={book.id} className="block">
              <div className="head">
                <span className="head__title">Sổ {book.name}</span>
                <span className="meta num">số dư theo đồng của tài khoản · {formatDate(asOf)}</span>
              </div>
              <div className="scroll-x">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>Tài khoản</th>
                      <th>Tiền</th>
                      <th>Số dư sổ</th>
                      <th>Số dư sao kê</th>
                      <th>Lệch</th>
                      <th>Đối soát</th>
                    </tr>
                  </thead>
                  <tbody>
                    {buildGroups(book, accounts, bal, recs, showHidden).map((g) => (
                      <Fragment key={g.name}>
                        <tr className="group">
                          <td colSpan={2}>{g.name}</td>
                          <td colSpan={4}>
                            <Totals totals={g.totals} />
                          </td>
                        </tr>
                        {g.lines.length === 0 ? (
                          <tr>
                            <td className="indent meta" colSpan={6}>
                              chưa có tài khoản
                            </td>
                          </tr>
                        ) : null}
                        {g.lines.map((l) => {
                          const s = l.rec?.statement;
                          const dp = l.commodity ? tableDecimals(l.commodity) : 0;
                          const real = isReconcilable(l.account);
                          return (
                            <tr
                              key={`${l.account.id}|${l.commodity ?? ''}`}
                              className={l.account.id === selected?.id ? 'selected' : undefined}
                            >
                              <td className="indent">
                                <Link href={q(`&acc=${l.account.id}`)}>{l.label}</Link>
                                {l.account.hidden ? <span className="meta"> · đã ẩn</span> : null}
                              </td>
                              <td className="meta num">{l.commodity ?? '—'}</td>
                              <td>
                                {l.commodity ? (
                                  <Amount value={l.ledger} decimals={dp} out={l.ledger.isNegative()} />
                                ) : (
                                  <span className="num quiet">—</span>
                                )}
                              </td>
                              <td>
                                {s ? <Amount value={s.amount} decimals={dp} className="quiet" /> : <span className="num quiet">—</span>}
                              </td>
                              <td>
                                {s ? (
                                  <Amount value={s.diff} decimals={dp} out={!s.diff.isZero()} className={s.diff.isZero() ? 'quiet' : ''} />
                                ) : (
                                  <span className="num quiet">—</span>
                                )}
                              </td>
                              <td className="meta num">
                                {s ? formatShortDate(s.onDate) : real ? 'chưa có' : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              <HiddenToggle
                count={accounts.filter((a) => a.bookId === book.id && a.hidden).length}
                showHidden={showHidden}
                href={`/tai-khoan?book=${view}${showHidden ? '' : '&an=1'}${selected ? `&acc=${selected.id}` : ''}`}
              />
            </section>
          ))}
          {view !== 'business' ? (
            <DepositsLoans
              sql={sql}
              asOf={asOf}
              cashAccounts={cashAccounts}
              addHref={addHref}
            />
          ) : null}
        </div>

        <aside className="col-9-12 block block--side" style={{ alignSelf: 'start' }}>
          {selected ? (
            <AccountPanel
              account={selected}
              bookName={bookName(selected.bookId)}
              recs={selectedRecs}
              hasPostings={(counts.get(selected.id) ?? 0) > 0}
              asOf={asOf}
              balance={selected.currency ? (bal.get(`${selected.id}|${selected.currency}`) ?? new Decimal(0)) : null}
              view={view}
              gain={isHandValued(selected) ? await assetGain(sql, selected.id, asOf) : null}
              key={selected.id}
            />
          ) : (
            <>
              <div className="head">
                <span className="head__title">Đối soát</span>
              </div>
              <p className="empty" style={{ margin: 0 }}>
                Chọn một tài khoản trong bảng để nhập số dư sao kê hoặc số dư đầu kỳ.
              </p>
            </>
          )}

        </aside>
      </Frame>
    </>
  );
}

function HiddenToggle({ count, showHidden, href }: { count: number; showHidden: boolean; href: string }) {
  if (count === 0) return null;
  return (
    <p className="meta" style={{ margin: '12px 0 0' }}>
      <Link href={href}>{showHidden ? `Thôi hiện ${count} tài khoản đã ẩn` : `Hiện ${count} tài khoản đã ẩn`}</Link>
    </p>
  );
}

/** Hand-valued assets: property and other things, in one fixed currency (SPEC "Mất giá ước tính"). */
const isHandValued = (a: Account) => a.type === 'asset' && !a.isPlaceholder && a.currency !== null && (a.subtype === 'property' || a.subtype === 'other');

function AccountPanel({
  account,
  bookName,
  recs,
  hasPostings,
  asOf,
  balance,
  view,
  gain,
}: {
  account: Account;
  bookName: string;
  recs: ReconcileRow[];
  hasPostings: boolean;
  asOf: string;
  /** Ledger balance in the account's own currency today; null for multi-currency accounts. */
  balance: Decimal | null;
  view: View;
  /** Hand-valued assets (SPEC "Mất giá ước tính"): what was put in and the estimated gain or loss. */
  gain: { cost: Decimal; value: Decimal; gain: Decimal } | null;
}) {
  const rate = account.depreciationRate === null ? null : new Decimal(account.depreciationRate).times(100);
  const card = account.subtype === 'card';
  const limit = account.creditLimit === null ? null : new Decimal(account.creditLimit);
  const real = isReconcilable(account);
  const commodityField = account.currency ? null : (
    <label className="field">
      <span className="meta">Loại tiền</span>
      <select name="commodity" className="input num" defaultValue="VND">
        <option value="VND">VND</option>
        <option value="USD">USD</option>
      </select>
    </label>
  );
  return (
    <>
      <div className="head">
        <span className="head__title">
          {real ? 'Đối soát ' : ''}
          {account.name}
        </span>
        <span className="meta num">
          {bookName} · {account.currency ?? 'nhiều loại'}
        </span>
      </div>

      {card && limit && balance && account.currency ? (
        <div className="stack" style={{ gap: 4, marginBottom: 24 }}>
          <div className="row">
            <span>Hạn mức</span>
            <Amount value={limit} commodity={account.currency} />
          </div>
          <div className="row">
            <span>Dư nợ</span>
            <Amount value={balance.negated()} commodity={account.currency} />
          </div>
          <div className="row row--total">
            <span>Còn được chi</span>
            <Amount value={limit.plus(balance)} commodity={account.currency} out={limit.plus(balance).isNegative()} strong />
          </div>
        </div>
      ) : null}

      {gain && account.currency ? (
        <div className="stack" style={{ gap: 4, marginBottom: 24 }}>
          <div className="row">
            <span>Giá gốc</span>
            <Amount value={gain.cost} commodity={account.currency} />
          </div>
          <div className="row">
            <span>Giá trị ước tính</span>
            <Amount value={gain.value} commodity={account.currency} />
          </div>
          <div className="row row--total">
            <span>Lãi/lỗ ước tính</span>
            <Amount value={gain.gain} commodity={account.currency} sign="always" out={gain.gain.isNegative()} strong />
          </div>
          <span className="meta">
            {rate ? `Mất giá ${formatExact(rate, { decimals: rate.decimalPlaces() })}%/năm trên giá trị còn lại, từ ${formatDate(account.depreciationSince ?? asOf)}, ghi mỗi cuối tháng.` : 'Chưa đặt mất giá; đánh giá lại tay ở màn Đầu tư.'}{' '}
            Chưa bán thì chưa chốt: không tính vào thu nhập hay chi phí.
          </span>
        </div>
      ) : null}

      {real ? (
        <div className="stack">
          {recs
            .filter((r) => r.statement)
            .map((r) => {
              const s = r.statement;
              if (!s) return null;
              const dp = tableDecimals(r.commodity);
              return (
                <div key={r.commodity}>
                  <div className="meta">
                    Sao kê ngày {formatDate(s.onDate)} · {r.commodity}
                  </div>
                  <div className="row">
                    <span>Số dư sổ</span>
                    <Amount value={s.ledgerAtDate} decimals={dp} out={s.ledgerAtDate.isNegative()} />
                  </div>
                  <div className="row">
                    <span>Số dư sao kê</span>
                    <Amount value={s.amount} decimals={dp} out={s.amount.isNegative()} />
                  </div>
                  <div className="row row--total">
                    <span>Lệch</span>
                    <Amount value={s.diff} decimals={dp} out={!s.diff.isZero()} strong />
                  </div>
                </div>
              );
            })}
          <ActionForm action={addAssertionAction} submit="Lưu số dư sao kê">
            <input type="hidden" name="accountId" value={account.id} />
            <label className="field">
              <span className="meta">Số dư trên sao kê{account.type === 'liability' ? ', nợ ghi số âm' : ''}</span>
              <input name="amount" className="input num" inputMode="decimal" required />
            </label>
            <label className="field">
              <span className="meta">Tại ngày</span>
              <input name="onDate" type="date" className="input num" defaultValue={asOf} required />
            </label>
            {commodityField}
          </ActionForm>
        </div>
      ) : (
        <p className="meta" style={{ margin: 0 }}>
          Tài khoản này không có sao kê để đối soát.
        </p>
      )}

      {!hasPostings ? (
        <div className="minor">
          <div className="head">
            <span className="head__title">Số dư đầu kỳ</span>
            <span className="meta">đối ứng Vốn chủ · Số dư đầu kỳ</span>
          </div>
          <ActionForm action={setOpeningAction} submit="Ghi số dư đầu kỳ" buttonClass="btn btn--ghost">
            <input type="hidden" name="accountId" value={account.id} />
            <input type="hidden" name="idempotencyKey" value={`opening-form:${randomUUID()}`} />
            <label className="field">
              <span className="meta">Số dư{account.type === 'liability' ? ', nợ ghi số âm, ví dụ −18.500.000' : ''}</span>
              <input name="amount" className="input num" inputMode="decimal" required />
            </label>
            <label className="field">
              <span className="meta">Tại ngày</span>
              <input name="asOf" type="date" className="input num" defaultValue={asOf} required />
            </label>
            {commodityField}
          </ActionForm>
        </div>
      ) : null}

      <div className="minor">
        <div className="head">
          <span className="head__title">Sửa tài khoản</span>
          <span className="meta">lịch sử sửa nằm trong nhật ký</span>
        </div>
        <ActionForm action={updateAccountAction} submit="Lưu" buttonClass="btn btn--ghost">
          <input type="hidden" name="accountId" value={account.id} />
          <label className="field">
            <span className="meta">Tên</span>
            <input name="name" className="input" defaultValue={account.name} required />
          </label>
          <label className="field">
            <span className="meta">Ngân hàng, ví dụ Techcombank (dùng để gán sao kê)</span>
            <input name="institution" className="input" defaultValue={account.institution ?? ''} />
          </label>
          {card ? (
            <label className="field">
              <span className="meta">Hạn mức, để trống nếu không nhập</span>
              <input name="creditLimit" className="input num" inputMode="decimal" defaultValue={limit ? formatExact(limit, { decimals: limit.decimalPlaces() }) : ''} />
            </label>
          ) : null}
          {gain ? (
            <label className="field">
              <span className="meta">Mất giá mỗi năm (%), để trống nếu không tính. Đổi thì tính từ hôm nay.</span>
              <input name="depreciationRate" className="input num" inputMode="decimal" defaultValue={rate ? formatExact(rate, { decimals: rate.decimalPlaces() }) : ''} />
              <input type="hidden" name="depreciationRateWas" value={account.depreciationRate ?? ''} />
            </label>
          ) : null}
          {!hasPostings ? (
            <label className="field">
              <span className="meta">Loại tiền, chỉ đổi được khi chưa có bút toán</span>
              <select name="currency" className="input num" defaultValue={account.currency ?? ''}>
                <option value="VND">VND</option>
                <option value="USD">USD</option>
                <option value="">Nhiều loại</option>
              </select>
            </label>
          ) : null}
        </ActionForm>
      </div>

      <div className="danger">
        <div className="head">
          <span className="head__title">{account.hidden ? 'Hiện lại' : 'Xoá hoặc ẩn'}</span>
        </div>
        <div className="stack">
          <ActionForm
            action={setHiddenAction}
            submit={account.hidden ? `Hiện lại ${account.name}` : `Ẩn ${account.name}`}
            buttonClass="btn btn--ghost"
            {...(account.hidden ? {} : { confirm: { arm: `Bấm lần nữa để ẩn ${account.name}`, note: 'Số dư phải bằng 0; hiện lại được bất cứ lúc nào.' } })}
          >
            <input type="hidden" name="accountId" value={account.id} />
            <input type="hidden" name="hidden" value={account.hidden ? 'false' : 'true'} />
          </ActionForm>
          {!hasPostings && !account.isPlaceholder && (account.type === 'asset' || account.type === 'liability') ? (
            <ActionForm
              action={removeAccountAction}
              submit={`Xoá ${account.name}`}
              buttonClass="btn btn--ghost"
              confirm={{ arm: `Bấm lần nữa để xoá ${account.name}`, note: 'Chỉ tài khoản chưa từng có bút toán. Thêm lại cùng tên thì dùng lại tài khoản này.' }}
            >
              <input type="hidden" name="accountId" value={account.id} />
              <input type="hidden" name="book" value={view} />
            </ActionForm>
          ) : null}
        </div>
      </div>
    </>
  );
}
