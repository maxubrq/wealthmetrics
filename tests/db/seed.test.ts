import { describe, expect, it } from 'vitest';
import { seed } from '@/src/db/seed';
import { BUDGET_CATEGORIES } from '@/src/db/seed-tree';
import { listAccounts, listBooks } from '@/src/ledger';
import { setupTestDb } from '../helpers/db';

const db = setupTestDb();

describe('seed: two books and the sample account tree from SPEC', () => {
  it('creates Cá nhân (VND) and Kinh doanh (USD)', async () => {
    const books = await listBooks(db.sql);
    expect(books.map((b) => [b.code, b.name, b.baseCurrency])).toEqual([
      ['personal', 'Cá nhân', 'VND'],
      ['business', 'Kinh doanh', 'USD'],
    ]);
  });

  it('has the five roots in each book and the key accounts with the right type and currency', async () => {
    const books = await listBooks(db.sql);
    const all = await listAccounts(db.sql);
    const code = (bookId: number) => books.find((b) => b.id === bookId)?.code;
    const find = (book: string, path: string) => all.find((a) => code(a.bookId) === book && a.path === path);

    for (const b of ['personal', 'business']) {
      const roots = all.filter((a) => code(a.bookId) === b && a.parentId === null).map((a) => [a.name, a.type]);
      expect(roots).toEqual([
        ['Tài sản', 'asset'],
        ['Nợ', 'liability'],
        ['Thu nhập', 'income'],
        ['Chi phí', 'expense'],
        ['Vốn chủ', 'equity'],
      ]);
    }

    const expectLeaf = (book: string, path: string, type: string, currency: string | null) => {
      const a = find(book, path);
      expect(a, `${book}:${path}`).toBeDefined();
      expect([a?.type, a?.currency, a?.isPlaceholder]).toEqual([type, currency, false]);
    };
    expectLeaf('personal', 'Tài sản:Tiền:Techcombank', 'asset', 'VND');
    expectLeaf('personal', 'Tài sản:Tiền:VIB USD', 'asset', 'USD');
    expectLeaf('personal', 'Tài sản:Tiền:Tiền mặt USD', 'asset', 'USD');
    expectLeaf('personal', 'Tài sản:Tiền:MoMo', 'asset', 'VND');
    expectLeaf('personal', 'Tài sản:Đầu tư:Crypto', 'asset', null);
    expectLeaf('personal', 'Tài sản:Cho vay:Dự phòng', 'asset', 'VND');
    expectLeaf('personal', 'Nợ:Vay:Mua xe', 'liability', 'VND');
    expectLeaf('personal', 'Thu nhập:Rút từ Kinh doanh', 'income', null);
    expectLeaf('personal', 'Thu nhập:Lãi/lỗ tỷ giá đã thực hiện', 'income', null);
    expectLeaf('personal', 'Chi phí:Dự phòng nợ khó đòi', 'expense', null);
    expectLeaf('personal', 'Vốn chủ:Số dư đầu kỳ', 'equity', null);
    expectLeaf('personal', 'Vốn chủ:Đánh giá lại tài sản', 'equity', null);
    expectLeaf('personal', 'Vốn chủ:Chuyển đổi tiền tệ', 'equity', null);
    expectLeaf('business', 'Tài sản:Phải thu:Apple', 'asset', 'USD');
    expectLeaf('business', 'Tài sản:Số dư chờ rút:Paddle balance', 'asset', 'USD');
    expectLeaf('business', 'Tài sản:Số dư chờ rút:Payoneer', 'asset', 'USD');
    expectLeaf('business', 'Nợ:Thuế phải nộp:Thuế kinh doanh cá nhân VN', 'liability', null);
    expectLeaf('business', 'Chi phí:Phí nền tảng:Paddle', 'expense', 'USD');
    expectLeaf('business', 'Chi phí:Thuế khấu trừ tại nguồn', 'expense', null);
    expectLeaf('business', 'Chi phí:Chi phí vận hành:Marketing', 'expense', null);
    expectLeaf('business', 'Vốn chủ:Số dư đầu kỳ', 'equity', null);
    expectLeaf('business', 'Vốn chủ:Rút về Cá nhân', 'equity', null);

    // Slots the user fills in later are placeholders with no children yet.
    for (const p of ['Tài sản:Tiền gửi có kỳ hạn', 'Tài sản:Bất động sản', 'Nợ:Thẻ tín dụng']) {
      expect(find('personal', p)?.isPlaceholder).toBe(true);
    }
    for (const p of ['Thu nhập:Doanh thu gộp:App Store', 'Thu nhập:Doanh thu gộp:Google Play', 'Thu nhập:Doanh thu gộp:Paddle']) {
      expect(find('business', p)?.isPlaceholder).toBe(true);
    }

    const expense = all.filter((a) => code(a.bookId) === 'personal' && a.path.startsWith('Chi phí:')).map((a) => a.name);
    expect(expense).toEqual([...BUDGET_CATEGORIES, 'Dự phòng nợ khó đòi', 'Phí và thuế đầu tư', 'Phí giao dịch', 'Thuế bán chứng khoán', 'Phí và thuế tiền gửi']);
  });

  it('is idempotent', async () => {
    const before = (await listAccounts(db.sql)).length;
    const r = await seed(db.owner);
    expect(r.accountsCreated).toBe(0);
    expect((await listAccounts(db.sql)).length).toBe(before);
    // The seed lifts FORCE RLS inside its own transaction only.
    const [unforced] = await db.admin<{ n: number }[]>`
      select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'wm\\_%' and not c.relforcerowsecurity`;
    expect(unforced?.n).toBe(0);
  });
});
