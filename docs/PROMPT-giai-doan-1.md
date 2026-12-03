Bật plan mode rồi dán nguyên khối dưới đây vào Claude Code (mở tại thư mục repo).

```
Đọc CLAUDE.md, docs/SPEC.md, DESIGN_STYLE.md và docs/design/README.md trước khi làm bất cứ gì.

Repo đang trống (chỉ có tài liệu, font, thiết kế). Nhiệm vụ: dựng mới dự án và làm GIAI ĐOẠN 1 "Lõi sổ cái" trong mục Lộ trình của docs/SPEC.md, tuân thủ toàn bộ luật cố định trong CLAUDE.md.

Phạm vi:
1. Khởi tạo: Next.js 16 + TypeScript strict, Drizzle, postgres.js, decimal.js, công cụ test, lint. Đưa font từ fonts/web/ vào app/fonts/ (subset lại wght 400–700 như CLAUDE.md ghi). Thêm .env.example gồm DATABASE_URL, AUTH_USERNAME, AUTH_PASSWORD, CRON_SECRET.
2. Schema: books, accounts, transactions, postings, commodities, balance_assertions, audit_log; trigger và RLS như CLAUDE.md. Chừa sẵn cột để các bảng giai đoạn sau (prices, lots, loans, raw_events…) cắm vào mà không phải sửa bảng lõi.
3. Seed hai sổ (Cá nhân, Kinh doanh) và cây tài khoản đúng mục "Cây tài khoản mẫu" của SPEC.
4. src/ledger/: tạo bút toán, bút toán đảo, số dư theo ngày, số dư đầu kỳ, đối soát với balance_assertions.
5. UI theo DESIGN_STYLE.md và docs/design/:
   - khung chung: thanh trên, lưới 12 cột, dòng chân khung;
   - Tổng quan: chỉ khung Tài sản ròng (con số hero, Tài sản, Nợ), quy đổi VND/USD theo tỷ giá nhập tay (Main.dc.html);
   - Tài khoản: số dư sổ, số dư sao kê, lệch (Accounts.dc.html);
   - nhập bút toán tay nhiều dòng, chặn khi lệch; nút đảo bút toán.
6. Basic Auth trong proxy.

Test bắt buộc, chạy trên Postgres thật:
- sinh ngẫu nhiên hàng nghìn bút toán: tổng luôn = 0;
- bút toán lệch bị DB từ chối;
- sửa hoặc xoá bút toán posted bị từ chối;
- đảo hai lần về đúng trạng thái ban đầu;
- trùng idempotency_key không tạo bản ghi thứ hai;
- tài sản ròng = tổng tài sản − tổng nợ sau khi nhập số dư đầu kỳ.

Điều kiện xong: test xanh, tsc không lỗi, lint sạch; UI đúng DESIGN_STYLE.md (hai font, số mono, đủ chữ số, đỏ chỉ cho tiền ra hoặc nợ).

Trước khi code: trình kế hoạch (cấu trúc thư mục, schema, danh sách migration, danh sách test, cách chạy Postgres để test) và chờ mình duyệt. Cuối buổi báo: đã làm gì, kết quả test, việc còn lại cho giai đoạn 2.
```
