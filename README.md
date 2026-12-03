# WealthMetrics

Sổ cái kế toán kép cho một người dùng. Đặc tả: `docs/SPEC.md`. Luật cố định: `CLAUDE.md`. Thiết kế: `DESIGN_STYLE.md`, `docs/design/`.

## Chạy

```sh
cp .env.example .env.local          # điền DATABASE_URL, AUTH_USERNAME, AUTH_PASSWORD, CRON_SECRET
npm install
npm run db:migrate                  # drizzle/*.sql: bảng, trigger bất biến, audit, RLS
npm run db:seed                     # 2 sổ + cây tài khoản mẫu (chạy lại không sinh thêm)
npm run dev
```

## Kiểm tra

```sh
npm test            # unit + DB (Postgres thật)
npm run typecheck
npm run lint
```

Test DB cần một Postgres local (ví dụ `brew install postgresql@17 && brew services start postgresql@17`).
Mặc định nối `postgres://localhost:5432/postgres`; đổi bằng `TEST_DATABASE_URL`. Lần chạy dựng `wm_template`
(migrate + seed), mỗi file test clone ra một DB riêng rồi xoá.

## Cấu trúc

- `src/ledger/`: nơi duy nhất ghi bút toán (tạo, đảo, số dư, đầu kỳ, đối soát, tỷ giá, tài sản ròng).
- `src/db/`: schema Drizzle, client postgres.js (`prepare: false`), migrate, seed.
- `drizzle/`: migration; `0001`–`0003` viết tay (trigger cân bằng, bất biến, audit, RLS).
- `app/`: Next.js 16 (Tổng quan, Sổ cái, Tài khoản). `proxy.ts`: Basic Auth.
- `fonts/subset-fonts.py`: subset font vào `app/fonts/` và `fonts/web/`.
