Bật plan mode rồi dán nguyên khối dưới đây vào Claude Code (mở tại thư mục repo).

```
Đọc lại CLAUDE.md (luật 7 và 10 mới) và mục Lộ trình trong docs/SPEC.md (giai đoạn 1b mới).

Bước 0: commit toàn bộ trạng thái giai đoạn 1 hiện tại lên main, gắn tag phase-1. Không đẩy lên remote.

Nhiệm vụ: làm GIAI ĐOẠN 1b "Gia cố trước khi có dữ liệu thật".

1. Tách role (migration mới, viết tay):
   - wm_owner sở hữu mọi bảng, sequence, hàm, trigger wm_; chỉ dùng chạy migration.
   - wm_app là role runtime: postings và audit_log chỉ SELECT, INSERT; transactions SELECT, INSERT và UPDATE giới hạn cột (đủ cho draft → posted, trigger hiện có vẫn chặn phần còn lại); các bảng khác chỉ quyền cần thiết. Không DELETE trên bảng sổ cái, không TRUNCATE, không sở hữu đối tượng nào, không là thành viên của wm_owner.
   - Mọi bảng wm_: ENABLE + FORCE ROW LEVEL SECURITY, policy chỉ mở cho wm_app. Cập nhật test RLS hiện có: bảng mới thiếu RLS, policy hoặc grant thì test fail.
   - Hai biến môi trường: DATABASE_URL (wm_app, dùng ở runtime) và MIGRATION_DATABASE_URL (wm_owner, chỉ dùng cho drizzle migrate và seed). Cập nhật .env.example. Lưu ý định dạng username qua Supabase pooler (role.project-ref).
2. Test mới, kết nối bằng wm_app, mỗi dòng phải bị DB từ chối:
   - ALTER TABLE ... DISABLE TRIGGER, DROP TRIGGER, CREATE OR REPLACE FUNCTION trên hàm trigger;
   - UPDATE/DELETE postings của bút toán posted, DELETE/UPDATE audit_log, TRUNCATE;
   - SET ROLE wm_owner.
   Toàn bộ test hiện có chạy lại bằng wm_app và vẫn xanh.
3. Sao lưu:
   - Workflow GitHub Actions chạy hằng tuần và chạy tay được: pg_dump, mã hoá bằng age (public key trong secret), lưu thành artifact.
   - Role đọc riêng cho sao lưu (không dùng wm_app, không dùng wm_owner). Nếu Supabase không cho role đó đọc qua FORCE RLS, đề xuất phương án và hỏi mình trước khi làm.
   - Script khôi phục: giải mã, restore vào một DB trống ở local, chạy kiểm tra bất biến (mọi bút toán và mọi sổ cân bằng theo loại tiền, số bút toán khớp).
4. Deploy:
   - Viết docs/DEPLOY.md: tạo role trên Supabase, chạy migrate + seed bằng wm_owner, tắt Data API, biến môi trường trên Vercel (chỉ DATABASE_URL của wm_app), luật rate limit của Vercel Firewall cho toàn site, cách xoay mật khẩu.
   - Những bước cần đăng nhập Supabase/Vercel/GitHub thì liệt kê cho mình làm, không tự làm.

Điều kiện xong: test xanh (gồm toàn bộ test mới chạy bằng wm_app), tsc không lỗi, lint sạch; script khôi phục chạy được trên một bản dump của DB dev và báo bất biến đạt.

Trước khi code: trình kế hoạch và chờ mình duyệt. Cuối buổi báo: đã làm gì, kết quả test, danh sách việc mình phải làm tay theo docs/DEPLOY.md.
```
