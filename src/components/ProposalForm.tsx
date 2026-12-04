'use client';

import { useActionState, useState } from 'react';
import type { FormState } from '@/app/(app)/actions';

export interface CounterOption {
  id: number;
  label: string;
  group: string;
}

/**
 * Decision on one proposal (Ledger.dc.html): Duyệt posts it, Sửa keeps it pending with the new
 * counter account / description, "Lần sau tự duyệt" also saves a match rule from this line.
 */
export function ProposalForm({
  id,
  description,
  counterId,
  options,
  canLearn,
  suggestedPattern,
  approve,
  save,
  skip,
}: {
  id: number;
  description: string;
  counterId: number | null;
  /** Empty when the proposal has no counter line to choose (a transfer). */
  options: CounterOption[];
  canLearn: boolean;
  suggestedPattern: string;
  approve: (s: FormState, f: FormData) => Promise<FormState>;
  save: (s: FormState, f: FormData) => Promise<FormState>;
  skip: (s: FormState, f: FormData) => Promise<FormState>;
}) {
  const [approved, approveAction, approving] = useActionState(approve, {});
  const [saved, saveAction, saving] = useActionState(save, {});
  const [skipped, skipAction, skipping] = useActionState(skip, {});
  const busy = approving || saving || skipping;
  const [learn, setLearn] = useState(false);
  const groups = [...new Set(options.map((o) => o.group))];
  const state = busy ? {} : [approved, saved, skipped].find((x) => x.error || x.ok) ?? {};

  return (
    <form className="stack">
      <input type="hidden" name="id" value={id} />
      <div className="grid-2">
        <label className="field">
          <span className="meta">Diễn giải</span>
          <input className="input" name="description" defaultValue={description} />
        </label>
        {options.length > 0 ? (
          <label className="field">
            <span className="meta">Tài khoản đối ứng</span>
            <select className="input" name="counterAccountId" defaultValue={counterId ?? ''}>
              <option value="">Chọn tài khoản</option>
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {options
                    .filter((o) => o.group === g)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {canLearn ? (
        <div className="inline">
          <label className="inline" style={{ gap: 8 }}>
            <input type="checkbox" name="learn" checked={learn} onChange={(e) => setLearn(e.target.checked)} style={{ accentColor: 'var(--ink)', width: 16, height: 16 }} />
            <span>Lần sau tự duyệt khi giống thế này</span>
          </label>
          {learn ? (
            <label className="field" style={{ flex: 1, minWidth: 200 }}>
              <span className="meta">Nhận diện khi mô tả chứa (không dấu, không phân biệt hoa thường)</span>
              <input className="input" name="pattern" defaultValue={suggestedPattern} />
            </label>
          ) : null}
        </div>
      ) : null}
      <div className="inline">
        <button type="submit" className="btn" formAction={approveAction} disabled={busy}>
          {approving ? 'Đang ghi…' : 'Duyệt'}
        </button>
        {options.length > 0 ? (
          <button type="submit" className="btn btn--ghost" formAction={saveAction} disabled={busy}>
            {saving ? 'Đang lưu…' : 'Sửa'}
          </button>
        ) : null}
        <button
          type="submit"
          className="btn btn--ghost"
          style={{ border: 0, color: 'var(--ink-2)' }}
          formAction={skipAction}
          disabled={busy}
          onClick={(e) => {
            if (!window.confirm('Bỏ qua dòng này? Không có gì được ghi vào sổ; dòng sao kê vẫn được lưu là đã xem.')) e.preventDefault();
          }}
        >
          Bỏ qua
        </button>
        {state.error ? <span className="error">{state.error}</span> : null}
        {state.ok ? <span className="meta">{state.ok}</span> : null}
      </div>
    </form>
  );
}
