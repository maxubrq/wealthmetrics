import Link from 'next/link';
import type { ReactNode } from 'react';
import { addBondAction, createAccountAction, createDepositAction, createLoanAction } from '../actions';
import { ActionForm } from '@/src/components/ActionForm';
import { MANAGED_PARENTS, type Account } from '@/src/ledger';

/** The "+ Thêm" choices (SPEC "Thêm theo nhu cầu"), in the order the picker shows them. */
export const ADD_KINDS = [
  { key: 'tien', label: 'Tài khoản ngân hàng, ví, tiền mặt', personal: true },
  { key: 'tiet-kiem', label: 'Sổ tiết kiệm có kỳ hạn', personal: true },
  { key: 'linh-hoat', label: 'Khoản gửi rút linh hoạt', personal: true },
  { key: 'cd', label: 'Chứng chỉ tiền gửi giữ tới hạn', personal: true },
  { key: 'trai-phieu', label: 'Trái phiếu, chứng chỉ tiền gửi chuyển nhượng', personal: true },
  { key: 'the', label: 'Thẻ tín dụng', personal: true },
  { key: 'vay-no', label: 'Khoản vay nợ', personal: true },
  { key: 'cho-vay', label: 'Khoản cho vay', personal: true },
  { key: 'dau-tu', label: 'Đầu tư (cổ phiếu, quỹ, vàng…)', personal: true },
  { key: 'tai-san', label: 'Tài sản khác (nhà, xe, cổ phần, bảo hiểm…)', personal: true },
  { key: 'khac', label: 'Tài khoản khác', personal: false },
] as const;
export type AddKind = (typeof ADD_KINDS)[number]['key'];
export const isAddKind = (v: unknown): v is AddKind => ADD_KINDS.some((k) => k.key === v);

const isManaged = (a: Account) => Object.keys(MANAGED_PARENTS).some((p) => a.path === p || a.path.startsWith(`${p}:`));

interface Props {
  them: AddKind | 'chon' | null;
  businessOnly: boolean;
  href: (them: string | null) => string;
  accounts: Account[];
  personalBookId: number | undefined;
  /** Placeholders the generic form may use (already filtered to the books on screen). */
  parents: Account[];
  bookLabel: (a: Account) => string;
  cashAccounts: Account[];
  asOf: string;
}

/** "+ Thêm" at the top of the accounts screen: a button, then "thêm gì?", then the form for that need. */
export function AddPanel(p: Props) {
  if (p.them === null) {
    return (
      <div className="inline" style={{ justifyContent: 'flex-end' }}>
        <Link className="btn" href={p.href('chon')}>
          + Thêm
        </Link>
      </div>
    );
  }
  const kinds = ADD_KINDS.filter((k) => !(p.businessOnly && k.personal));
  const current = p.them === 'chon' ? null : ADD_KINDS.find((k) => k.key === p.them);
  if (p.them === 'chon' && kinds.length > 1) {
    return (
      <section className="block">
        <div className="head">
          <span className="head__title">Thêm gì?</span>
          <Link className="meta" href={p.href(null)}>
            Đóng
          </Link>
        </div>
        <div className="stack" style={{ gap: 8 }}>
          {kinds.map((k) =>
            k.key === 'dau-tu' ? (
              <Link key={k.key} className="btn btn--ghost" href="/dau-tu">
                {k.label} →
              </Link>
            ) : (
              <Link key={k.key} className="btn btn--ghost" href={p.href(k.key)}>
                {k.label}
              </Link>
            ),
          )}
        </div>
      </section>
    );
  }
  const kind: AddKind = current?.key ?? 'khac';
  return (
    <section className="block">
      <div className="head">
        <span className="head__title">{current?.label ?? 'Thêm tài khoản'}</span>
        <span className="meta">
          {kinds.length > 1 ? (
            <>
              <Link href={p.href('chon')}>Loại khác</Link>
              {' · '}
            </>
          ) : null}
          <Link href={p.href(null)}>Đóng</Link>
        </span>
      </div>
      <KindForm kind={kind} {...p} />
    </section>
  );
}

