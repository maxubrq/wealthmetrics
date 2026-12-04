Chạy sau 3a (dự báo cần giá, lãi dồn tích và khoản vay của 3a). Bật plan mode rồi dán nguyên khối dưới đây.

```
Đọc CLAUDE.md, docs/SPEC.md (các mục Ngân sách định kỳ dự báo mục tiêu, Dashboard 5 giây, Lộ trình 3b), DESIGN_STYLE.md, docs/design/Main.dc.html và docs/design/Mobile.dc.html.

Nhiệm vụ: làm GIAI ĐOẠN 3b "Dự báo, mục tiêu, điện thoại".

1. Dự báo tới 31/12 (và tới một ngày bất kỳ người dùng chọn), mỗi tháng còn lại cộng ba phần theo SPEC:
   - thu nhập dự kiến: trung bình 3 tháng gần nhất × tốc độ tăng trung vị 6 tháng (khi chưa đủ dữ liệu thì dùng phần đang có và ghi rõ trên màn hình);
   - khoản định kỳ và khoản lớn đã biết theo lịch, gồm kỳ lãi tiền gửi, trái phiếu, lịch thu khoản cho vay, trả góp;
   - chi biến động: trung bình 6 tháng của phần chi không định kỳ.
   Giá đầu tư giữ nguyên trừ khi đặt giả định tăng trưởng theo loại. Dải thấp–cao lấy từ dao động thực của dòng tiền ròng các tháng đã có. Dự báo tính lúc xem, không tạo bút toán.
2. Mục tiêu (goals): chỉ số net_worth, savings_rate, max_debt (net_take_home đã có trong schema nhưng tắt cho tới giai đoạn 2b), mức, kỳ hạn. Mỗi mục tiêu hiện khoảng cách còn lại và mức cần đạt mỗi tháng từ nay tới kỳ hạn, kèm dự báo có kịp không.
3. UI:
   - ô Dự báo 31/12 trên Tổng quan theo Main.dc.html; bấm vào mở trang thành phần dự báo (mỗi tháng, mỗi thành phần, nguồn của từng số);
   - màn Mục tiêu (thêm, sửa, theo dõi);
   - ô Thực nhận trên Tổng quan để trạng thái "chưa có nguồn doanh thu" cho tới giai đoạn 2b, không hiện số 0 giả.
4. PWA theo Mobile.dc.html:
   - manifest, icon, cài được lên màn hình chính iOS và Android;
   - màn Tổng quan rút gọn: tài sản ròng, dự báo, cần xử lý;
   - nhập một khoản chi trong tối đa 3 chạm (số tiền, hạng mục gợi ý theo lần trước, ghi) từ nút + trên thanh dưới;
   - mất mạng: chỉ hiện ba con số lần tải gần nhất kèm thời điểm, không cho ghi; xoá bộ nhớ đệm này khi xác thực thất bại. Không cache dữ liệu chi tiết.

Ràng buộc: bảng mới có RLS, policy, grant cho wm_app; dự báo là hàm thuần, test được không cần DB cho phần tính, và có test tích hợp trên Postgres thật cho phần đọc dữ liệu; UI đúng DESIGN_STYLE.md.

Test bắt buộc:
- dự báo với dữ liệu tổng hợp: các thành phần cộng đúng số hiển thị; khoản định kỳ và lãi đáo hạn rơi đúng tháng; thiếu dữ liệu thì không chia cho 0, hiển thị đúng trạng thái;
- dải thấp–cao bao đúng số trung tâm, hẹp lại khi dữ liệu ổn định hơn;
- mục tiêu: khoảng cách và mức cần đạt mỗi tháng khớp tính tay, kể cả khi đã đạt hoặc đã quá hạn;
- PWA: manifest hợp lệ, service worker không cache trang chi tiết, bộ đệm bị xoá khi xác thực thất bại;
- luồng nhập nhanh tạo đúng một bút toán cân bằng, qua src/ledger/.

Điều kiện xong: test xanh, tsc không lỗi, lint sạch; theo điều kiện xong của 3b trong SPEC; kiểm trên điện thoại thật (iOS Safari và Android Chrome) phần cài đặt và nhập nhanh.

Trước khi code: trình kế hoạch và chờ mình duyệt. Cuối buổi báo: đã làm gì, kết quả test, việc mình phải làm tay.
```
