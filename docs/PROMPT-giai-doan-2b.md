**Tạm hoãn (04/12/2026):** chạy sau giai đoạn 3, khi Apple, Google, Paddle đã có tài khoản và doanh thu. Lúc đó đọc lại mục Thuế kinh doanh trong SPEC (luật có thể đã đổi) và bỏ phần yêu cầu cron tỷ giá nếu giai đoạn 3 đã làm.

Cần trước: các biến môi trường ở mục D của `todo/4.md`. Bật plan mode rồi dán nguyên khối dưới đây.

```
Đọc CLAUDE.md, docs/SPEC.md (đặc biệt các mục Thực nhận, Thuế kinh doanh, Kiến trúc tích hợp, Lộ trình 2b), docs/design/Business.dc.html, docs/design/Main.dc.html và todo/4.md.

Nhiệm vụ: làm GIAI ĐOẠN 2b "Thực nhận".

1. Adapter nền tảng, đều ghi vào raw_events trước (unique (source, external_id)), rồi chuẩn hoá thành bút toán nháp qua Hộp duyệt; quy tắc nào ổn định thì bật tự duyệt:
   - App Store Connect API (JWT ES256 bằng key .p8): Sales & Trends theo ngày để ghi doanh thu sớm, Finance reports theo tháng tài chính của Apple để chốt số thật. Phần chênh giữa hai báo cáo thành bút toán điều chỉnh, không sửa bút toán cũ.
   - Google Play: đọc báo cáo earnings trong bucket GCS bằng service account.
   - Paddle API: transactions, adjustments (hoàn tiền, chargeback), payouts.
   - Payoneer: parser sao kê CSV (từ samples/). Payout của nền tảng vào Payoneer tất toán Phải thu; Payoneer rút về ngân hàng là chuyển nội bộ kèm dòng phí.
   - Mỗi giao dịch tách đủ các dòng: doanh thu gộp, thuế tiêu thụ nền tảng thu hộ, phí nền tảng, hoàn tiền, thành Phải thu theo nền tảng. Tiền USD, giữ đúng commodity.
2. Tỷ giá: thuế tính bằng VND nên cần tỷ giá USD/VND từng ngày. Kéo cron tỷ giá hằng ngày (Vietcombank, dự phòng một nguồn quốc tế) từ giai đoạn 3 lên giai đoạn này; sửa mục Lộ trình trong SPEC trước khi code. Tỷ giá nhập tay luôn thắng.
3. Thuế theo mục Thuế kinh doanh của SPEC:
   - Migration tax_rules đủ cột như SPEC, seed 4 dải năm 2026 kèm legal_basis.
   - Trích trước hằng tháng: rate × (doanh thu proceeds − chi phí được trừ) của tháng, theo dải của doanh thu năm dự kiến; đổi dải thì một bút toán điều chỉnh cho các tháng đã qua.
   - Ghi nhận nộp thuế (từ sao kê ngân hàng) giảm "Nợ:Thuế phải nộp".
4. Dữ liệu cả năm 2026: quyết toán cần đủ 12 tháng, nhưng số dư đầu kỳ đã cắt ở 30/11. Kéo lịch sử của ba nền tảng từ 01/2026 vào raw_events và phục vụ báo cáo thuế năm mà không làm sai số dư đầu kỳ hay tạo bút toán trùng. Đề xuất cách làm trong kế hoạch và chờ mình duyệt trước khi code phần này.
5. UI theo Business.dc.html:
   - chuỗi từ doanh thu gộp tới thực nhận của tháng; bảng theo nguồn; bảng trạng thái theo tháng bán (Đang bán / Chờ trả / Đã về đủ / Lệch cần xem);
   - khối thuế: đã trích, đã nộp, còn phải nộp, kỳ khai tới, dải đang áp dụng;
   - ô Thực nhận trên Tổng quan theo Main.dc.html: đã về + đang về theo tháng bán, so với goal 40.000 USD (bảng goals, seed mục tiêu này).
6. Xuất báo cáo thuế: CSV (và bản in được) doanh thu, chi phí, thu nhập tính thuế, thuế đã trích và đã tạm nộp theo quý và cả năm, bằng VND, kèm tỷ giá từng dòng; đủ để điền mẫu 02/CNKD-TNCN-QTT.
7. Cron: đồng bộ ba nền tảng hằng ngày và tỷ giá hằng ngày, dùng CRON_SECRET như route đã có. Lỗi một nguồn thì ghi lại và hiện trong dải cảnh báo, không chặn nguồn khác.

Ràng buộc: khoá API chỉ đọc từ biến môi trường; tên biến theo todo/4.md mục D, thêm vào .env.example. Test dùng fixture tổng hợp, không dùng báo cáo hay sao kê thật. Bảng mới nào cũng có RLS, policy, grant cho wm_app ngay trong migration.

Test bắt buộc (Postgres thật, chạy bằng wm_app):
- đồng bộ lại cùng kỳ không tạo raw_event hay bút toán mới;
- một giao dịch Apple/Google/Paddle tách đúng các dòng và cân theo commodity;
- Sales & Trends rồi Finance report: tổng cuối bằng Finance report, chênh lệch nằm ở bút toán điều chỉnh;
- payout vào Payoneer tất toán đúng Phải thu; rút về ngân hàng là chuyển nội bộ + phí;
- thuế trích tháng đúng công thức ở cả 4 dải; đổi dải giữa năm sinh đúng bút toán điều chỉnh;
- báo cáo thuế năm cộng đúng 12 tháng và không đụng số dư đầu kỳ;
- thực nhận một tháng bằng chuỗi trong SPEC (proceeds − phí Payoneer/ngân hàng − thuế trích − chi phí vận hành).

Điều kiện xong: test xanh, tsc không lỗi, lint sạch; với dữ liệu thật một tháng trọn vẹn, thực nhận khớp báo cáo thanh toán của cả ba nền tảng và sao kê Payoneer, ngân hàng, lệch dưới 1 USD; xuất được báo cáo thuế năm 2026.

Trước khi code: trình kế hoạch (sơ đồ bút toán cho từng loại sự kiện của từng nền tảng, cách xử lý lịch sử 2026, cron, danh sách test) và chờ mình duyệt. Cuối buổi báo: đã làm gì, kết quả test, việc mình phải làm tay.
```
