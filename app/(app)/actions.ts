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
  approveProposal,
  createAccount,
  createRecurringRule,
  importStatement,
  setBudget,
  setRecurringEnabled,
  skipProposal,
  updateProposal,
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

// ── Phase 2a: statement import, review inbox, budget, recurring ──────────────────────────────

export async function importStatementAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) throw new LedgerError('invalid_input', 'chưa chọn file sao kê');
    const r = await importStatement(getSql(), {
      parserId: str(form, 'parser'),
      accountId: int(form, 'accountId'),
      fileName: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
    const o = r.outcomes;
    const parts = [
      `${r.rowsTotal} dòng, ${r.rowsNew} dòng mới`,
      o.auto_approved ? `${o.auto_approved} tự duyệt` : '',
      o.transfer ? `${o.transfer} chuyển nội bộ` : '',
      o.attached ? `${o.attached} ghép vào đề xuất có sẵn` : '',
      o.rule + o.unmatched ? `${o.rule + o.unmatched} chờ duyệt` : '',
      o.before_opening ? `${o.before_opening} dòng trước ngày số dư đầu kỳ (${r.openingOn}) chỉ lưu, không đề xuất` : '',
      r.closing ? `số dư cuối kỳ ${r.closing.amount} ngày ${r.closing.onDate}` : 'sao kê không có số dư cuối kỳ',
    ];
    return `Đã nhập (${r.parserId}): ${parts.filter(Boolean).join(' · ')}`;
  });
}

const counter = (form: FormData) => {
  const v = str(form, 'counterAccountId');
  return v ? { counterAccountId: int(form, 'counterAccountId') } : {};
};

export async function approveProposalAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const learn = str(form, 'learn') === 'on' ? { pattern: str(form, 'pattern') || undefined } : null;
    const r = await approveProposal(getSql(), int(form, 'id'), {
      ...counter(form),
      description: str(form, 'description') || undefined,
      learn,
    });
    const more = r.alsoApproved ? ` · quy tắc mới duyệt thêm ${r.alsoApproved} dòng` : r.ruleId ? ' · đã lưu quy tắc' : '';
    return `Đã ghi #${r.transactionId}${more}`;
  });
}

export async function updateProposalAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await updateProposal(getSql(), int(form, 'id'), { ...counter(form), description: str(form, 'description') || undefined });
    return 'Đã lưu, vẫn chờ duyệt';
  });
}

export async function skipProposalAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await skipProposal(getSql(), int(form, 'id'));
    return 'Đã bỏ qua';
  });
}

export async function setBudgetAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const month = `${str(form, 'month')}-01`;
    if (!isIsoDate(month)) throw new LedgerError('invalid_input', 'tháng không hợp lệ');
    await setBudget(getSql(), { accountId: int(form, 'accountId'), month, amount: parseUserAmount(str(form, 'amount') || '0') });
    return 'Đã lưu hạn mức';
  });
}

export async function createRecurringAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const freq = str(form, 'freq');
    if (freq !== 'weekly' && freq !== 'monthly' && freq !== 'yearly') throw new LedgerError('invalid_input', 'chu kỳ không hợp lệ');
    const amount = parseUserAmount(str(form, 'amount'));
    const direction = str(form, 'direction') === 'in' ? 1 : -1;
    await createRecurringRule(getSql(), {
      name: str(form, 'name'),
      accountId: int(form, 'accountId'),
      counterAccountId: int(form, 'counterAccountId'),
      amount: amount.abs().times(direction),
      freq,
      startOn: date(form, 'startOn'),
      endOn: str(form, 'endOn') ? date(form, 'endOn') : null,
      autoPost: str(form, 'autoPost') === 'on',
    });
    return 'Đã thêm khoản định kỳ';
  });
}

export async function setRecurringEnabledAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const enabled = str(form, 'enabled') === 'true';
    await setRecurringEnabled(getSql(), int(form, 'id'), enabled);
    return enabled ? 'Đã bật lại' : 'Đã tắt';
  });
}
