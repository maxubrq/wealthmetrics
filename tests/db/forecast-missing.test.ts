import { beforeAll, describe, expect, it } from 'vitest';
import { createAccount, Decimal, forecast, recordTransaction, setOpeningBalance } from '@/src/ledger';
import { rejectsWith, setupTestDb } from '../helpers/db';
import { loadFixture, type Fixture } from '../helpers/fixtures';

const db = setupTestDb();
let fx: Fixture;
const d = (s: string) => new Decimal(s);
const P = (path: string) => fx.acc('personal', path).id;

beforeAll(async () => {
  fx = await loadFixture(db.sql);
  await setOpeningBalance(db.sql, { accountId: P('Tài sản:Tiền:Techcombank'), amount: d('10000000'), asOf: '2026-11-30' });
});

describe('missing rates', () => {
  it('history in a commodity with no rate is listed once and the forecast still runs', async () => {
    // A USD income and a USD expense in December, no USD/VND rate anywhere, no USD held in an asset account.
    await recordTransaction(db.sql, {
      occurredOn: '2026-12-12', description: 'USD flow', source: 'test',
      postings: [
        { accountId: P('Chi phí:Ăn uống'), amount: '10', commodity: 'USD' },
        { accountId: P('Thu nhập:Lương'), amount: '-10', commodity: 'USD' },
      ],
    });
    const f = await forecast(db.sql, { today: '2027-01-10', to: '2027-02-28', display: 'VND' });
    expect(f.missingRates).toEqual(['USD']);
    expect(f.start.toFixed()).toBe('10000000');
  });

  it('a held commodity that cannot be valued makes forecast throw missing_rate', async () => {
    const usd = await createAccount(db.sql, { parentId: P('Tài sản:Tiền'), name: 'Ví USD', currency: 'USD' });
    await setOpeningBalance(db.sql, { accountId: usd.id, amount: d('100'), asOf: '2026-12-01' });
    await rejectsWith(forecast(db.sql, { today: '2027-01-10', to: '2027-02-28', display: 'VND' }), 'missing_rate');
  });
});
