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
  openAccount,
  rescheduleLoan,
  addBond,
  removeAccount,
  createRecurringRule,
  importStatement,
  setBudget,
  setRecurringEnabled,
  skipProposal,
  updateProposal,
  parseUserAmount,
  recordTransaction,
  recordQuickExpense,
  reverseTransaction,
  setManualRate,
  setAssumption,
  setOpeningBalance,
  updateAccount,
  buy,
  sell,
  ensureInstrument,
  setManualPrice,
  setCostMethod,
  revalue,
  createDeposit,
  closeDepositEarly,
  closeManualDeposit,
  recordDepositInterest,
  createLoan,
  createGoal,
  updateGoal,
  type GoalMetric,
  collectLoan,
  provisionLoan,
  writeBackProvision,
  writeOffLoan,
  Decimal,
  type InstrumentKind,
  type Repayment,
} from '@/src/ledger';
import { runPriceUpdate } from '@/src/prices/run';
import { requireAuth } from '@/src/lib/auth-server';
import { isIsoDate, todayVN } from '@/src/lib/dates';

export interface FormState {
  error?: string;
  ok?: string;
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === 'string' ? v.trim() : '';
};
/** Field names as the user knows them, for "thiếu …" errors. */
const FIELD_LABEL: Record<string, string> = {
  from: 'nguồn tiền (Tiền từ)',
  payoutAccountId: 'tài khoản nhận lãi và gốc',
  cashAccountId: 'tài khoản tiền',
  accountId: 'tài khoản',
};
const int = (f: FormData, k: string) => {
  const n = Number.parseInt(str(f, k), 10);
  if (!Number.isSafeInteger(n)) throw new LedgerError('invalid_input', `thiếu ${FIELD_LABEL[k] ?? k}`);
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

/** Annual price growth assumption for one kind of holding; the form takes percent per year, stored as a fraction. */
export async function setAssumptionAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const percent = parseUserAmount(str(form, 'percent'));
    await setAssumption(getSql(), str(form, 'kind'), percent.div(100));
    return 'Đã lưu';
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
    const subtype = (['bank', 'wallet', 'cash'] as const).find((x) => x === str(form, 'subtype'));
    const { account, openingId } = await openAccount(getSql(), {
      parentId: int(form, 'parentId'),
      name: str(form, 'name'),
      ...(subtype ? { subtype } : {}),
      currency: str(form, 'currency') || null,
      institution: str(form, 'institution') || null,
      ...(optionalAmount(form, 'balance') ? { balance: amount(form, 'balance') } : {}),
      ...(optionalAmount(form, 'creditLimit') ? { creditLimit: amount(form, 'creditLimit') } : {}),
      ...(str(form, 'depreciationRate') ? { depreciationRate: percent(form, 'depreciationRate') } : {}),
      asOf: str(form, 'asOf') ? date(form, 'asOf') : todayVN(),
    });
    const where = account.path.replace(/:/g, ' · ');
    return openingId ? `Đã thêm ${where}, số dư đầu kỳ #${openingId}` : `Đã thêm ${where}`;
  });
}

export async function updateAccountAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const a = await updateAccount(getSql(), int(form, 'accountId'), {
      name: str(form, 'name'),
      institution: str(form, 'institution') || null,
      ...(form.has('currency') ? { currency: str(form, 'currency') || null } : {}),
      ...(form.has('creditLimit') ? { creditLimit: optionalAmount(form, 'creditLimit') ?? null } : {}),
      ...depreciationPatch(form),
    });
    return `Đã lưu ${a.path.replace(/:/g, ' · ')}`;
  });
}

/**
 * The rate field of a hand-valued asset (percent a year). Only a changed rate is sent: a new rate
 * counts from today (SPEC "Mất giá ước tính"), so re-saving the name must not restart it.
 */
function depreciationPatch(form: FormData): { depreciation?: { rate: Decimal; since: string } | null } {
  if (!form.has('depreciationRate')) return {};
  const raw = str(form, 'depreciationRate');
  const was = str(form, 'depreciationRateWas');
  if (!raw) return was ? { depreciation: null } : {};
  const rate = percent(form, 'depreciationRate');
  if (was && rate.eq(was)) return {};
  return { depreciation: { rate, since: todayVN() } };
}

