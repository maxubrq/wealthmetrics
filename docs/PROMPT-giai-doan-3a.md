Chạy được ngay, song song với phần nghiệm thu 2a (không phụ thuộc sao kê tháng 12). Bật plan mode rồi dán nguyên khối dưới đây.

```
Đọc CLAUDE.md, docs/SPEC.md (các mục Đa tiền tệ và tỷ giá, Đầu tư và cập nhật giá, Cho vay, Lộ trình 3a), docs/design/Investments.dc.html, docs/design/Accounts.dc.html (nhóm Cho vay) và docs/design/Main.dc.html (khối "So với …").

Nhiệm vụ: làm GIAI ĐOẠN 3a "Đầu tư, lãi dồn tích, cho vay".

1. Giá và tỷ giá:
   - prices nhận nguồn tự động bên cạnh nhập tay; giá nhập tay luôn thắng giá tự động cùng ngày.
   - Adapter theo loại: tỷ giá USD/VND (Vietcombank, dự phòng một nguồn quốc tế có VND) hằng ngày; chứng khoán VN và ETF niêm yết, NAV quỹ mở, vàng SJC/PNJ, crypto, chứng khoán quốc tế hằng tuần. Nguồn không chính thức được phép hỏng: lỗi thì giữ giá cũ, ghi lại, hiện "giá cũ n ngày" trong dải cảnh báo.
   - Cron dùng CRON_SECRET như route đã có.
2. Lô và giá vốn:
   - Mua tạo lot (số lượng, đơn giá, phí tính vào giá vốn). Bán: giá vốn bình quân gia quyền mặc định, đổi được sang FIFO theo tài khoản; lãi/lỗ đã thực hiện vào Thu nhập; phí và thuế bán là dòng riêng.
   - Giá trị thị trường = số lượng × giá mới nhất tại ngày xem, tính lúc xem, không tạo bút toán. Chỉ tài sản nhập tay (BĐS, xe, cổ phần riêng) mới ghi bút toán đánh giá lại vào Vốn chủ:Đánh giá lại tài sản.
   - Đủ các kind trong SPEC: stock, etf, fund, bond, crypto, metal.
3. Lãi dồn tích (dùng chung cho tiền gửi có kỳ hạn và trái phiếu):
   - Tiền gửi: gốc, lãi suất, kỳ hạn, ngày gửi, đáo hạn, cách trả lãi (cuối kỳ / định kỳ), quy ước ngày (mặc định actual/365, đổi được).
   - Trái phiếu: mệnh giá, coupon, tần suất trả lãi, ngày phát hành, đáo hạn.
   - Ghi bút toán dồn tích vào "Phải thu lãi" / Thu nhập lãi vào cuối tháng và tại ngày trả lãi; màn hình tính phần dồn tích tới hôm nay mà không tạo bút toán.
   - Kỳ trả lãi, ngày đáo hạn sinh bản nháp trong Hộp duyệt, ghép với dòng sao kê khi tiền về.
   - Đề xuất cách làm trong kế hoạch (bút toán theo ngày hay theo tháng, xử lý tất toán trước hạn) và chờ mình duyệt.
4. Cho vay: bảng loans và đủ vòng đời theo bảng sự kiện trong SPEC (giải ngân, lịch trả, thu gốc và lãi, trễ hạn n ngày, dự phòng, hoàn nhập, xoá nợ). Khoản trễ hiện trong dải cảnh báo.
5. Tách thay đổi tài sản ròng giữa hai ngày thành ba phần, cộng lại đúng tổng:
   - để dành: thay đổi do bút toán (thu, chi, lãi dồn tích, lãi/lỗ đã thực hiện…);
   - giá: thay đổi giá trị thị trường của tài sản không phải tiền, gồm cả đánh giá lại tài sản nhập tay;
   - tỷ giá: thay đổi do quy đổi số dư ngoại tệ về đồng báo cáo.
   Viết định nghĩa chính xác vào SPEC trước khi code (đặc biệt: tài sản ngoại tệ có giá biến động, ví dụ cổ phiếu quốc tế, thì phần nào là giá, phần nào là tỷ giá).
6. UI:
   - màn Đầu tư theo Investments.dc.html: bốn số tổng, thanh phân bổ, bảng vị thế, nguồn giá, bảng trái phiếu;
   - nhóm Cho vay và tiền gửi có kỳ hạn trong màn Tài khoản;
   - khối "So với …" trên Tổng quan với ba dòng để dành / giá / tỷ giá và dòng tổng;
   - form mua/bán, nhập giá tay, thêm khoản vay, thêm sổ tiết kiệm.

Ràng buộc: mọi bút toán đi qua src/ledger/; bảng mới có RLS, policy, grant cho wm_app trong migration; test dùng dữ liệu tổng hợp; adapter giá không được làm hỏng trang khi nguồn lỗi.

Test bắt buộc (Postgres thật, chạy bằng wm_app):
- mua nhiều lần rồi bán một phần: giá vốn bình quân và FIFO đều khớp tính tay, lãi đã thực hiện đúng, phí và thuế bán là dòng riêng;
- giá tay thắng giá tự động cùng ngày; nguồn lỗi giữ giá cũ;
- lãi dồn tích tiền gửi và trái phiếu khớp tính tay qua cuối tháng, kỳ trả lãi, đáo hạn, tất toán trước hạn;
- vòng đời khoản vay đủ các bước, tài sản ròng đúng ở từng bước;
- tách tài sản ròng: với dữ liệu ngẫu nhiên (property test) gồm tiền VND/USD, cổ phiếu VN, cổ phiếu quốc tế, vàng, tiền gửi, khoản vay, ba phần luôn cộng đúng tổng thay đổi tới từng đồng;
- không có giá cho một ngày thì dùng giá gần nhất trước đó, và báo đang dùng giá cũ.

Điều kiện xong: test xanh, tsc không lỗi, lint sạch; theo điều kiện xong của 3a trong SPEC.

Trước khi code: trình kế hoạch (schema mới, sơ đồ bút toán cho mua/bán/lãi dồn tích/cho vay, định nghĩa ba phần tách tài sản ròng, danh sách adapter và nguồn, danh sách test) và chờ mình duyệt. Cuối buổi báo: đã làm gì, kết quả test, việc mình phải làm tay (nhập vị thế, sổ tiết kiệm, khoản vay thật).
```