function KindForm({ kind, ...p }: { kind: AddKind } & Props) {
  const inPersonal = (path: string) => p.accounts.find((a) => a.bookId === p.personalBookId && a.path === path);
  const cashOptions = p.cashAccounts.map((a) => (
    <option key={a.id} value={a.id}>
      {a.name} · {a.currency}
    </option>
  ));
  switch (kind) {
    case 'tien':
      return (
        <PlainForm parent={inPersonal('Tài sản:Tiền')} asOf={p.asOf} balanceLabel="Số dư hiện có" namePlaceholder="Tên, ví dụ Shinhan hoặc ZaloPay">
          <label className="field">
            <span className="meta">Loại</span>
            <select name="subtype" className="input" defaultValue="bank">
              <option value="bank">Tài khoản ngân hàng</option>
              <option value="wallet">Ví điện tử</option>
              <option value="cash">Tiền mặt</option>
            </select>
          </label>
          <input name="institution" className="input" placeholder="Ngân hàng hoặc ví (để gán sao kê)" />
        </PlainForm>
      );
    case 'the':
      return (
        <PlainForm parent={inPersonal('Nợ:Thẻ tín dụng')} asOf={p.asOf} balanceLabel="Dư nợ hiện tại" namePlaceholder="Tên thẻ, ví dụ Thẻ VIB Cash Back">
          <input name="institution" className="input" placeholder="Ngân hàng phát hành (để gán sao kê)" />
          <label className="field">
            <span className="meta">Hạn mức (tuỳ chọn), cùng loại tiền với thẻ</span>
            <input name="creditLimit" className="input num" inputMode="decimal" placeholder="50.000.000" />
          </label>
        </PlainForm>
      );
    case 'vay-no':
      return <PlainForm parent={inPersonal('Nợ:Vay')} asOf={p.asOf} balanceLabel="Dư nợ hiện tại" namePlaceholder="Tên, ví dụ Vay mua nhà VCB" />;
    case 'tai-san': {
      const groups = p.accounts.filter(
        (a) =>
          a.bookId === p.personalBookId &&
          a.isPlaceholder &&
          a.path.startsWith('Tài sản:') &&
          !isManaged(a) &&
          !['Tài sản:Tiền', 'Tài sản:Đầu tư'].some((x) => a.path === x || a.path.startsWith(`${x}:`)),
      );
      return (
        <PlainForm parents={groups} asOf={p.asOf} balanceLabel="Giá trị hiện tại" namePlaceholder="Tên, ví dụ Căn hộ Thủ Đức" />
      );
    }
    case 'khac':
      return (
        <PlainForm
          parents={p.parents.filter((a) => !isManaged(a))}
          parentLabel={p.bookLabel}
          asOf={p.asOf}
          balanceLabel="Số dư hiện có (nợ: dư nợ)"
          namePlaceholder="Tên tài khoản"
          multiCurrency
        />
      );
    case 'tiet-kiem':
    case 'linh-hoat':
    case 'cd':
      return <DepositForm variant={kind === 'linh-hoat' ? 'flexible' : kind === 'cd' ? 'cd' : 'term'} cashOptions={cashOptions} asOf={p.asOf} />;
    case 'trai-phieu': {
      const invest = p.accounts.filter((a) => a.bookId === p.personalBookId && !a.isPlaceholder && !a.hidden && a.subtype === 'investment');
      return <BondForm investAccounts={invest} cashOptions={cashOptions} asOf={p.asOf} />;
    }
    case 'cho-vay':
      return <LoanForm cashOptions={cashOptions} asOf={p.asOf} />;
    case 'dau-tu':
      return (
        <p className="empty" style={{ margin: 0 }}>
          Vị thế đầu tư nhập ở màn <Link href="/dau-tu">Đầu tư</Link>.
        </p>
      );
  }
}

