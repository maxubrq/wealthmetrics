import { describe, expect, it } from 'vitest';
import { momoXlsx, type MomoRow } from '@/tests/helpers/xlsx';
import { detectParser } from '..';
import { momo } from './momo';

const rows: MomoRow[] = [
  { time: '01/11/2026 06:00:00', ref: '2300000001', kind: 'Tiền lời Túi Thần Tài ngày 31/10/2026', from: 'momo_interest', amount: '1', balance: '20001' },
  { time: '01/11/2026 07:00:00', ref: '1500000001', kind: 'Thanh toán QUAN CA PHE X', toName: 'QUAN CA PHE X', amount: '-20000', balance: '80000' },
  { time: '02/11/2026 08:00:00', ref: '1500000002', kind: 'Nạp tiền vào ví từ Ngân hàng A', from: 'nganhanga07.bank', fromName: 'Ngân hàng A', amount: '300000', balance: '380000' },
  { time: '02/11/2026 09:00:00', ref: '1500000003', kind: 'Chuyển đến Tran Van B', toName: 'Tran Van B', amount: '-50000', balance: '330000', status: 'Thất bại' },
  // Paid from the linked bank account: the wallet balance does not move.
  { time: '03/11/2026 10:00:00', ref: '1500000004', kind: 'Chuyển đến Tran Van B', toName: 'Tran Van B', amount: '-50000', balance: '380000' },
  { time: '03/11/2026 11:00:00', ref: '2300000002', kind: 'Nhận tiền hoàn về Túi Thần Tài', from: 'momo_root', amount: '3000', balance: '23001' },
  { time: '04/11/2026 12:00:00', ref: '1500000005', kind: 'Nhận từ Le Thi C', fromName: 'Le Thi C', amount: '120000', balance: '500000' },
];

describe('MoMo history', () => {
  it('keeps wallet lines oldest first, skips Túi Thần Tài and failed lines, splits linked-source payments', () => {
    const s = momo.parse(momoXlsx(rows), 'x.xlsx');
    expect(s.lines.map((l) => [l.occurredOn, l.amount, l.ref, l.balanceAfter, l.description])).toEqual([
      ['2026-11-01', '-20000', '1500000001', '80000', 'Thanh toán QUAN CA PHE X'],
      ['2026-11-02', '300000', '1500000002', '380000', 'Nạp tiền vào ví từ Ngân hàng A'],
      ['2026-11-03', '50000', '1500000004:lienket', null, 'Nạp từ nguồn liên kết để thanh toán: Chuyển đến Tran Van B'],
      ['2026-11-03', '-50000', '1500000004', '380000', 'Chuyển đến Tran Van B'],
      ['2026-11-04', '120000', '1500000005', '500000', 'Nhận từ Le Thi C'],
    ]);
    // Top-up names its bank; the relay could be any linked account; the rest is with other people.
    expect(s.lines.map((l) => l.pairWith)).toEqual(['none', { institution: 'nganhanga' }, null, 'none', 'none']);
    expect(s).toMatchObject({
      currency: 'VND', periodFrom: '2026-11-01', periodTo: '2026-11-04',
      opening: { onDate: '2026-11-01', amount: '100000' }, closing: { onDate: '2026-11-04', amount: '500000' },
    });
  });

  it('reads the CSV export the same way', () => {
    expect(momo.parse(momoXlsx(rows, 'csv'), 'x.csv')).toEqual(momo.parse(momoXlsx(rows), 'x.xlsx'));
  });

  it('refuses a line its wallet balance cannot explain', () => {
    const bad = [...rows, { time: '05/11/2026 08:00:00', ref: '1500000006', kind: 'Thanh toán Y', amount: '-10000', balance: '480000' }];
    expect(() => momo.parse(momoXlsx(bad), 'x')).toThrow(/số dư ví 500000 cộng -10000 không ra 480000/);
  });

  it('is recognised by auto-detection', () => {
    expect(detectParser(momoXlsx(rows), 'a.xlsx')?.id).toBe('momo');
    expect(detectParser(momoXlsx(rows, 'csv'), 'a.csv')?.id).toBe('momo');
  });
});