/** Remove an account that was never used (SPEC: marked removed, never deleted), then leave its panel. */
export async function removeAccountAction(_: FormState, form: FormData): Promise<FormState> {
  await requireAuth();
  const book = str(form, 'book');
  try {
    await removeAccount(getSql(), int(form, 'accountId'));
  } catch (e) {
    if (e instanceof LedgerError) return { error: e.message };
    console.error(e);
    return { error: 'Lỗi không mong đợi; xem log máy chủ.' };
  }
  redirect(`/tai-khoan?book=${book === 'business' || book === 'all' ? book : 'personal'}`);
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

// ── Phase 3a: investments, prices, deposits, loans ───────────────────────────────────────────

const amount = (f: FormData, k: string) => parseUserAmount(str(f, k));
const optionalAmount = (f: FormData, k: string) => (str(f, k) ? parseUserAmount(str(f, k)) : undefined);
/** "6" or "6,5" (per cent a year) → 0.06 / 0.065. */
const percent = (f: FormData, k: string) => {
  const v = str(f, k);
  return v ? parseUserAmount(v).div(100) : new Decimal(0);
};
const KINDS: InstrumentKind[] = ['stock', 'etf', 'fund', 'bond', 'crypto', 'metal', 'other'];

export async function tradeAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const sql = getSql();
    const code = str(form, 'commodity').toUpperCase();
    const kind = str(form, 'kind') as InstrumentKind;
    if (str(form, 'name') && KINDS.includes(kind)) {
      await ensureInstrument(sql, { code, name: str(form, 'name'), kind, quote: str(form, 'quote') || 'VND' });
    }
    const cashField = str(form, 'cashAccountId');
    const opening = /^opening:([A-Z]{3})$/.exec(cashField)?.[1];
    const common = {
      accountId: int(form, 'accountId'),
      cashAccountId: opening ? 0 : int(form, 'cashAccountId'),
      commodity: code,
      quantity: amount(form, 'quantity'),
      price: amount(form, 'price'),
      fee: optionalAmount(form, 'fee'),
      occurredOn: date(form, 'occurredOn'),
      key: str(form, 'key') || undefined,
    };
    if (str(form, 'side') === 'sell') {
      if (opening) throw new LedgerError('invalid_input', 'bán phải chọn tài khoản tiền nhận');
      const r = await sell(sql, { ...common, tax: optionalAmount(form, 'tax') });
      return `Đã bán (#${r.transactionId}) · giá vốn ${r.costReleased.toFixed()} · lãi/lỗ đã thực hiện ${r.realised.toFixed()}`;
    }
    const r = await buy(sql, opening ? { ...common, cashAccountId: { opening } } : common);
    return `Đã mua (#${r.transactionId})`;
  });
}

const COUPON_FREQ = [1, 2, 4, 12] as const;
const DAY_COUNTS = ['act365', 'act360', 'actact', '30_360'] as const;

/** A bond or tradable CD and its first purchase (SPEC "Thêm theo nhu cầu"). */
export async function addBondAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const cashField = str(form, 'cashAccountId');
    const opening = /^opening:([A-Z]{3})$/.exec(cashField)?.[1];
    const freq = COUPON_FREQ.find((f) => String(f) === str(form, 'couponFreq'));
    if (!freq) throw new LedgerError('invalid_input', 'số lần trả lãi mỗi năm phải là 1, 2, 4 hoặc 12');
    const r = await addBond(getSql(), {
      code: str(form, 'code'),
      name: str(form, 'name'),
      quote: str(form, 'quote') || 'VND',
      bond: {
        faceValue: amount(form, 'faceValue'),
        couponRate: percent(form, 'couponRate'),
        couponFreq: freq,
        issuedOn: date(form, 'issuedOn'),
        maturesOn: date(form, 'maturesOn'),
        issuer: str(form, 'issuer') || null,
        dayCount: DAY_COUNTS.find((d) => d === str(form, 'dayCount')) ?? 'act365',
      },
      purchase: {
        accountId: int(form, 'accountId'),
        cashAccountId: opening ? { opening } : int(form, 'cashAccountId'),
        quantity: amount(form, 'quantity'),
        price: amount(form, 'price'),
        ...(optionalAmount(form, 'fee') ? { fee: amount(form, 'fee') } : {}),
        ...(optionalAmount(form, 'accrued') ? { accrued: amount(form, 'accrued') } : {}),
        occurredOn: date(form, 'occurredOn'),
        key: `bond-form:${str(form, 'idempotencyKey')}`,
      },
    });
    return r.created ? `Đã ghi trái phiếu (#${r.transactionId})` : `Đã ghi trước đó (#${r.transactionId})`;
  });
}

export async function manualPriceAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await setManualPrice(getSql(), { commodity: str(form, 'commodity'), onDate: date(form, 'onDate'), price: amount(form, 'price') });
    return 'Đã lưu giá';
  });
}

