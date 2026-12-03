# WealthMetrics

Sổ cái kế toán kép cho một người dùng. Đặc tả: `docs/SPEC.md`. Luật cố định: `CLAUDE.md`. Thiết kế: `DESIGN_STYLE.md`, `docs/design/`.

## Chạy

```sh
cp .env.example .env.local          # DATABASE_URL (wm_app), MIGRATION_DATABASE_URL (wm_owner), AUTH_*, CRON_SECRET
npm install
npm run db:migrate                  # bằng wm_owner: bảng, trigger bất biến, audit, RLS, tách role
npm run db:seed                     # 2 sổ + cây tài khoản mẫu (chạy lại không sinh thêm)
npm run db:check                    # role, quyền, FORCE RLS đúng luật 7
npm run dev
```

Ba role `wm_owner` / `wm_app` / `wm_backup` phải có trước khi migrate: xem `docs/DEPLOY.md`.
Sao lưu: `npm run backup` (cần `BACKUP_DATABASE_URL`, `AGE_RECIPIENT`), khôi phục thử: `npm run backup:restore -- <file.age>`.

## Kiểm tra

```sh
npm test            # unit + DB (Postgres thật)
npm run typecheck
npm run lint
```

Test DB cần một Postgres local (ví dụ `brew install postgresql@17 && brew services start postgresql@17`).
Mặc định nối `postgres://localhost:5432/postgres` (superuser); đổi bằng `TEST_DATABASE_URL`. Lần chạy tạo ba role `wm_`
(mật khẩu test), dựng `wm_template` (migrate + seed bằng `wm_owner`), mỗi file test clone ra một DB riêng và chạy bằng `wm_app`.

## Cấu trúc

- `src/ledger/`: nơi duy nhất ghi bút toán (tạo, đảo, số dư, đầu kỳ, đối soát, tỷ giá, tài sản ròng).
- `src/db/`: schema Drizzle, client postgres.js (`prepare: false`), migrate, seed.
- `drizzle/`: migration; `0001`–`0003` viết tay (trigger cân bằng, bất biến, audit, RLS).
- `app/`: Next.js 16 (Tổng quan, Sổ cái, Tài khoản). `proxy.ts`: Basic Auth.
- `fonts/subset-fonts.py`: subset font vào `app/fonts/` và `fonts/web/`.
