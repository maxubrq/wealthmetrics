import Link from 'next/link';
import { approveProposalAction, skipProposalAction, updateProposalAction } from '../actions';
import { ProposalForm, type CounterOption } from '@/src/components/ProposalForm';
import type { Sql } from '@/src/db/client';
import { dec, listMatchRules, listProposals, suggestPattern, type Account, type Book, type Proposal } from '@/src/ledger';
import { formatDate, formatExact, formatShortDate, tableDecimals, unitOf } from '@/src/lib/format';

/** The figure shown for a proposal in the queue: the statement line, or what left the source of a transfer. */
function queueAmount(p: Proposal): { text: string; out: boolean } {
  const ev = p.postings.filter((l) => l.role === 'event');
  const main = p.kind === 'transfer' ? ev.find((l) => dec(l.amount).isNegative()) : ev[0];
  if (!main) return { text: '', out: false };
  const v = dec(main.amount);
  const unit = main.commodity === 'VND' ? '₫' : unitOf(main.commodity);
  if (p.kind === 'transfer') return { text: `${formatExact(v.abs(), { decimals: tableDecimals(main.commodity) })} ${unit}`, out: false };
  return { text: `${formatExact(v, { decimals: tableDecimals(main.commodity), sign: 'always' })} ${unit}`, out: v.isNegative() };
}

function suggestion(p: Proposal, byId: Map<number, Account>): string {
  if (p.hint) return 'Kiểm tra: có thể trùng';
  if (p.kind === 'transfer') return p.postings.some((l) => l.role === 'fee') ? 'Chuyển nội bộ + phí' : 'Chuyển nội bộ';
  const c = p.postings.find((l) => l.role === 'counter');
  const name = c?.accountId ? byId.get(c.accountId)?.name : null;
  if (p.kind === 'recurring') return `Định kỳ${name ? ` · ${name}` : ''}`;
  return name ?? 'Chưa rõ, cần chọn';
}

export async function Inbox({
  sql,
  selectedId,
  accounts,
  books,
}: {
  sql: Sql;
  selectedId: number | null;
  accounts: Account[];
  books: Book[];
}) {
  const [queue, rules] = await Promise.all([listProposals(sql), listMatchRules(sql)]);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const bookName = new Map(books.map((b) => [b.id, b.name]));
  const sel = queue.find((p) => p.id === selectedId) ?? queue[0] ?? null;

  return (
    <>
      <section className="col-1-4 block">
        <div className="head">
          <span className="head__title">Hộp duyệt</span>
          <span className="meta num">{queue.length} chờ</span>
        </div>
        {queue.length === 0 ? (
          <p className="empty">
            Không còn gì chờ duyệt. <Link href="/so-cai/import">Import sao kê</Link> để thêm.
          </p>
        ) : (
          <div style={{ maxHeight: 640, overflowY: 'auto' }}>
            {queue.map((p) => {
              const a = queueAmount(p);
              const ev = p.events[0];
              const src = ev ? byId.get(ev.accountId)?.name : p.kind === 'recurring' ? 'Định kỳ' : '';
              return (
                <Link key={p.id} href={`/so-cai?p=${p.id}`} className="queue__item" aria-current={p.id === sel?.id ? 'true' : undefined} scroll={false}>
                  <span>{p.description}</span>
                  <span className={`num${a.out ? ' out' : ''}`}>{a.text}</span>
                  <span className="meta">
                    {src} · {formatShortDate(p.occurredOn)}
                  </span>
                  <span className="meta">{suggestion(p, byId)}</span>
                </Link>
              );
            })}
          </div>
        )}
      </section>
      <section className="col-5-12 block block--side">
        {sel ? <Detail p={sel} byId={byId} bookName={bookName} accounts={accounts} rulePattern={rules.find((r) => r.id === sel.matchRuleId)?.pattern ?? null} /> : (
          <>
            <div className="head">
              <span className="head__title">Đề xuất</span>
            </div>
            <p className="empty">Chọn một dòng bên trái.</p>
          </>
        )}
      </section>
    </>
  );
}

