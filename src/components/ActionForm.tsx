'use client';

import { useActionState, useMemo, type ReactNode } from 'react';
import type { FormState } from '@/app/(app)/actions';

/** A form bound to a server action, with its pending state and result line. */
export function ActionForm({
  action,
  submit,
  children,
  confirm,
  className,
  buttonClass = 'btn',
  idempotent,
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  submit: string;
  children?: ReactNode;
  /** Ask before submitting. */
  confirm?: string;
  className?: string;
  buttonClass?: string;
  /** Adds a hidden `idempotencyKey`, stable per form instance and renewed when a result arrives. */
  idempotent?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  // New key whenever a result arrives (success or error): a retry before then reuses the same key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const key = useMemo(() => crypto.randomUUID(), [state]);
  return (
    <form
      action={formAction}
      className={className ?? 'stack'}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {idempotent ? <input type="hidden" name="idempotencyKey" value={key} /> : null}
      {children}
      <div className="inline">
        <button type="submit" className={buttonClass} disabled={pending}>
          {pending ? 'Đang ghi…' : submit}
        </button>
        {state.error ? <span className="error">{state.error}</span> : null}
        {state.ok ? <span className="meta">{state.ok}</span> : null}
      </div>
    </form>
  );
}
