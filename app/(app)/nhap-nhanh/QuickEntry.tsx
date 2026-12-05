'use client';

import Link from 'next/link';
import { useActionState, useEffect, useRef, useState } from 'react';
import { quickExpenseAction } from '../actions';

interface Option {
  id: number;
  name: string;
  path: string;
}

/** Amount, category buttons, pay account and one button: from the Overview "+" it is three taps. */
export function QuickEntry({
  categories,
  payAccounts,
  defaultCategoryId,
  defaultPayAccountId,
}: {
  categories: Option[];
  payAccounts: Option[];
  defaultCategoryId: number | null;
  defaultPayAccountId: number | null;
}) {
  const [state, action, pending] = useActionState(quickExpenseAction, {});
  const [categoryId, setCategoryId] = useState<number | null>(defaultCategoryId ?? categories[0]?.id ?? null);
  const [payId, setPayId] = useState<number | null>(defaultPayAccountId ?? payAccounts[0]?.id ?? null);
  const [amount, setAmount] = useState('');
  // One key per entry: kept through errors and retries, renewed only after a successful save.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [saved, setSaved] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const last = useRef<{ amount: string; category: string }>({ amount: '', category: '' });

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  // React to each new result once: confirm, clear, refocus and renew the key on success.
  const seen = useRef(state);
  useEffect(() => {
    if (seen.current === state) return;
    seen.current = state;
    if (state.ok) {
      setSaved(`Đã ghi ${last.current.amount} · ${last.current.category}`);
      setAmount('');
      setKey(crypto.randomUUID());
      input.current?.focus();
    } else {
      setSaved(null);
    }
  }, [state]);

  const category = categories.find((c) => c.id === categoryId);
  const empty = categories.length === 0 || payAccounts.length === 0;

  return (
    <form
      action={action}
      className="stack quick__form"
      onSubmit={() => {
        last.current = { amount: amount.trim(), category: category?.name ?? '' };
      }}
    >
      <input type="hidden" name="idempotencyKey" value={key} />
      <input type="hidden" name="categoryAccountId" value={categoryId ?? ''} />
      <label className="field">
        <span className="meta">Số tiền</span>
        <input
          ref={input}
          name="amount"
          className="input input--figure num"
          inputMode="decimal"
          autoComplete="off"
          autoFocus
          required
          placeholder="0"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setSaved(null);
          }}
        />
      </label>

      <div className="field">
        <span className="meta" id="quick-cat">
          Hạng mục
        </span>
        <div className="quick__cats" role="group" aria-labelledby="quick-cat">
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className={c.id === categoryId ? 'btn quick__cat' : 'btn btn--ghost quick__cat'}
              aria-pressed={c.id === categoryId}
              onClick={() => setCategoryId(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
        <Link href="/so-cai/moi" className="meta">
          Hạng mục khác…
        </Link>
      </div>

      <label className="field">
        <span className="meta">Trả từ</span>
        <select
          name="payAccountId"
          className="input"
          value={payId ?? ''}
          onChange={(e) => setPayId(Number.parseInt(e.target.value, 10))}
        >
          {payAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.path}
            </option>
          ))}
        </select>
      </label>

      <button type="submit" className="btn quick__submit" disabled={pending || !online || empty || categoryId === null}>
        {pending ? 'Đang ghi…' : 'Ghi'}
      </button>
      <div role="status" className="quick__status">
        {!online ? <span className="error">Đang mất mạng</span> : null}
        {empty ? <span className="meta">Chưa có hạng mục chi hoặc tài khoản trả để chọn.</span> : null}
        {state.error ? <span className="error">{state.error}</span> : null}
        {saved && !state.error ? <span className="num">{saved}</span> : null}
      </div>
    </form>
  );
}
