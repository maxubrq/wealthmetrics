/**
 * Sample account tree from docs/SPEC.md "Cây tài khoản mẫu". A node with `children` is a
 * placeholder (aggregates only). A node with `placeholder: true` and no children is a parent the
 * user fills in later ("mỗi thẻ một lá", "mỗi sổ một lá", "mỗi người vay một lá", "con theo từng app").
 */
import type { AccountSubtype, AccountType } from '@/src/ledger/types';

export interface SeedNode {
  name: string;
  subtype?: AccountSubtype;
  currency?: 'VND' | 'USD';
  institution?: string;
  placeholder?: true;
  children?: SeedNode[];
}

export interface SeedRoot extends SeedNode {
  type: AccountType;
}

export interface SeedBook {
  code: 'personal' | 'business';
  name: string;
  baseCurrency: 'VND' | 'USD';
  roots: SeedRoot[];
}

const leaf = (name: string, subtype: AccountSubtype, currency?: 'VND' | 'USD', institution?: string): SeedNode => ({
  name,
  subtype,
  ...(currency ? { currency } : {}),
  ...(institution ? { institution } : {}),
});
const group = (name: string, subtype: AccountSubtype, children: SeedNode[]): SeedNode => ({ name, subtype, children });
const slot = (name: string, subtype: AccountSubtype): SeedNode => ({ name, subtype, placeholder: true });

export const BUDGET_CATEGORIES = [
  'Nhà ở và tiện ích',
  'Ăn uống',
  'Đi lại',
  'Sức khoẻ và bảo hiểm',
  'Gia đình và giáo dục',
  'Mua sắm cá nhân',
  'Giải trí và du lịch',
  'Subscription và dịch vụ số',
  'Quà tặng và từ thiện',
  'Khác',
] as const;

export const OPENING_EQUITY = 'Số dư đầu kỳ';

export const BUSINESS: SeedBook = {
  code: 'business',
  name: 'Kinh doanh',
  baseCurrency: 'USD',
  roots: [
    {
      name: 'Tài sản',
      type: 'asset',
      subtype: 'other',
      children: [
        group('Phải thu', 'receivable', [
          leaf('Apple', 'receivable', 'USD', 'Apple'),
          leaf('Google', 'receivable', 'USD', 'Google'),
          leaf('Paddle', 'receivable', 'USD', 'Paddle'),
        ]),
        group('Số dư chờ rút', 'wallet', [
          leaf('Paddle balance', 'wallet', 'USD', 'Paddle'),
          leaf('Payoneer', 'wallet', 'USD', 'Payoneer'),
        ]),
      ],
    },
    {
      name: 'Nợ',
      type: 'liability',
      subtype: 'other',
      children: [group('Thuế phải nộp', 'tax', [leaf('Thuế kinh doanh cá nhân VN', 'tax')])],
    },
    {
      name: 'Thu nhập',
      type: 'income',
      subtype: 'income',
      children: [
        group('Doanh thu gộp', 'income', [
          slot('App Store', 'income'),
          slot('Google Play', 'income'),
          slot('Paddle', 'income'),
        ]),
      ],
    },
    {
      name: 'Chi phí',
      type: 'expense',
      subtype: 'expense',
      children: [
        group('Phí nền tảng', 'expense', [
          leaf('Apple', 'expense', 'USD'),
          leaf('Google', 'expense', 'USD'),
          leaf('Paddle', 'expense', 'USD'),
        ]),
        leaf('Thuế khấu trừ tại nguồn', 'tax'),
        leaf('Thuế VN trên doanh thu', 'tax'),
        group('Phí chuyển tiền', 'expense', [leaf('Payoneer', 'expense'), leaf('Ngân hàng', 'expense')]),
        leaf('Chênh lệch tỷ giá khi rút', 'expense'),
        group('Chi phí vận hành', 'expense', [
          leaf('Hạ tầng', 'expense'),
          leaf('Công cụ', 'expense'),
          leaf('Thiết bị', 'expense'),
          leaf('Thuê ngoài', 'expense'),
          leaf('Marketing', 'expense'),
        ]),
      ],
    },
    {
      name: 'Vốn chủ',
      type: 'equity',
      subtype: 'equity',
      children: [leaf(OPENING_EQUITY, 'equity'), leaf('Rút về Cá nhân', 'equity')],
    },
  ],
};