function PlainForm(props: {
  parent?: Account | undefined;
  parents?: Account[];
  parentLabel?: (a: Account) => string;
  asOf: string;
  balanceLabel: string;
  namePlaceholder: string;
  multiCurrency?: boolean;
  children?: ReactNode;
}) {
  if (!props.parent && !props.parents?.length) return <p className="empty">Sổ chưa có nhóm cho loại này.</p>;
  return (
    <ActionForm action={createAccountAction} submit="Thêm" className="stack" buttonClass="btn btn--ghost">
      {props.parent ? (
        <input type="hidden" name="parentId" value={props.parent.id} />
      ) : (
        <label className="field">
          <span className="meta">Nằm dưới</span>
          <select name="parentId" className="input" required>
            {props.parents?.map((a) => (
              <option key={a.id} value={a.id}>
                {props.parentLabel?.(a) ?? ''}
                {a.path.replace(/:/g, ' · ')}
              </option>
            ))}
          </select>
        </label>
      )}
      <input name="name" className="input" placeholder={props.namePlaceholder} required />
      {props.children}
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 2 }}>
          <span className="meta">{props.balanceLabel}</span>
          <input name="balance" className="input num" inputMode="decimal" placeholder="để trống nếu bằng 0" />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Loại tiền</span>
          <select name="currency" className="input num" defaultValue="VND">
            <option value="VND">VND</option>
            <option value="USD">USD</option>
            {props.multiCurrency ? <option value="">Nhiều loại</option> : null}
          </select>
        </label>
      </div>
      <label className="field">
        <span className="meta">Tính từ ngày</span>
        <input name="asOf" type="date" className="input num" defaultValue={props.asOf} required />
      </label>
    </ActionForm>
  );
}

const DEPOSIT_COPY = {
  term: { submit: 'Mở sổ', name: 'Tên, ví dụ TCB 6 tháng 12/2026', amount: 'Số tiền gửi', date: 'Ngày gửi' },
  flexible: { submit: 'Mở sổ', name: 'Tên, ví dụ TCB Tiết kiệm linh hoạt', amount: 'Số tiền gửi', date: 'Ngày gửi' },
  cd: { submit: 'Ghi chứng chỉ', name: 'Tên, ví dụ CD VPBank 24 tháng 12/2026', amount: 'Số tiền mua (mệnh giá)', date: 'Ngày mua' },
} as const;

