'use client';

import { useActionState, useMemo, useState } from 'react';
import type { FormState } from '@/app/(app)/actions';
import { Decimal, parseUserAmount } from '@/src/ledger/money';
import { formatExact } from '@/src/lib/format';

export interface PickAccount {
  id: number;
  bookId: number;
  bookName: string;
  root: string;
  label: string;
  currency: string | null;
}

interface LineState {
  key: number;
  accountId: number | null;
  amount: string;
  commodity: string;
  memo: string;
}

const COMMODITIES = ['VND', 'USD'];
const emptyLine = (key: number): LineState => ({ key, accountId: null, amount: '', commodity: 'VND', memo: '' });

/**
 * Manual multi-line entry. The balance per (book, commodity) is computed as you type; the submit
 * button stays disabled while any group is off. The database checks again at commit.
 */
export function JournalForm({
  accounts,
  today,
  action,
}: {
  accounts: PickAccount[];
  today: string;
  action: (state: FormState, form: FormData) => Promise<FormState>;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [occurredOn, setOccurredOn] = useState(today);
  const [description, setDescription] = useState('');
  const [payee, setPayee] = useState('');
  const [lines, setLines] = useState<LineState[]>([emptyLine(1), emptyLine(2)]);
  const [nextKey, setNextKey] = useState(3);

  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const books = useMemo(() => new Map(accounts.map((a) => [a.bookId, a.bookName])), [accounts]);
  const groups = useMemo(() => {
    const m = new Map<string, { book: string; root: string }>();
    for (const a of accounts) m.set(`${a.bookName} · ${a.root}`, { book: a.bookName, root: a.root });
    return [...m.keys()];
  }, [accounts]);

  const parsed = lines.map((l) => {
    if (!l.amount.trim()) return { line: l, value: null as Decimal | null, error: null as string | null };
    try {
      const value = parseUserAmount(l.amount);
      return { line: l, value, error: value.isZero() ? 'bằng 0' : null };
    } catch {
      return { line: l, value: null, error: 'không đọc được' };
    }
  });

  const commodityOf = (l: LineState) => {
    const a = l.accountId === null ? undefined : byId.get(l.accountId);
    return a?.currency ?? l.commodity;
  };

  const sums = new Map<string, { bookId: number; commodity: string; total: Decimal }>();
  for (const p of parsed) {
    const a = p.line.accountId === null ? undefined : byId.get(p.line.accountId);
    if (!a || !p.value) continue;
    const c = commodityOf(p.line);
    const k = `${a.bookId}|${c}`;
    const s = sums.get(k) ?? { bookId: a.bookId, commodity: c, total: new Decimal(0) };
    s.total = s.total.plus(p.value);
    sums.set(k, s);
  }
  const complete = parsed.filter((p) => p.line.accountId !== null && p.value && !p.error);
  const unbalanced = [...sums.values()].filter((s) => !s.total.isZero());
  const hasErrors = parsed.some((p) => p.error) || parsed.some((p) => p.line.accountId === null && p.line.amount.trim());
  const canSubmit = description.trim() !== '' && complete.length >= 2 && unbalanced.length === 0 && !hasErrors && !pending;

  const update = (key: number, patch: Partial<LineState>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  /** Put the remaining amount of the first unbalanced group into the last line of that group with no amount. */
  const fillRemainder = () => {
    const g = unbalanced[0];
    if (!g) return;
    const target = [...lines]
      .reverse()
      .find((l) => !l.amount.trim() && l.accountId !== null && byId.get(l.accountId)?.bookId === g.bookId && commodityOf(l) === g.commodity);
    if (!target) return;
    const v = g.total.negated();
    update(target.key, { amount: formatExact(v, { decimals: v.decimalPlaces() }) });
  };

  const payload = JSON.stringify({
    occurredOn,
    description,
    payee,
    idempotencyKey,
    lines: lines
      .filter((l) => l.accountId !== null)
      .map((l) => ({ accountId: l.accountId, amount: l.amount, commodity: commodityOf(l), memo: l.memo })),
  });

  return (
    <form action={formAction} className="stack" style={{ gap: 24 }}>
      <input type="hidden" name="payload" value={payload} />
      <div className="inline" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ width: 192 }}>
          <span className="meta">Ngày</span>
          <input type="date" className="input num" value={occurredOn} onChange={(e) => setOccurredOn(e.target.value)} required />
        </label>
        <label className="field" style={{ flex: 2, minWidth: 240 }}>
          <span className="meta">Diễn giải</span>
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} required />
        </label>
        <label className="field" style={{ flex: 1, minWidth: 160 }}>
          <span className="meta">Người nhận hoặc nguồn, không bắt buộc</span>
          <input className="input" value={payee} onChange={(e) => setPayee(e.target.value)} />
        </label>
      </div>

      <div className="scroll-x">
        <table className="tbl">
          <thead>
            <tr>
              <th>Tài khoản</th>
              <th>Số tiền</th>
              <th>Loại tiền</th>
              <th className="left">Ghi chú</th>
              <th>
                <span className="sr-only">Xoá</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {parsed.map(({ line, error }) => {
              const acc = line.accountId === null ? undefined : byId.get(line.accountId);
              return (
                <tr key={line.key}>
                  <td style={{ minWidth: 280 }}>
                    <select
                      className="input"
                      aria-label="Tài khoản"
                      value={line.accountId ?? ''}
                      onChange={(e) => update(line.key, { accountId: e.target.value ? Number(e.target.value) : null })}
                    >
                      <option value="">Chọn tài khoản</option>
                      {groups.map((g) => (
                        <optgroup key={g} label={g}>
                          {accounts
                            .filter((a) => `${a.bookName} · ${a.root}` === g)
                            .map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.label}
                              </option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                  </td>
                  <td style={{ minWidth: 200 }}>
                    <input
                      className="input num"
                      aria-label="Số tiền"
                      inputMode="decimal"
                      placeholder="0"
                      value={line.amount}
                      onChange={(e) => update(line.key, { amount: e.target.value })}
                    />
                    {error ? <div className="error">{error}</div> : null}
                  </td>
                  <td style={{ width: 112 }}>
                    {acc?.currency ? (
                      <span className="num quiet">{acc.currency}</span>
                    ) : (
                      <select
                        className="input num"
                        aria-label="Loại tiền"
                        value={line.commodity}
                        onChange={(e) => update(line.key, { commodity: e.target.value })}
                      >
                        {COMMODITIES.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="left">
                    <input className="input" aria-label="Ghi chú" value={line.memo} onChange={(e) => update(line.key, { memo: e.target.value })} />
                  </td>
                  <td style={{ width: 64 }}>
                    {lines.length > 2 ? (
                      <button
                        type="button"
                        className="btn--quiet btn"
                        onClick={() => setLines((ls) => ls.filter((l) => l.key !== line.key))}
                      >
                        Xoá
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="inline">
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => {
            setLines((ls) => [...ls, emptyLine(nextKey)]);
            setNextKey((k) => k + 1);
          }}
        >
          + Thêm dòng
        </button>
        {unbalanced.length > 0 ? (
          <button type="button" className="btn btn--quiet" onClick={fillRemainder}>
            Điền số còn thiếu vào dòng trống
          </button>
        ) : null}
      </div>

      <div>
        {sums.size === 0 ? (
          <div className="row row--total">
            <span>Cân bằng</span>
            <span className="num quiet">—</span>
          </div>
        ) : (
          [...sums.values()].map((s) => (
            <div key={`${s.bookId}|${s.commodity}`} className="row row--total">
              <span>
                {s.total.isZero() ? 'Cân bằng' : 'Lệch'}
                <span className="meta">
                  {' '}
                  · sổ {books.get(s.bookId)} · {s.commodity}
                </span>
              </span>
              <span className={`num strong${s.total.isZero() ? '' : ' out'}`}>
                {formatExact(s.total, { decimals: s.total.decimalPlaces() })}
              </span>
            </div>
          ))
        )}
      </div>

      <div className="inline">
        <button type="submit" className="btn" disabled={!canSubmit}>
          {pending ? 'Đang ghi…' : 'Ghi bút toán'}
        </button>
        {state.error ? <span className="error">{state.error}</span> : null}
        {!canSubmit && !pending ? (
          <span className="meta">
            {unbalanced.length > 0
              ? 'Mỗi sổ, mỗi loại tiền phải cộng lại bằng 0.'
              : complete.length < 2
                ? 'Cần ít nhất hai dòng có tài khoản và số tiền.'
                : description.trim() === ''
                  ? 'Thiếu diễn giải.'
                  : hasErrors
                    ? 'Có dòng chưa hợp lệ.'
                    : ''}
          </span>
        ) : null}
      </div>
    </form>
  );
}
