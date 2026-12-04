import { beforeAll, describe, expect, it } from 'vitest';
import { createAccount, Decimal, importStatement, listProposals, setOpeningBalance } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';
import { count } from '../helpers/statements';
import { momoXlsx, techcombankXlsx, vibAccountXlsx, vibCardXlsx } from '../helpers/xlsx';

const db = setupTestDb();
let fx: Fixture;
let vib: number;
let card: number;
let tcb: number;
beforeAll(async () => {
  fx = await loadFixture(db.sql);
  vib = fx.acc('personal', 'Tài sản:Tiền:VIB VND').id;
  tcb = fx.acc('personal', 'Tài sản:Tiền:Techcombank').id;
  card = (
    await createAccount(db.sql, { parentId: fx.acc('personal', 'Nợ:Thẻ tín dụng').id, name: 'VIB', subtype: 'card', currency: 'VND', institution: 'VIB' })
  ).id;
});

const imp = (accountId: number, bytes: Uint8Array, fileName = 'sao-ke.xlsx') =>
  importStatement(db.sql, { parserId: 'auto', accountId, fileName, bytes });

const vibFile = (month: string, payOn: string) =>
  vibAccountXlsx(
    [
      { date: `03/${month}`, details: 'Nap tien vao vi dien tu', debit: '59000', balance: '941000' },
      { date: payOn, details: '500000xxxxxx0000-C000000000000 - NGUYEN VAN A', debit: '700000', balance: '241000' },
    ],
    { from: `01/${month}`, to: `28/${month}`, opening: '1,000,000', closing: '241,000' },
  );
const cardFile = (month: string, payOn: string) =>
  vibCardXlsx(
    [
      { date: `05/${month}`, details: 'SIEU THI XYZ', debit: '350000.0' },
      { date: payOn, details: '500000xxxxxx0000-C000000000000 - NGUYEN VAN A', credit: '7.0E5' },
    ],
    { statementDate: `27/${month}`, previous: '1000000.0', end: '650000.0' },
  );