function DepositForm({ variant, cashOptions, asOf }: { variant: keyof typeof DEPOSIT_COPY; cashOptions: ReactNode; asOf: string }) {
  const flexible = variant === 'flexible';
  const copy = DEPOSIT_COPY[variant];
  return (
    <ActionForm action={createDepositAction} submit={copy.submit} className="stack" buttonClass="btn btn--ghost">
      <input name="name" className="input" placeholder={copy.name} required />
      <input name="institution" className="input" placeholder={variant === 'cd' ? 'Ngân hàng phát hành' : 'Ngân hàng'} />
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 2 }}>
          <span className="meta">{copy.amount}</span>
          <input name="principal" className="input num" inputMode="decimal" required />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Loại tiền</span>
          <select name="currency" className="input num" defaultValue="VND">
            <option>VND</option>
            <option>USD</option>
          </select>
        </label>
      </div>
      {flexible ? (
        <>
          <input type="hidden" name="interestMode" value="manual" />
          <label className="field">
            <span className="meta">{copy.date}</span>
            <input name="openedOn" type="date" className="input num" defaultValue={asOf} required />
          </label>
          <p className="meta" style={{ margin: 0 }}>
            Lãi nhập tay mỗi lần nhận, ở mục &quot;Ghi lãi khoản gửi nhập lãi tay&quot;. App tính lãi ròng và %/năm ròng.
          </p>
        </>
      ) : (
        <>
          <div className="inline" style={{ gap: 12 }}>
            <label className="field" style={{ flex: 1 }}>
              <span className="meta">Lãi suất %/năm</span>
              <input name="rate" className="input num" inputMode="decimal" placeholder="6,2" required />
            </label>
            <label className="field" style={{ flex: 1 }}>
              <span className="meta">Lãi rút trước hạn %/năm</span>
              <input name="earlyRate" className="input num" inputMode="decimal" placeholder="0,1" />
            </label>
          </div>
          <div className="inline" style={{ gap: 12 }}>
            <label className="field" style={{ flex: 1 }}>
              <span className="meta">{copy.date}</span>
              <input name="openedOn" type="date" className="input num" defaultValue={asOf} required />
            </label>
            <label className="field" style={{ flex: 1 }}>
              <span className="meta">Kỳ hạn (tháng)</span>
              <input name="termMonths" className="input num" inputMode="numeric" placeholder="6" />
            </label>
          </div>
          <label className="field">
            <span className="meta">hoặc ngày đáo hạn</span>
            <input name="maturesOn" type="date" className="input num" />
          </label>
          <div className="inline" style={{ gap: 12 }}>
            <select name="interestMode" className="input" style={{ flex: 1 }}>
              <option value="at_maturity">Lãi cuối kỳ</option>
              <option value="periodic">Lãi định kỳ</option>
            </select>
            <input name="periodMonths" className="input num" inputMode="numeric" placeholder="tháng/kỳ" style={{ flex: 1 }} />
          </div>
          <select name="rollover" className="input">
            <option value="none">Không tái tục</option>
            <option value="principal">Tái tục gốc, lãi về tài khoản</option>
            <option value="principal_interest">Tái tục gốc và lãi</option>
          </select>
        </>
      )}
      <label className="field">
        <span className="meta">Tiền từ</span>
        <select name="from" className="input">
          {cashOptions}
          <option value="opening">Đã gửi từ trước (số dư đầu kỳ)</option>
        </select>
      </label>
      <label className="field">
        <span className="meta">{flexible ? 'Khi rút hoặc đóng, tiền về' : 'Lãi và gốc về'}</span>
        <select name="payoutAccountId" className="input">
          {cashOptions}
        </select>
      </label>
    </ActionForm>
  );
}

function LoanForm({ cashOptions, asOf }: { cashOptions: ReactNode; asOf: string }) {
  return (
    <ActionForm action={createLoanAction} submit="Ghi khoản cho vay" className="stack" buttonClass="btn btn--ghost">
      <input name="counterparty" className="input" placeholder="Người vay" required />
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 2 }}>
          <span className="meta">Số tiền</span>
          <input name="principal" className="input num" inputMode="decimal" required />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Loại tiền</span>
          <select name="currency" className="input num" defaultValue="VND">
            <option>VND</option>
            <option>USD</option>
          </select>
        </label>
      </div>
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Lãi suất %/năm, 0 nếu không lãi</span>
          <input name="rate" className="input num" inputMode="decimal" defaultValue="0" />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Ngày giải ngân</span>
          <input name="disbursedOn" type="date" className="input num" defaultValue={asOf} required />
        </label>
      </div>
      <select name="repayment" className="input">
        <option value="bullet">Trả một lần cuối kỳ</option>
        <option value="equal_principal">Gốc đều mỗi kỳ</option>
        <option value="annuity">Niên kim (trả đều)</option>
      </select>
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Số kỳ</span>
          <input name="count" className="input num" inputMode="numeric" defaultValue="1" />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Tháng mỗi kỳ (một lần: cả kỳ hạn)</span>
          <input name="periodMonths" className="input num" inputMode="numeric" defaultValue="12" required />
        </label>
      </div>
      <input name="collateral" className="input" placeholder="Tài sản bảo đảm (nếu có)" />
      <input name="note" className="input" placeholder="Ghi chú, nơi lưu giấy vay" />
      <label className="field">
        <span className="meta">Tiền đi từ</span>
        <select name="from" className="input">
          {cashOptions}
          <option value="opening">Đã cho vay từ trước (số dư đầu kỳ)</option>
        </select>
      </label>
    </ActionForm>
  );
}

