'use client';

import { useActionState, type ReactNode } from 'react';
import type { FormState } from '@/app/(app)/actions';

/** A form bound to a server action, with its pending state and result line. */
export function ActionForm({
  action,
  submit,
  children,
  confirm,
  className,
  buttonClass = 'btn',
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  submit: string;
  children?: ReactNode;
  /** Ask before submitting. */
  confirm?: string;
  className?: string;
  buttonClass?: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form
      action={formAction}
      className={className ?? 'stack'}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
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