describe('bank statements through the inbox', () => {
  it('VIB account paying the VIB card becomes one transfer, account statement first', async () => {
    const a = await imp(vib, vibFile('09/2026', '20/09/2026'));
    expect(a).toMatchObject({ parserId: 'vib', rowsTotal: 2, rowsNew: 2, closing: { onDate: '2026-09-28', amount: '241000' } });
    const b = await imp(card, cardFile('09/2026', '21/09/2026'));
    expect(b).toMatchObject({ parserId: 'vib-card', rowsNew: 2, closing: { onDate: '2026-09-27', amount: '-650000' } });
    expect(b.outcomes.transfer).toBe(1);
    const sept = (await listProposals(db.sql)).filter((p) => p.occurredOn.startsWith('2026-09'));
    expect(sept.map((p) => p.kind).sort()).toEqual(['single', 'single', 'transfer']);
    const t = sept.find((p) => p.kind === 'transfer');
    expect(t?.postings.map((l) => [l.accountId, l.amount])).toEqual([[vib, '-700000'], [card, '700000']]);
  });

  it('the same in reverse order, and re-importing both files adds nothing', async () => {
    await imp(card, cardFile('08/2026', '21/08/2026'));
    await imp(vib, vibFile('08/2026', '20/08/2026'));
    const aug = (await listProposals(db.sql)).filter((p) => p.occurredOn.startsWith('2026-08'));
    expect(aug.map((p) => p.kind).sort()).toEqual(['single', 'single', 'transfer']);
    const before = [await count(db.sql, 'wm_raw_events'), await count(db.sql, 'wm_proposals')];
    expect((await imp(card, cardFile('08/2026', '21/08/2026'))).rowsNew).toBe(0);
    expect((await imp(vib, vibFile('08/2026', '20/08/2026'))).rowsNew).toBe(0);
    expect([await count(db.sql, 'wm_raw_events'), await count(db.sql, 'wm_proposals')]).toEqual(before);
  });

  it('MoMo: top-ups and linked-source payments pair with the bank lines; the payment stays an expense', async () => {
    const momoId = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    await imp(
      tcb,
      techcombankXlsx(
        [
          { date: '06/07/2026', details: 'Nap tien vi MoMo', ref: 'FT9001', debit: '300,000', balance: '700,000' },
          { date: '07/07/2026', party: 'M SERVICE JSC', details: 'GD THE TREN INTERNET', ref: 'FT9002', debit: '50,000', balance: '650,000' },
        ],
        { from: '01/07/2026', to: '31/07/2026', opening: '1,000,000', closing: '650,000' },
      ),
    );
    const r = await imp(
      momoId,
      momoXlsx([
        { time: '06/07/2026 08:00:00', ref: '1590001', kind: 'Nạp tiền vào ví từ Techcombank', from: 'techcom09.bank', amount: '300000', balance: '300000' },
        { time: '07/07/2026 10:00:00', ref: '1590002', kind: 'Thanh toán CUA HANG Y', toName: 'CUA HANG Y', amount: '-50000', balance: '300000' },
        { time: '08/07/2026 06:00:00', ref: '2390001', kind: 'Tiền lời Túi Thần Tài ngày 07/07/2026', from: 'momo_interest', amount: '1', balance: '10001' },
      ]),
      'momo-07.xlsx',
    );
    expect(r).toMatchObject({ parserId: 'momo', rowsTotal: 3, closing: { onDate: '2026-07-07', amount: '300000' } });
    expect(r.outcomes.transfer).toBe(2);
    const july = (await listProposals(db.sql)).filter((p) => p.occurredOn.startsWith('2026-07'));
    expect(july.map((p) => [p.kind, p.description]).sort()).toEqual([
      ['single', 'Thanh toán CUA HANG Y'],
      ['transfer', expect.any(String)],
      ['transfer', expect.any(String)],
    ]);
  });

  it('MoMo: payments to or from people, and withdrawals to another bank, never pair with a same-amount bank line', async () => {
    const momoId = fx.acc('personal', 'Tài sản:Tiền:MoMo').id;
    await imp(
      tcb,
      techcombankXlsx(
        [
          { date: '03/06/2026', details: 'Chuyen tien', ref: 'FT8001', debit: '150,000', balance: '850,000' },
          { date: '04/06/2026', details: 'Nhan tien', ref: 'FT8002', credit: '400,000', balance: '1,250,000' },
        ],
        { from: '01/06/2026', to: '30/06/2026', opening: '1,000,000', closing: '1,250,000' },
      ),
    );
    const r = await imp(
      momoId,
      momoXlsx([
        { time: '01/06/2026 08:00:00', ref: '1580001', kind: 'Nhận từ Le Thi C', fromName: 'Le Thi C', amount: '150000', balance: '650000' },
        { time: '02/06/2026 09:00:00', ref: '1580002', kind: 'Thanh toán CUA HANG Z', toName: 'CUA HANG Z', amount: '-150000', balance: '500000' },
        { time: '05/06/2026 10:00:00', ref: '1580003', kind: 'Rút tiền từ ví về VIB', to: 'vib22.bank', toName: 'VIB', amount: '-400000', balance: '100000' },
      ]),
      'momo-06.xlsx',
    );
    expect(r.outcomes).toMatchObject({ transfer: 0, unmatched: 3 });
  });

  it('the CSV export of a statement already imported as .xlsx adds nothing', async () => {
    const lines = [
      { date: '02/10/2026', details: 'Mua hang', debit: '100000', balance: '900000' },
      { date: '15/10/2026', details: 'Nhan tien', credit: '50000', balance: '950000' },
    ];
    const o = { from: '01/10/2026', to: '31/10/2026', opening: '1,000,000', closing: '950,000' };
    const first = await imp(vib, vibAccountXlsx(lines, o), 'vib-10.xlsx');
    expect(first.rowsNew).toBe(2);
    const before = await count(db.sql, 'wm_proposals');
    const again = await imp(vib, vibAccountXlsx(lines, o, 'csv'), 'vib-10.csv');
    expect(again).toMatchObject({ parserId: 'vib', rowsTotal: 2, rowsNew: 0 });
    expect(await count(db.sql, 'wm_proposals')).toBe(before);
  });

  it('lines dated up to the opening balance are stored but not proposed (no double counting)', async () => {
    await setOpeningBalance(db.sql, { accountId: tcb, amount: new Decimal('3000000'), asOf: '2026-11-30' });
    const r = await imp(
      tcb,
      techcombankXlsx(
        [
          { date: '28/11/2026', details: 'Truoc cat so', ref: 'FT1', debit: '100,000', balance: '900,000' },
          { date: '30/11/2026', details: 'Ngay cat so', ref: 'FT2', debit: '100,000', balance: '800,000' },
          { date: '01/12/2026', details: 'Sau cat so', ref: 'FT3', debit: '100,000', balance: '700,000' },
        ],
        { from: '27/11/2026', to: '01/12/2026', opening: '1,000,000', closing: '700,000' },
      ),
    );
    expect(r).toMatchObject({ parserId: 'techcombank', rowsNew: 3, openingOn: '2026-11-30' });
    expect(r.outcomes.before_opening).toBe(2);
    expect(r.outcomes.unmatched).toBe(1);
    expect((await listProposals(db.sql)).filter((p) => p.occurredOn >= '2026-11-27' && p.events.some((e) => e.accountId === tcb)).map((p) => p.description)).toEqual(['Sau cat so']);
  });

  it('refuses a statement in another currency than the account, or a file it cannot recognise', async () => {
    const usd = vibAccountXlsx([], { from: '01/11/2026', to: '30/11/2026', opening: '0', closing: '0', currency: 'USD' });
    await rejectsWith(imp(vib, usd), 'invalid_input');
    await rejectsWith(imp(vib, new TextEncoder().encode('hello'), 'x.pdf'), 'invalid_input');
  });
});
