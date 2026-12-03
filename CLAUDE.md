# WealthMetrics

Sổ cái tài chính cá nhân chuẩn kế toán kép cho một người dùng: tài sản ròng, dòng tiền, thực nhận từ doanh thu app (mục tiêu ≥ $40.000/tháng), dự báo cuối năm.

## Đọc trước khi làm

- `docs/SPEC.md`: đặc tả, nguồn sự thật về nghiệp vụ. Đổi nghiệp vụ thì sửa file này trước, rồi mới sửa code.
- `DESIGN_STYLE.md`: hệ thiết kế Neo-Swiss v2.1. Mọi UI theo file này. Các mục §2.7.7, §9, §10 và mọi đường dẫn file trong đó (`src/lib/format.js`, `Nav.jsx`, `scripts/subset-fonts.py`…) là nhật ký của app cũ: lấy luật, bỏ qua đường dẫn.
- `docs/design/`: markup các màn đã duyệt; đọc `docs/design/README.md` trước. Là bản tham chiếu bố cục, không phải code để chép hay chạy.
- Next.js 16 có thay đổi phá vỡ so với kiến thức cũ: đọc docs trong `node_modules/next/dist/docs/` trước khi viết code Next.

## Luật cố định (không thương lượng)

1. TypeScript strict. Stack: Next.js 16, Drizzle, postgres.js, Supabase Postgres, Vercel.
2. Tiền: Postgres `numeric(28,8)`, mỗi posting mang commodity riêng. Ở TS giữ dạng chuỗi, tính bằng decimal.js. Cấm dùng `Number` cho tiền.
3. Bảng tiền tố `wm_`. Bất biến sổ cái do Postgres giữ, không do code ứng dụng:
   - constraint trigger `DEFERRABLE INITIALLY DEFERRED`: mỗi transaction `posted` có `sum(amount) = 0` theo từng commodity;
   - chặn `UPDATE`/`DELETE` postings của transaction `posted` (sửa sai bằng bút toán đảo);
   - `unique (source, idempotency_key)`.
4. Logic ghi sổ chỉ nằm trong `src/ledger/`. UI, route, adapter, cron gọi module này, không tự ghi vào `wm_postings`.
5. postgres.js qua Supabase transaction pooler (cổng 6543): `prepare: false`.
6. Basic Auth trong proxy của Next 16, so sánh thời gian hằng, user/pass từ `AUTH_USERNAME` / `AUTH_PASSWORD`. Webhook nằm ngoài Basic Auth nhưng bắt buộc xác thực chữ ký; cron dùng `CRON_SECRET`.
7. Hai role Postgres, không dùng chung:
   - `wm_owner` sở hữu bảng, trigger, hàm; chỉ dùng để chạy migration. Chuỗi kết nối của role này không bao giờ lên Vercel.
   - `wm_app` là role runtime của app: chỉ quyền DML tối thiểu (postings và audit chỉ `SELECT, INSERT`; không `DELETE`, `TRUNCATE`, `ALTER`, không sở hữu đối tượng nào).
   - `wm_backup` chỉ dùng cho `pg_dump`: chỉ `SELECT`, không ghi gì.
   - Mọi bảng `wm_` bật `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy chỉ mở cho `wm_app` (và `FOR SELECT` cho `wm_backup`). Tắt Data API của Supabase (`service_role` vượt được RLS).
   - Hàm `wm_` ghim `search_path = pg_catalog, public, pg_temp` và gọi bảng kèm schema `public.`, để bảng tạm cùng tên không đánh lừa được trigger.
   - Bảng mới nào cũng phải có RLS (`ENABLE` + `FORCE`), policy và grant cho `wm_app`, policy `FOR SELECT` và grant `SELECT` cho `wm_backup`, ngay trong migration tạo ra nó (`npm run db:check` và test catalog sẽ báo nếu thiếu).
8. Test chạy trên Postgres thật (local hoặc nhánh Supabase), không mock database.
9. Khoá API và bí mật chỉ nằm trong biến môi trường, không trong database, không commit.
10. Sao kê, báo cáo thật và mọi file dữ liệu cá nhân chỉ nằm trong `samples/` (đã gitignore). Test dùng dữ liệu tổng hợp hoặc đã ẩn danh, không dùng file thật.

## Font

- `fonts/web/`: bản subset woff2 dùng cho web (CDA Independence, NW Mono = Cascadia Mono đổi tên theo OFL), kèm file giấy phép OFL. Khi dựng app, đưa vào `app/fonts/` và nạp bằng `next/font/local`.
- `fonts/source/`: file gốc. Bản subset hiện chỉ giữ trục `wght` 400–600, trong khi DESIGN_STYLE v2.1 cần 700: subset lại bằng `fonts/subset-fonts.py` (sửa đường dẫn trong script cho khớp repo này, nới `wght` thành 400–700).

## Cách làm việc

- Làm theo giai đoạn trong mục Lộ trình của `docs/SPEC.md`; mỗi giai đoạn có điều kiện xong đo được, chưa đạt thì chưa báo xong.
- TDD. Trước khi báo xong: test xanh, `tsc` không lỗi, lint sạch.
- SPEC mâu thuẫn hoặc thiếu thì hỏi, không tự đoán.