export async function costMethodAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const m = str(form, 'method') === 'fifo' ? 'fifo' : 'avg';
    await setCostMethod(getSql(), int(form, 'accountId'), m);
    return m === 'fifo' ? 'Đã chuyển sang FIFO' : 'Đã chuyển sang bình quân';
  });
}

export async function revalueAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const r = await revalue(getSql(), { accountId: int(form, 'accountId'), value: amount(form, 'value'), onDate: date(form, 'onDate'), note: str(form, 'note') });
    return r ? `Đã đánh giá lại (#${r.transactionId})` : 'Giá trị không đổi, không ghi gì';
  });
}

export async function updatePricesAction(_state: FormState, _form: FormData): Promise<FormState> {
  return run(async () => {
    const r = await runPriceUpdate(getSql(), { today: todayVN(), force: true, alphaVantageKey: process.env.ALPHA_VANTAGE_KEY });
    const bad = r.items.filter((i) => !i.ok);
    return `Tỷ giá: ${r.fx.provider ?? `lỗi (${r.fx.error ?? ''})`} · ${r.items.filter((i) => i.ok).length} mã có giá${bad.length ? ` · ${bad.length} mã giữ giá cũ: ${bad.map((b) => b.commodity).join(', ')}` : ''}`;
  });
}

export async function createDepositAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const from = str(form, 'from');
    const months = str(form, 'termMonths');
    const mode = str(form, 'interestMode');
    const manual = mode === 'manual';
    const r = await createDeposit(getSql(), {
      name: str(form, 'name'),
      institution: str(form, 'institution') || null,
      currency: str(form, 'currency') || 'VND',
      principal: amount(form, 'principal'),
      ...(str(form, 'rate') ? { rate: percent(form, 'rate') } : {}),
      earlyRate: percent(form, 'earlyRate'),
      openedOn: date(form, 'openedOn'),
      ...(months ? { termMonths: int(form, 'termMonths') } : str(form, 'maturesOn') || !manual ? { maturesOn: date(form, 'maturesOn') } : {}),
      interestMode: manual ? 'manual' : mode === 'periodic' ? 'periodic' : 'at_maturity',
      periodMonths: !manual && str(form, 'periodMonths') ? int(form, 'periodMonths') : null,
      rollover: manual ? 'none' : (['principal', 'principal_interest'] as const).find((x) => x === str(form, 'rollover')) ?? 'none',
      payoutAccountId: int(form, 'payoutAccountId'),
      funding: from === 'opening' ? 'opening' : { accountId: int(form, 'from') },
    });
    return `Đã mở sổ (#${r.transactionId})`;
  });
}

export async function recordDepositInterestAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const r = await recordDepositInterest(getSql(), {
      depositId: int(form, 'depositId'),
      onDate: date(form, 'onDate'),
      gross: amount(form, 'gross'),
      ...(optionalAmount(form, 'fee') ? { fee: amount(form, 'fee') } : {}),
      ...(optionalAmount(form, 'tax') ? { tax: amount(form, 'tax') } : {}),
      into: str(form, 'into') === 'payout' ? 'payout' : 'deposit',
      idempotencyKey: str(form, 'idempotencyKey'),
    });
    return `Đã ghi lãi (#${r.id})`;
  });
}

export async function closeManualDepositAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await closeManualDeposit(getSql(), { depositId: int(form, 'depositId'), onDate: date(form, 'onDate') });
    return 'Đã đóng khoản gửi';
  });
}

export async function closeDepositEarlyAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const r = await closeDepositEarly(getSql(), { depositId: int(form, 'depositId'), onDate: date(form, 'onDate'), received: amount(form, 'received') });
    return `Đã tất toán trước hạn (#${r.transactionId})`;
  });
}

export async function createLoanAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const from = str(form, 'from');
    const repayment = (['bullet', 'equal_principal', 'annuity', 'custom'] as Repayment[]).find((x) => x === str(form, 'repayment')) ?? 'bullet';
    const custom = repayment === 'custom';
    const r = await createLoan(getSql(), {
      counterparty: str(form, 'counterparty'),
      currency: str(form, 'currency') || 'VND',
      principal: amount(form, 'principal'),
      rate: percent(form, 'rate'),
      disbursedOn: date(form, 'disbursedOn'),
      repayment,
      ...(custom
        ? { installments: scheduleRows(form) }
        : { count: str(form, 'count') ? int(form, 'count') : 1, periodMonths: int(form, 'periodMonths') }),
      collateral: str(form, 'collateral') || null,
      note: str(form, 'note') || null,
      from: from === 'opening' ? 'opening' : { accountId: int(form, 'from') },
    });
    return `Đã ghi khoản cho vay (#${r.transactionId})`;
  });
}

