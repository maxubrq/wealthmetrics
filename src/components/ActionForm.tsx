'use client';

import { useActionState, useEffect, useMemo, useState, type ReactNode } from 'react';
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
  /**
   * Hard-to-undo actions (DESIGN_STYLE §5.6): the first press arms the button, which then reads
   * `confirm.arm` with `confirm.note` beside it; a second press within 5 s submits. `{field}` in
   * `arm` is replaced by that field's current choice (a select's option text up to " · ", or the value),
   * so the button names what it acts on.
   */
  confirm?: { arm: string; note?: string };
  className?: string;
  buttonClass?: string;
  /** Adds a hidden `idempotencyKey`, stable per form instance and renewed when a result arrives. */
  idempotent?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  // New key whenever a result arrives (success or error): a retry before then reuses the same key.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const key = useMemo(() => crypto.randomUUID(), [state]);
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (armed === null) return;
    const t = setTimeout(() => setArmed(null), 5000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <form
      action={formAction}
      className={className ?? 'stack'}
      onSubmit={(e) => {
        if (!confirm) return;
        if (armed === null) {
          e.preventDefault();
          setArmed(fillFields(confirm.arm, e.currentTarget));
          return;
        }
        setArmed(null);
      }}
    >
      {idempotent ? <input type="hidden" name="idempotencyKey" value={key} /> : null}
      {children}
      <div className="inline">
        <button type="submit" className={buttonClass} disabled={pending} aria-live="polite">
          {pending ? 'Đang ghi…' : (armed ?? submit)}
        </button>
        {armed !== null && confirm?.note ? <span className="meta">{confirm.note}</span> : null}
        {state.error ? <span className="error">{state.error}</span> : null}
        {state.ok ? <span className="meta">{state.ok}</span> : null}
      </div>
    </form>
  );
}

/** "{loanId}" → the chosen option's text (before " · ") or the field's value. */
function fillFields(template: string, form: HTMLFormElement): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const el = form.elements.namedItem(name);
    if (el instanceof HTMLSelectElement) return (el.selectedOptions[0]?.text ?? '').split(' · ')[0] ?? '';
    if (el instanceof HTMLInputElement) return el.value;
    return '';
  });
}
