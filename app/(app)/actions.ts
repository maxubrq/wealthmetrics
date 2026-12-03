'use server';

/**
 * Server actions. Each re-checks Basic Auth and only calls src/ledger; none writes SQL itself.
 */
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { getSql } from '@/src/db/client';
import {
  LedgerError,
  addBalanceAssertion,
  createAccount,
  parseUserAmount,
  recordTransaction,
  reverseTransaction,
  setManualRate,
  setOpeningBalance,
  updateAccount,
} from '@/src/ledger';
import { requireAuth } from '@/src/lib/auth-server';
import { isIsoDate } from '@/src/lib/dates';

export interface FormState {
  error?: string;
  ok?: string;
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === 'string' ? v.trim() : '';
};
const int = (f: FormData, k: string) => {
  const n = Number.parseInt(str(f, k), 10);
  if (!Number.isSafeInteger(n)) throw new LedgerError('invalid_input', `thiếu ${k}`);
  return n;
};
const date = (f: FormData, k: string) => {
  const v = str(f, k);
  if (!isIsoDate(v)) throw new LedgerError('invalid_input', 'ngày không hợp lệ');
  return v;
};

async function run(fn: () => Promise<string | undefined>): Promise<FormState> {
  await requireAuth();
  try {
    const ok = await fn();
    refresh();
    return ok ? { ok } : {};
  } catch (e) {
    if (e instanceof LedgerError) return { error: e.message };
    console.error(e);
    return { error: 'Lỗi không mong đợi; xem log máy chủ.' };
  }
}

interface EntryPayload {
  occurredOn: string;
  description: string;
  payee: string;
  idempotencyKey: string;
  lines: { accountId: number; amount: string; commodity: string; memo: string }[];
}

export async function createEntryAction(_: FormState, form: FormData): Promise<FormState> {
  await requireAuth();
  let id: number;
  try {
    const p = JSON.parse(str(form, 'payload')) as EntryPayload;
    if (!isIsoDate(p.occurredOn)) throw new LedgerError('invalid_input', 'ngày không hợp lệ');
    const lines = p.lines.filter((l) => l.accountId && l.amount.trim());
    if (lines.length === 0) throw new LedgerError('invalid_input', 'chưa có dòng nào');
    const r = await recordTransaction(getSql(), {
      occurredOn: p.occurredOn,
      description: p.description,
      payee: p.payee,
      source: 'manual',
      idempotencyKey: p.idempotencyKey,
      postings: lines.map((l) => ({
        accountId: l.accountId,
        amount: parseUserAmount(l.amount),
        commodity: l.commodity,
        memo: l.memo,
      })),
    });
    id = r.id;
  } catch (e) {
    if (e instanceof LedgerError) return { error: e.message };
    if (e instanceof SyntaxError) return { error: 'dữ liệu form hỏng' };
    console.error(e);
    return { error: 'Lỗi không mong đợi; xem log máy chủ.' };
  }
  redirect(`/so-cai?ghi=${id}`);
}

export async function reverseAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const id = int(form, 'id');
    const r = await reverseTransaction(getSql(), id);
    return r.created ? `Đã đảo #${id} bằng #${r.id}` : `#${id} đã được đảo trước đó (#${r.id})`;
  });
}

export async function setRateAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await setManualRate(getSql(), {
      commodity: 'USD',
      quote: 'VND',
      onDate: date(form, 'onDate'),
      price: parseUserAmount(str(form, 'price')),
    });
    return 'Đã lưu tỷ giá';
  });
}

export async function addAssertionAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await addBalanceAssertion(getSql(), {
      accountId: int(form, 'accountId'),
      onDate: date(form, 'onDate'),
      amount: parseUserAmount(str(form, 'amount')),
      commodity: str(form, 'commodity') || undefined,
    });
    return 'Đã lưu số dư sao kê';
  });
}

export async function setOpeningAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const r = await setOpeningBalance(getSql(), {
      accountId: int(form, 'accountId'),
      amount: parseUserAmount(str(form, 'amount')),
      commodity: str(form, 'commodity') || undefined,
      asOf: date(form, 'asOf'),
      idempotencyKey: str(form, 'idempotencyKey') || undefined,
    });
    return r.created ? `Đã ghi số dư đầu kỳ (#${r.id})` : `Đã ghi trước đó (#${r.id})`;
  });
}

export async function createAccountAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const a = await createAccount(getSql(), {
      parentId: int(form, 'parentId'),
      name: str(form, 'name'),
      currency: str(form, 'currency') || null,
      institution: str(form, 'institution') || null,
    });
    return `Đã thêm ${a.path}`;
  });
}

export async function updateAccountAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const a = await updateAccount(getSql(), int(form, 'accountId'), {
      name: str(form, 'name'),
      institution: str(form, 'institution') || null,
      ...(form.has('currency') ? { currency: str(form, 'currency') || null } : {}),
    });
    return `Đã lưu ${a.path.replace(/:/g, ' · ')}`;
  });
}

export async function setHiddenAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const hidden = str(form, 'hidden') === 'true';
    const a = await updateAccount(getSql(), int(form, 'accountId'), { hidden });
    return hidden ? `Đã ẩn ${a.name}` : `Đã hiện lại ${a.name}`;
  });
}
