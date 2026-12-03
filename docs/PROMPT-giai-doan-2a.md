Chỉ chạy sau khi giai đoạn 1b xong, dữ liệu đầu kỳ thật đã nhập và samples/ có sao kê mẫu. Bật plan mode rồi dán nguyên khối dưới đây.

```
Đọc CLAUDE.md, docs/SPEC.md (mục Kiến trúc tích hợp, Ngân sách định kỳ, Lộ trình 2a), docs/design/Ledger.dc.html và docs/design/Budget.dc.html.

Nhiệm vụ: làm GIAI ĐOẠN 2a "Dòng tiền cá nhân".

Đầu vào: samples/ chứa sao kê mẫu thật của Techcombank, VIB, LeoBank, MoMo, Payoneer. Đây là dữ liệu cá nhân: chỉ đọc để hiểu định dạng, không chép nội dung vào code, test hay commit. Test dùng fixture tổng hợp cùng định dạng, số liệu bịa. Nguồn nào chưa có file mẫu thì làm các nguồn khác và báo lại.

1. raw_events (chỉ ghi thêm, unique (source, external_id)): external_id lấy mã tham chiếu của ngân hàng; nguồn nào không có mã thì dùng hash của các trường gốc + thứ tự dòng trong ngày. RLS, policy, grant cho wm_app ngay trong migration.
2. Adapter import cho từng nguồn (CSV/Excel; PDF chỉ khi không có định dạng khác): đọc file → raw_events; lấy số dư cuối kỳ trên sao kê để tạo balance_assertions.
3. Chuẩn hoá: raw_events → bút toán nháp, gán tài khoản đối ứng bằng match_rules (pattern, ưu tiên, bật tự duyệt). Nhận diện chuyển nội bộ giữa các tài khoản của mình (ví dụ Techcombank trả thẻ VIB, Payoneer về VIB USD): hai dòng ở hai sao kê ghép thành MỘT bút toán chuyển, không thành thu và chi. Phí rút Payoneer là dòng chi phí riêng.
4. Hộp duyệt theo Ledger.dc.html: danh sách chờ, bút toán đề xuất kèm dòng cân bằng, dữ liệu gốc; Duyệt / Sửa / Bỏ qua; "Lần sau tự duyệt khi giống thế này" tạo match_rule.
5. Ghép: giao dịch nhập vào khớp một bản nháp có sẵn (khoản định kỳ, hoặc nửa kia của chuyển nội bộ) theo số tiền và cửa sổ ngày thì ghép, không tạo bản thứ hai.
6. Ngân sách theo Budget.dc.html: 10 hạng mục, hạn mức tháng, vạch nhịp đều, khoản định kỳ sắp tới. Thuế, trả gốc nợ, chuyển nội bộ không tính vào chi ngân sách; lãi vay thì có.
7. Khoản định kỳ: recurring_rules sinh bản nháp khi đến hạn.

Test bắt buộc (Postgres thật, chạy bằng wm_app):
- import cùng một file hai lần không tạo raw_event hay bút toán mới;
- mỗi parser đọc đúng fixture tổng hợp: số dòng, số tiền, ngày, số dư cuối kỳ;
- chuyển nội bộ giữa hai sao kê thành đúng một bút toán, kể cả khi hai file import theo thứ tự ngược;
- match_rule theo đúng thứ tự ưu tiên; tự duyệt chỉ chạy với quy tắc đã bật;
- ngân sách loại đúng chuyển nội bộ, trả gốc, thuế;
- khoản định kỳ ghép với giao dịch thật, không trùng.

Điều kiện xong: test xanh, tsc không lỗi, lint sạch; với một tháng sao kê thật trong samples/, mọi dòng đi qua Hộp duyệt và số dư cuối tháng của từng tài khoản khớp sao kê. Báo cho mình tỷ lệ dòng được tự gán đúng và danh sách dòng phải gán tay.

Trước khi code: trình kế hoạch (định dạng từng nguồn đọc được từ samples/, cách sinh external_id, thuật toán ghép chuyển nội bộ, danh sách test) và chờ mình duyệt.
```