function why(p: Proposal, rulePattern: string | null): string {
  if (p.kind === 'transfer') {
    return 'Ghép tự động: hai dòng sao kê ở hai tài khoản của bạn, ngược dấu, cùng số tiền (hoặc lệch đúng phí), cách nhau tối đa 3 ngày.';
  }
  if (p.kind === 'recurring') {
    return p.events.length
      ? `Khoản định kỳ hạn ${formatDate(p.dueOn ?? p.occurredOn)}, đã khớp dòng sao kê.`
      : `Khoản định kỳ đến hạn ${formatDate(p.dueOn ?? p.occurredOn)}; chưa thấy trên sao kê. Duyệt nếu đã trả.`;
  }
  if (rulePattern) return `Gợi ý từ quy tắc: mô tả chứa “${rulePattern}”.`;
  return 'Chưa có quy tắc nào khớp: chọn tài khoản đối ứng.';
}

function Detail({
  p,
  byId,
  bookName,
  accounts,
  rulePattern,
}: {
  p: Proposal;
  byId: Map<number, Account>;
  bookName: Map<number, string>;
  accounts: Account[];
  rulePattern: string | null;
}) {
  const crossBook = new Set(p.postings.map((l) => (l.accountId ? byId.get(l.accountId)?.bookId : p.bookId))).size > 1;
  const label = (id: number | null) => {
    if (!id) return '[Chọn tài khoản]';
    const a = byId.get(id);
    if (!a) return `#${id}`;
    return crossBook ? `${bookName.get(a.bookId)}:${a.path}` : a.path;
  };
  const commodities = [...new Set(p.postings.map((l) => l.commodity))];
  const counter = p.postings.find((l) => l.role === 'counter');
  const eventAccounts = new Set(p.postings.filter((l) => l.role === 'event').map((l) => l.accountId));
  const options: CounterOption[] = counter
    ? accounts
        .filter((a) => a.bookId === p.bookId && !a.isPlaceholder && !a.hidden && !eventAccounts.has(a.id))
        .map((a) => ({ id: a.id, label: a.path.split(':').slice(1).join(' · ') || a.path, group: a.path.split(':')[0] ?? '' }))
    : [];
  const ev = p.events[0];
  const src = [...new Set(p.events.map((e) => e.source))].join(', ') || 'định kỳ';

  return (
    <>
      <div className="head" style={{ marginBottom: 4 }}>
        <span className="head__title">{p.description}</span>
        <span className="meta num">
          {formatDate(p.occurredOn)} · nguồn {src}
        </span>
      </div>
      <div className="meta">{why(p, rulePattern)}</div>
      {p.hint ? <p className="hint" style={{ marginTop: 12 }}>{p.hint}</p> : null}
      <div className="scroll-x" style={{ marginTop: 12 }}>
        <table className="tbl">
          <thead>
            <tr>
              <th>Tài khoản</th>
              <th>Số tiền</th>
              <th>Loại tiền</th>
            </tr>
          </thead>
          <tbody>
            {p.postings.map((l, i) => {
              const v = dec(l.amount);
              return (
                <tr key={i}>
                  <td className={l.accountId ? undefined : 'quiet'}>{label(l.accountId)}</td>
                  <td>
                    <span className={`num${v.isNegative() ? ' out' : ''}`}>
                      {formatExact(v, { decimals: tableDecimals(l.commodity), sign: 'always' })}
                    </span>
                  </td>
                  <td className="num quiet">{l.commodity}</td>
                </tr>
              );
            })}
            <tr>
              <td className="strong" style={{ borderTop: '1px solid var(--ink)' }}>Cân bằng</td>
              <td className="num strong" style={{ borderTop: '1px solid var(--ink)' }}>0</td>
              <td className="num quiet" style={{ borderTop: '1px solid var(--ink)' }}>{commodities.join(', ')}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div style={{ marginTop: 24 }}>
        <ProposalForm
          key={p.id}
          id={p.id}
          description={p.description}
          counterId={counter?.accountId ?? null}
          options={options}
          canLearn={p.kind === 'single' && p.events.length === 1}
          suggestedPattern={ev ? suggestPattern(ev.description) : ''}
          approve={approveProposalAction}
          save={updateProposalAction}
          skip={skipProposalAction}
        />
      </div>
      <div className="minor">
        <div className="meta">Dữ liệu gốc trong hộp thư</div>
        {p.events.length === 0 ? <p className="raw">Chưa có dòng sao kê nào khớp.</p> : null}
        {p.events.map((e) => (
          <p key={e.id} className="raw">
            {`${e.source} · ${byId.get(e.accountId)?.name ?? e.accountId} · ${e.externalId}\n`}
            {Object.entries(e.payload)
              .filter(([, v]) => v !== '' && v !== null)
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(' | ')}
          </p>
        ))}
      </div>
    </>
  );
}