export const PERSONAL: SeedBook = {
  code: 'personal',
  name: 'Cá nhân',
  baseCurrency: 'VND',
  roots: [
    {
      name: 'Tài sản',
      type: 'asset',
      subtype: 'other',
      children: [
        group('Tiền', 'bank', [
          leaf('Tiền mặt VND', 'cash', 'VND'),
          leaf('Tiền mặt USD', 'cash', 'USD'),
          leaf('Techcombank', 'bank', 'VND', 'Techcombank'),
          leaf('VIB VND', 'bank', 'VND', 'VIB'),
          leaf('VIB USD', 'bank', 'USD', 'VIB'),
          leaf('LeoBank', 'bank', 'VND', 'LeoBank'),
          leaf('MoMo', 'wallet', 'VND', 'MoMo'),
        ]),
        slot('Tiền gửi có kỳ hạn', 'deposit'),
        slot('Phải thu lãi', 'receivable'),
        group('Đầu tư', 'investment', [
          leaf('Chứng khoán VN', 'investment'),
          leaf('Chứng khoán quốc tế', 'investment'),
          leaf('ETF/quỹ index', 'investment'),
          leaf('Quỹ mở', 'investment'),
          leaf('Trái phiếu', 'investment'),
          leaf('Crypto', 'investment'),
          leaf('Vàng', 'investment'),
        ]),
        slot('Bất động sản', 'property'),
        slot('Xe', 'property'),
        slot('Tài sản khác', 'other'),
        slot('Cổ phần, ESOP', 'investment'),
        group('Cho vay', 'loan', [leaf('Dự phòng', 'loan', 'VND')]),
        slot('Bảo hiểm có giá trị hoàn lại', 'insurance'),
      ],
    },
    {
      name: 'Nợ',
      type: 'liability',
      subtype: 'other',
      children: [
        slot('Thẻ tín dụng', 'card'),
        group('Vay', 'loan', [
          leaf('Mua nhà', 'loan', 'VND'),
          leaf('Mua xe', 'loan', 'VND'),
          leaf('Margin', 'loan', 'VND'),
          leaf('Vay cá nhân', 'loan', 'VND'),
        ]),
      ],
    },
    {
      name: 'Thu nhập',
      type: 'income',
      subtype: 'income',
      children: [
        leaf('Rút từ Kinh doanh', 'income'),
        leaf('Cổ tức', 'income'),
        leaf('Lãi tiền gửi', 'income'),
        leaf('Lãi cho vay', 'income'),
        leaf('Lãi trái phiếu', 'income'),
        leaf('Cho thuê', 'income'),
        leaf('Lương', 'income'),
        leaf('Thu nhập khác', 'income'),
        leaf('Lãi/lỗ đầu tư đã thực hiện', 'income'),
        leaf('Lãi/lỗ tỷ giá đã thực hiện', 'income'),
        leaf('Hoàn nhập dự phòng', 'income'),
      ],
    },
    {
      name: 'Chi phí',
      type: 'expense',
      subtype: 'expense',
      children: [
        ...BUDGET_CATEGORIES.map((c) => leaf(c, 'expense')),
        leaf('Dự phòng nợ khó đòi', 'expense'),
        group('Phí và thuế đầu tư', 'expense', [leaf('Phí giao dịch', 'expense'), leaf('Thuế bán chứng khoán', 'expense'), leaf('Phí và thuế tiền gửi', 'expense')]),
      ],
    },
    {
      name: 'Vốn chủ',
      type: 'equity',
      subtype: 'equity',
      children: [
        leaf(OPENING_EQUITY, 'equity'),
        leaf('Đánh giá lại tài sản', 'equity'),
        leaf('Chuyển đổi tiền tệ', 'equity'),
        leaf('Trung gian mua bán tài sản', 'equity'),
      ],
    },
  ],
};

export const SEED_BOOKS: SeedBook[] = [PERSONAL, BUSINESS];

export const SEED_COMMODITIES = [
  { code: 'VND', name: 'Đồng Việt Nam', kind: 'fiat', decimals: 0 },
  { code: 'USD', name: 'Đô la Mỹ', kind: 'fiat', decimals: 2 },
] as const;