/** The instalment lines of ScheduleRows (dueOn / schedPrincipal / schedInterest); blank lines are skipped. */
function scheduleRows(form: FormData): { dueOn: string; principal: Decimal; interest: Decimal }[] {
  const dues = form.getAll('dueOn').map(String);
  const principals = form.getAll('schedPrincipal').map(String);
  const interests = form.getAll('schedInterest').map(String);
  const out: { dueOn: string; principal: Decimal; interest: Decimal }[] = [];
  dues.forEach((dueOn, k) => {
    const p = (principals[k] ?? '').trim();
    const i = (interests[k] ?? '').trim();
    if (!dueOn && !p && !i) return;
    if (!isIsoDate(dueOn)) throw new LedgerError('invalid_input', `kỳ ${k + 1}: thiếu ngày đến hạn`);
    out.push({ dueOn, principal: p ? parseUserAmount(p) : new Decimal(0), interest: i ? parseUserAmount(i) : new Decimal(0) });
  });
  return out;
}

/** A new schedule for what a loan still owes (SPEC "Cho vay": "Đổi lịch trả"). */
export async function rescheduleLoanAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await rescheduleLoan(getSql(), int(form, 'loanId'), scheduleRows(form), todayVN());
    return 'Đã đổi lịch trả';
  });
}

export async function loanAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const sql = getSql();
    const loanId = int(form, 'loanId');
    const onDate = date(form, 'onDate');
    switch (str(form, 'op')) {
      case 'collect': {
        const r = await collectLoan(sql, { loanId, cashAccountId: int(form, 'cashAccountId'), onDate, principal: optionalAmount(form, 'principal') ?? new Decimal(0), interest: optionalAmount(form, 'interest') });
        return r.closed ? `Đã ghi (#${r.transactionId}); khoản vay đã trả xong` : `Đã ghi (#${r.transactionId})`;
      }
      case 'provision':
        return `Đã trích dự phòng (#${(await provisionLoan(sql, { loanId, onDate, amount: amount(form, 'amount') })).transactionId})`;
      case 'writeback':
        return `Đã hoàn nhập (#${(await writeBackProvision(sql, { loanId, onDate, amount: amount(form, 'amount') })).transactionId})`;
      case 'writeoff':
        return `Đã xoá nợ (#${(await writeOffLoan(sql, { loanId, onDate })).transactionId})`;
      default:
        throw new LedgerError('invalid_input', 'thao tác không hợp lệ');
    }
  });
}

/** Goal form: a ratio goal takes a percent (stored as a fraction), the others an amount in the goal's currency. */
function goalFields(form: FormData) {
  const metric = str(form, 'metric') as GoalMetric;
  const raw = parseUserAmount(str(form, 'target'));
  return {
    name: str(form, 'name'),
    metric,
    target: metric === 'savings_rate' ? raw.div(100) : raw,
    currency: metric === 'savings_rate' ? null : str(form, 'currency') || null,
    dueOn: date(form, 'dueOn'),
  };
}

export async function createGoalAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const g = goalFields(form);
    if (!g.name) throw new LedgerError('invalid_input', 'thiếu tên mục tiêu');
    await createGoal(getSql(), g);
    return 'Đã thêm mục tiêu';
  });
}

export async function updateGoalAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const { metric, ...edit } = goalFields(form);
    void metric; // the metric of a goal is fixed; only its target, currency and due date change
    if (!edit.name) throw new LedgerError('invalid_input', 'thiếu tên mục tiêu');
    await updateGoal(getSql(), int(form, 'id'), edit);
    return 'Đã lưu';
  });
}

export async function archiveGoalAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await updateGoal(getSql(), int(form, 'id'), { archived: true });
    return 'Đã lưu trữ';
  });
}

/** The 3-tap phone entry: one expense, dated today, paid from one account. Replaying a key returns the first entry. */
export async function quickExpenseAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await recordQuickExpense(getSql(), {
      amount: parseUserAmount(str(form, 'amount')),
      categoryAccountId: int(form, 'categoryAccountId'),
      payAccountId: int(form, 'payAccountId'),
      occurredOn: todayVN(),
      idempotencyKey: str(form, 'idempotencyKey'),
    });
    return 'Đã ghi';
  });
}
