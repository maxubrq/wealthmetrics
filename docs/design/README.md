# Giao diện đã duyệt (03/12/2026)

Mỗi file `.dc.html` là một màn hình, xuất từ canvas "WealthMetrics — Giao diện v1" trên claude.ai. Đây là bản tham chiếu bố cục và token, không phải code để chạy: các file dùng runtime riêng của canvas (`support.js`, cú pháp `{{…}}`, `<sc-for>`), mở trực tiếp trên trình duyệt sẽ không hiển thị đúng. Đọc markup và inline style để lấy lưới, cỡ chữ, màu, khoảng cách; số liệu trong file là số mẫu.

| File | Màn | Khung |
| --- | --- | --- |
| `Main.dc.html` | 01 Tổng quan | 1440 × 900 |
| `Business.dc.html` | 02 Kinh doanh · Thực nhận | 1440 × 1040 |
| `Ledger.dc.html` | 03 Sổ cái · Hộp duyệt | 1440 × 1100 |
| `Accounts.dc.html` | 04 Tài khoản · Đối soát | 1440 × 1320 |
| `Mobile.dc.html` | 05 Điện thoại · Tổng quan | 390 × 844 |
| `Investments.dc.html` | 06 Đầu tư | 1440 × 1120 |
| `Budget.dc.html` | 07 Ngân sách | 1440 × 1000 |

Font: các file trỏ `/_blob/...`; trong repo là `fonts/web/cda-independence.woff2` và `fonts/web/nw-mono.woff2` (bản subset), bản gốc ở `fonts/source/`.

Token dùng trong mọi màn (khớp `DESIGN_STYLE.md` §2.1, bản tối):

- `--paper #0B0B0B`, `--ink #F2F2F2`, `--ink-2 #A3A3A3`, `--ink-3 #6B6B6B`, `--hairline #2A2A2A`, `--fill #1A1A1A`, `--signal #FF453A` (chỉ tiền ra hoặc nợ).
- Lưới desktop 12 cột, lề 48, gutter 24; thanh trên 72 px; dòng chân khung Cascadia 12.
- Phần "đang về" (chưa thành tiền) vẽ bằng gạch chéo `--ink-3`, phần "đã về" tô `--ink`.

Lệch có chủ ý so với `DESIGN_STYLE.md`: ngân sách không có mức cảnh báo vàng 80% (hệ màu không có vàng); dưới 100% chỉ hiện %, vượt 100% tô `--signal`.