function BondForm({ investAccounts, cashOptions, asOf }: { investAccounts: Account[]; cashOptions: ReactNode; asOf: string }) {
  const bondLeaf = investAccounts.find((a) => a.path === 'Tài sản:Đầu tư:Trái phiếu');
  return (
    <ActionForm action={addBondAction} submit="Ghi trái phiếu" className="stack" buttonClass="btn btn--ghost" idempotent>
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Mã</span>
          <input name="code" className="input num" placeholder="VPB12601" required autoCapitalize="characters" />
        </label>
        <label className="field" style={{ flex: 2 }}>
          <span className="meta">Tên</span>
          <input name="name" className="input" placeholder="CD VPBank 2026 đợt 1" required />
        </label>
      </div>
      <input name="issuer" className="input" placeholder="Tổ chức phát hành" />
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 2 }}>
          <span className="meta">Mệnh giá mỗi đơn vị</span>
          <input name="faceValue" className="input num" inputMode="decimal" placeholder="100.000" required />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Đồng tiền</span>
          <select name="quote" className="input num" defaultValue="VND">
            <option>VND</option>
            <option>USD</option>
          </select>
        </label>
      </div>
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Lãi coupon %/năm</span>
          <input name="couponRate" className="input num" inputMode="decimal" placeholder="9,5" required />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Trả lãi</span>
          <select name="couponFreq" className="input" defaultValue="1">
            <option value="1">1 lần/năm</option>
            <option value="2">2 lần/năm</option>
            <option value="4">4 lần/năm</option>
            <option value="12">Hằng tháng</option>
          </select>
        </label>
      </div>
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Ngày phát hành</span>
          <input name="issuedOn" type="date" className="input num" required />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Ngày đáo hạn</span>
          <input name="maturesOn" type="date" className="input num" required />
        </label>
      </div>
      <label className="field">
        <span className="meta">Cơ sở tính ngày</span>
        <select name="dayCount" className="input" defaultValue="act365">
          <option value="act365">Thực tế/365</option>
          <option value="act360">Thực tế/360</option>
          <option value="actact">Thực tế/thực tế</option>
          <option value="30_360">30/360</option>
        </select>
      </label>
      <div className="head" style={{ marginTop: 12 }}>
        <span className="head__title">Lệnh mua</span>
      </div>
      <label className="field">
        <span className="meta">Tài khoản đầu tư</span>
        <select name="accountId" className="input" defaultValue={bondLeaf?.id} required>
          {investAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.path.replace(/^Tài sản:/, '').replace(/:/g, ' · ')}
            </option>
          ))}
        </select>
      </label>
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Số lượng</span>
          <input name="quantity" className="input num" inputMode="decimal" required />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Giá mua mỗi đơn vị</span>
          <input name="price" className="input num" inputMode="decimal" required />
        </label>
      </div>
      <div className="inline" style={{ gap: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Phí mua</span>
          <input name="fee" className="input num" inputMode="decimal" placeholder="0" />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="meta">Lãi dồn tích trả bên bán</span>
          <input name="accrued" className="input num" inputMode="decimal" placeholder="mua giữa kỳ, xem phiếu lệnh" />
        </label>
      </div>
      <label className="field">
        <span className="meta">Ngày mua</span>
        <input name="occurredOn" type="date" className="input num" defaultValue={asOf} required />
      </label>
      <label className="field">
        <span className="meta">Tiền từ</span>
        <select name="cashAccountId" className="input">
          {cashOptions}
          <option value="opening:VND">Đã mua từ trước, giá vốn VND (số dư đầu kỳ)</option>
          <option value="opening:USD">Đã mua từ trước, giá vốn USD (số dư đầu kỳ)</option>
        </select>
      </label>
    </ActionForm>
  );
}
