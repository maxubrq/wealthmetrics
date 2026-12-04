# WealthMetrics — Đặc tả v1

Bản gốc: tài liệu "WealthMetrics — Đặc tả v1" trên claude.ai (03/12/2026). File này là bản chép để Claude Code đọc; khi đổi nghiệp vụ, sửa file này trước rồi mới sửa code.

Giao diện đã duyệt: `docs/design/*.dc.html` (xem `docs/design/README.md`). Hệ thiết kế: `DESIGN_STYLE.md` (v2.1).

## Mục tiêu

WealthMetrics là sổ cái tài chính cá nhân chuẩn kế toán kép, trả lời ba câu hỏi trong 5 giây ngay trên trang chủ:

1. **Tài sản ròng bao nhiêu?** Tổng tài sản trừ tổng nợ, xem bằng VND hoặc USD, có thay đổi so với tháng trước.
2. **Dòng tiền ra sao?** Thu, chi, thực nhận tháng này và 12 tháng gần nhất.
3. **Cuối năm sẽ thế nào?** Dự báo tài sản ròng và thực nhận đến 31/12, kèm dải thấp–cao.

**Thực nhận** là chỉ số dẫn đường, mục tiêu **≥ $40.000/tháng, chấm theo tháng bán hàng**. Định nghĩa: tiền thật về tài khoản của chủ sau khi trừ mọi phí nền tảng, phí thanh toán, thuế khấu trừ tại nguồn, phí chuyển đổi ngoại tệ (gồm Payoneer) và thuế kinh doanh cá nhân Việt Nam phải nộp cho phần doanh thu đó.

Phạm vi v1: một người dùng, hai sổ (Cá nhân, Kinh doanh) cùng màn hình hợp nhất, tự host trên Vercel + Supabase. Mọi tích hợp bên ngoài đều là adapter cắm thêm, không chạm vào lõi.

## Nguyên tắc sổ cái

Mọi con số trên dashboard đều là truy vấn trên một bảng bút toán duy nhất; không có số nào được lưu riêng rồi tự cập nhật.

1. **Mọi thứ là tài khoản**, thuộc một trong năm loại: Tài sản, Nợ, Vốn chủ, Thu nhập, Chi phí.
2. **Mỗi giao dịch là một bút toán gồm ≥ 2 dòng (posting)**, tổng các dòng cùng một loại tiền bằng 0. Database tự chặn bút toán lệch, không dựa vào code ứng dụng. Một bút toán được chạm tài khoản của cả hai sổ (ví dụ rút tiền từ Kinh doanh về Cá nhân), nhưng phần thuộc mỗi sổ phải tự cân: tổng = 0 theo từng (sổ, loại tiền).
3. **Bút toán đã chốt là bất biến.** Sửa sai bằng bút toán đảo (reversal) rồi ghi lại. Từ giai đoạn 2a, việc chưa duyệt không nằm trong sổ cái: Hộp duyệt giữ **đề xuất** trong `proposals` (các dòng định khoản dạng jsonb, trạng thái chờ / đã duyệt / bỏ qua). Sửa là đổi đề xuất, bỏ qua là đổi trạng thái; chỉ khi duyệt mới ghi một bút toán `posted` qua `src/ledger`. Role runtime vì vậy không cần `UPDATE` hay `DELETE` trên postings.
4. **Hai mốc thời gian:** ngày nghiệp vụ (`occurred_on`, cho báo cáo) và thời điểm ghi sổ (`recorded_at`, cho kiểm toán).
5. **Tiền là số thập phân chính xác** (`numeric(28,8)`), mỗi dòng mang mã tiền tệ của chính nó. Không float, không quy đổi khi lưu.
6. **Đối soát:** mỗi tài khoản thật (ngân hàng, ví, thẻ) có các mốc "số dư theo sao kê". Lệch giữa sổ và sao kê hiện cảnh báo đỏ cho đến khi xử lý.
7. **Nguồn gốc rõ ràng:** mỗi bút toán ghi nguồn (nhập tay, import CSV, Paddle, App Store…) và khoá trùng (`idempotency_key`); import lại một file không tạo dữ liệu kép.

Ví dụ, rút 5 triệu tiền mặt từ Techcombank:

| Tài khoản | VND |
| --- | --- |
| Tài sản:Tiền mặt | +5.000.000 |
| Tài sản:Techcombank | −5.000.000 |

Đây là chuyển nội bộ, không phải chi tiêu.

## Cây tài khoản mẫu

Hai sổ dùng chung khung năm loại; tài khoản lá là nơi ghi bút toán, tài khoản cha chỉ để cộng dồn. Được thêm, đổi tên, sửa ngân hàng (`institution`, dùng để gán sao kê vào đúng tài khoản), ẩn và hiện lại. Đổi loại tiền chỉ khi tài khoản chưa có bút toán. Không ẩn tài khoản còn số dư khác 0. Không xoá tài khoản.

**Sổ Kinh doanh** (doanh thu app, chủ yếu USD)

- Tài sản
    - Phải thu: Apple · Google · Paddle (doanh thu đã ghi nhận, tiền chưa về)
    - Số dư chờ rút: Paddle balance · Payoneer (USD)
- Nợ
    - Thuế phải nộp: Thuế kinh doanh cá nhân VN (GTGT, TNCN theo doanh thu)
- Thu nhập
    - Doanh thu gộp: App Store · Google Play · Paddle (con theo từng app)
- Chi phí
    - Phí nền tảng: Apple · Google · Paddle
    - Thuế khấu trừ tại nguồn (nước ngoài giữ lại)
    - Thuế VN trên doanh thu
    - Phí chuyển tiền (Payoneer, ngân hàng) và chênh lệch tỷ giá khi rút
    - Chi phí vận hành: hạ tầng, công cụ, thiết bị, thuê ngoài, marketing
- Vốn chủ
    - Số dư đầu kỳ (dùng một lần khi khởi tạo)
    - Rút về Cá nhân

**Sổ Cá nhân**

- Tài sản
    - Tiền: Tiền mặt VND · Tiền mặt USD · Techcombank · VIB (VND, USD) · LeoBank · MoMo (mỗi tài khoản thật là một lá)
    - Tiền gửi có kỳ hạn: mỗi sổ một lá
    - Đầu tư: Chứng khoán VN · Chứng khoán quốc tế · ETF/quỹ index · Quỹ mở · Trái phiếu · Crypto · Vàng
    - Bất động sản · Xe · Tài sản khác
    - Cổ phần, ESOP
    - Cho vay: mỗi người vay một lá; Cho vay:Dự phòng (giảm trừ)
    - Bảo hiểm có giá trị hoàn lại
- Nợ
    - Thẻ tín dụng: mỗi thẻ một lá
    - Vay: mua nhà · mua xe · margin · vay cá nhân
- Thu nhập
    - Rút từ Kinh doanh · Cổ tức · Lãi tiền gửi · Lãi cho vay · Lãi trái phiếu · Cho thuê · Lương · Thu nhập khác
    - Lãi/lỗ đầu tư đã thực hiện · Lãi/lỗ tỷ giá đã thực hiện
- Chi phí: theo 10 hạng mục ngân sách; Dự phòng nợ khó đòi
- Vốn chủ
    - Số dư đầu kỳ (dùng một lần khi khởi tạo)
    - Đánh giá lại tài sản (lãi/lỗ chưa thực hiện của tài sản nhập tay)
    - Chuyển đổi tiền tệ (tài khoản trung gian)

Hợp nhất: cặp "Vốn chủ:Rút về Cá nhân" (Kinh doanh) và "Thu nhập:Rút từ Kinh doanh" (Cá nhân) triệt tiêu nhau, tiền không bị đếm hai lần.

## Mô hình dữ liệu

Bốn bảng lõi (`books`, `accounts`, `transactions`, `postings`) đủ để trả lời câu hỏi tài sản ròng; các bảng còn lại thêm dần theo lộ trình. Tiền tố bảng `wm_`, Drizzle quản lý migration.

| Bảng | Giữ gì | Cột chính |
| --- | --- | --- |
| `books` | Sổ Cá nhân, Kinh doanh | name, base_currency |
| `accounts` | Cây tài khoản | book_id, parent_id, type (asset/liability/equity/income/expense), subtype (bank, card, cash, receivable, investment, property, loan…), currency, institution, opened_on, closed_on |
| `transactions` | Phần đầu bút toán | book_id, occurred_on, recorded_at, status (draft/posted), description, payee, source, idempotency_key, reverses_id |
| `postings` | Các dòng của bút toán | transaction_id, account_id, amount `numeric(28,8)`, commodity, cost_amount + cost_commodity (khi mua tài sản), lot_id, category_id, memo |
| `commodities` | VND, USD, mã CK, ccq, trái phiếu, coin, vàng | code, kind (fiat/stock/etf/fund/bond/crypto/metal/other), decimals; với bond thêm face_value, coupon_rate, coupon_freq, issued_on, matures_on, issuer |
| `prices` | Giá và tỷ giá theo ngày | commodity, quote, on_date, price, source (manual/provider), fetched_at |
| `lots` | Lô mua đầu tư | account_id, commodity, acquired_on, quantity, unit_cost, remaining |
| `loans` | Điều khoản cho vay | account_id, counterparty, principal, rate, schedule, due_on, collateral, note, attachments |
| `balance_assertions` | Số dư theo sao kê | account_id, on_date, amount, commodity |
| `budgets` | Ngân sách | account_id (một trong 10 tài khoản Chi phí của sổ Cá nhân), month, limit, currency. Hạng mục chính là tài khoản chi phí, không có bảng `categories` riêng |
| `recurring_rules` | Khoản định kỳ | name, account_id (tài khoản trả/nhận), counter_account_id, amount (có dấu, phía account_id), commodity, freq (weekly/monthly/yearly), interval, start_on, end_on, next_on, auto_post, enabled. Mẫu hai dòng; khoản nhiều dòng (gốc + lãi) để sau |
| `goals` | Mục tiêu | metric (net_take_home, net_worth, savings_rate…), target, currency, period |
| `tax_rules` | Thuế suất có hiệu lực theo ngày | jurisdiction, activity, rate_vat, rate_pit, threshold, effective_from, effective_to |
| `imports` | Nhật ký mỗi lần tải file (chỉ ghi thêm) | source, account_id, file_name, file_sha256, period_from/to, closing_balance, rows_total, rows_new |
| `raw_events` | Hộp thư tích hợp (chỉ ghi thêm) | import_id, source, external_id, account_id, occurred_on, amount (có dấu, phía tài khoản, đã gồm phí), commodity, description, fee, balance_after, pair_with (null = mọi tài khoản · 'none' = không bao giờ ghép · 'institution:X' = chỉ tài khoản ở X), payload jsonb, received_at |
| `proposals` | Đề xuất trong Hộp duyệt | kind (single/transfer/recurring), status (pending/approved/skipped/merged), book_id, occurred_on, description, postings jsonb (mỗi dòng có role event/fee/counter/clearing), match_rule_id, recurring_rule_id + due_on (unique), transaction_id khi đã duyệt, merged_into, hint. Đã quyết thì không đổi nữa |
| `proposal_events` | Dòng sao kê nào đứng sau đề xuất nào | proposal_id, raw_event_id, active; mỗi dòng sao kê thuộc tối đa một đề xuất còn hiệu lực |
| `match_rules` | Quy tắc tự gán | pattern, kind (contains: không dấu, không phân biệt hoa thường, bỏ qua dấu câu; regex: trên chữ không dấu), phạm vi (source, account_id, sign), counter_account_id, priority (nhỏ chạy trước, hoà thì quy tắc cũ hơn), auto_approve, enabled |
| `audit_log` | Ai đổi gì, lúc nào | table, row_id, action, before, after, at |

Ràng buộc nằm trong Postgres, không trong code:

- Constraint trigger `DEFERRABLE INITIALLY DEFERRED`: mỗi bút toán `posted` có ≥ 2 dòng và `sum(amount) = 0` theo từng (sổ của tài khoản, `commodity`) khi commit.
- Trigger chặn `UPDATE`/`DELETE` trên `postings` của bút toán đã `posted`.
- `unique (source, idempotency_key)` trên `transactions`, `unique (source, external_id)` trên `raw_events`.
- Posting vào tài khoản có `currency` cố định thì phải cùng commodity.

Số dư = `sum(amount)` theo account và commodity đến một ngày. Khi dữ liệu lớn thêm materialized view số dư theo ngày; bảng gốc vẫn là nguồn sự thật.

## Đa tiền tệ và tỷ giá

Cron Vercel chạy hằng ngày ghi tỷ giá USD/VND vào `prices`; sửa tay được, bản tay thắng bản tự động.

| Loại | Lấy ở đâu | Dùng để |
| --- | --- | --- |
| Tỷ giá giao dịch thật | Chính giao dịch đổi tiền trên sao kê | Ghi sổ, lãi/lỗ tỷ giá đã thực hiện |
| Tỷ giá tham chiếu hằng ngày | Tỷ giá công bố của Vietcombank; dự phòng là một API quốc tế có VND | Quy đổi khi xem, đánh giá lại số dư ngoại tệ |
| Tỷ giá lúc xuất báo cáo | Tham chiếu mới nhất tại ngày xuất, ghi rõ trên báo cáo | Báo cáo hai đồng VND và USD |

Đổi tiền ghi qua "Vốn chủ:Chuyển đổi tiền tệ" để mỗi loại tiền tự cân bằng (ví dụ tỷ giá giả định):

| Tài khoản | USD | VND |
| --- | --- | --- |
| Techcombank USD | −1.000 | |
| Chuyển đổi tiền tệ | +1.000 | −25.400.000 |
| Techcombank VND | | +25.400.000 |

Dashboard tách "Biến động tỷ giá" thành dòng riêng để thu chi và thực nhận không bị méo.

## Đầu tư và cập nhật giá

Giá vốn tách "để dành thêm" khỏi "giá tăng". Lãi chưa thực hiện làm tăng tài sản ròng nhưng không phải thu nhập; lãi đã thực hiện (khi bán) vào Thu nhập.

App giữ từng lô mua trong `lots`. Mặc định giá vốn bình quân gia quyền (khớp cách CTCK VN hiển thị), đổi được sang FIFO theo tài khoản. Phí giao dịch và thuế bán CK là dòng riêng.

Mỗi loại tài sản có adapter giá và chu kỳ riêng, mặc định **hàng tuần**; giá nhập tay thắng giá tự động cùng ngày. Lỗi adapter thì báo và giữ giá cũ.

| Loại | Nguồn tự động | Ghi chú |
| --- | --- | --- |
| Crypto | API giá công khai (ví dụ CoinGecko) | |
| Chứng khoán quốc tế | API giá cổ phiếu | |
| Chứng khoán VN, ETF niêm yết | Nguồn công khai không chính thức | Có thể hỏng; giữ giá cũ khi lỗi |
| Quỹ mở | NAV/ccq công ty quỹ công bố | Ghi phí mua, phí bán theo thời gian nắm giữ |
| Trái phiếu | Không niêm yết: mệnh giá/giá mua + lãi dồn tích; có giá giao dịch thì dùng | Lãi dồn tích hằng ngày vào "Phải thu lãi", là thu nhập |
| Vàng | Bảng giá SJC/PNJ | |
| BĐS, xe, cổ phần riêng | Nhập tay | Đánh giá lại khi muốn; xe có thể khấu hao đều |

Giá đổi không tạo bút toán; giá trị = số lượng × giá mới nhất, tính lúc xem. Chỉ tài sản nhập tay ghi bút toán đánh giá lại vào "Vốn chủ:Đánh giá lại tài sản". Trái phiếu sinh sẵn khoản định kỳ cho mỗi kỳ trả lãi và ngày đáo hạn.

**Cho vay** là tài sản, không phải chi tiêu:

| Sự kiện | Bút toán | Ảnh hưởng |
| --- | --- | --- |
| Giải ngân | Cho vay:[Người vay] + / Ngân hàng − | Tài sản ròng không đổi |
| Đến kỳ trả | Bản nháp trong Hộp duyệt theo lịch | Ghép khi tiền về |
| Thu gốc và lãi | Ngân hàng + / Cho vay − (gốc) / Thu nhập:Lãi cho vay − (lãi) | Lãi là thu nhập |
| Trễ hạn | Không bút toán; trạng thái "Trễ n ngày" | Cảnh báo trên Tổng quan |
| Nghi khó đòi | Chi phí:Dự phòng nợ khó đòi + / Cho vay:Dự phòng − | Hoàn nhập khi thu được |
| Xoá nợ | Cho vay:Dự phòng + / Cho vay:[Người vay] − | Khoản vay đóng |

Lãi cho vay của cá nhân có thể chịu thuế TNCN (thu nhập từ đầu tư vốn); mức cụ thể đưa vào `tax_rules`.

## Thực nhận

Đo ở hai thời điểm vì nền tảng trả trễ: **thực nhận đã về** và **thực nhận đang về** (đã bán, chưa trả). Mục tiêu $40.000 so với tổng hai số theo tháng bán hàng.

1. **Doanh thu gộp** theo app, theo nền tảng.
2. − Thuế tiêu thụ nền tảng thu hộ (VAT/sales tax).
3. − Phí nền tảng: Apple/Google, Paddle.
4. − Hoàn tiền, chargeback.
5. − Thuế khấu trừ tại nguồn nước ngoài, nếu có.
6. = **Tiền nền tảng trả** (khớp báo cáo thanh toán).
7. − Phí Payoneer, phí ngân hàng nhận tiền quốc tế, chênh lệch tỷ giá.
8. − **Thuế kinh doanh cá nhân VN** trên doanh thu, trích trước vào "Nợ:Thuế phải nộp" mỗi khi tiền về.
9. − Chi phí vận hành kinh doanh.
10. = **Thực nhận.**

Thuế suất và ngưỡng không viết cứng; nằm trong `tax_rules` có ngày hiệu lực.

Bảng trạng thái theo tháng bán: Doanh thu gộp · Nền tảng trả · Đã về · Còn phải thu · Thuế VN đã trích · Thực nhận · So với 40.000 · Trạng thái (Đang bán · Chờ trả · Đã về đủ · Lệch cần xem). Xuất được doanh thu theo tháng/quý/năm, theo nguồn, kèm thuế đã trích và đã nộp, bằng VND theo tỷ giá trên từng giao dịch.

## Kiến trúc tích hợp

adapter → hộp thư `raw_events` (chỉ ghi thêm) → chuẩn hoá + `match_rules` (đề xuất bút toán nháp) → Hộp duyệt → sổ cái. Nhập tay đi thẳng vào sổ cái. Thêm nguồn mới = thêm một adapter.

| Nguồn | Cách lấy | Tần suất | Ghi thành |
| --- | --- | --- | --- |
| App Store Connect | Sales & Trends (ngày) + Finance reports (tháng tài chính Apple), khoá `.p8` | Hằng ngày | Doanh thu + phí → Phải thu Apple; thanh toán → tất toán Phải thu |
| Google Play | Báo cáo earnings trong bucket GCS, service account | Hằng ngày | Như Apple |
| Paddle | API transactions + payouts; sau này webhook | Hằng ngày | Doanh thu, phí, thuế thu hộ → Paddle balance → payout |
| Payoneer | Import sao kê CSV; API nếu được cấp | Theo kỳ | Chuyển nội bộ + dòng phí |
| Techcombank, VIB, LeoBank | Import sao kê; sau này webhook/email | Khi tải lên | Ghép hoặc tạo mới |
| MoMo | Import lịch sử (.xlsx/.csv) | Khi tải lên | Chỉ ví chính; Túi Thần Tài không vào sổ (chủ sổ chọn). Dòng trả bằng nguồn liên kết (số dư ví không đổi) tách thành nạp từ nguồn liên kết + chi |
| Giá, tỷ giá | Adapter giá | Ngày / tuần | Bảng `prices` |

Ghép giao dịch: tiền về khớp kỳ thanh toán (cùng số tiền, ngày gần nhau) được ghép thành một bút toán tất toán Phải thu, không tạo thu nhập thứ hai.

`external_id` của dòng sao kê: mã tham chiếu của ngân hàng; nguồn không có mã thì `sha256(tài khoản | ngày | số tiền | mô tả | số dư sau giao dịch)` kèm thứ tự trong các dòng trùng y hệt cùng ngày. Import lại cùng file không tạo bản ghi mới.

Thứ tự xử lý một dòng sao kê mới: (1) gắn vào đề xuất còn hiệu lực đã có dòng ở tài khoản này, cùng số tiền, ngày lệch ≤ 3 (khoản định kỳ, hoặc nửa kia của chuyển nội bộ mà quy tắc đã gán); (2) ghép chuyển nội bộ; (3) `match_rules`; (4) để trống tài khoản đối ứng chờ gán tay. Ghép chuyển nội bộ chỉ khi cả hai dòng chưa được gán sang tài khoản khác; dòng nửa kia đã duyệt riêng thì không tự ghép mà gắn cờ để người duyệt đảo bút toán cũ. Đề xuất chuyển nội bộ không bao giờ tự duyệt. Phí rút nằm trong cột phí của dòng gốc, ghi vào `Chi phí:Phí chuyển tiền:<ngân hàng>` của sổ chứa dòng đó (không có thì `Chi phí:Khác`). Định dạng "CSV chuẩn" của app (ngay, so_tien hoặc ghi_no/ghi_co, mo_ta, ma_gd, so_du, phi) dùng cho test và cho sao kê chưa có parser riêng. Parser có sẵn: Techcombank sổ phụ, VIB giao dịch tài khoản, VIB sao kê thẻ tín dụng (ghi theo ngày hạch toán, dư nợ là số âm trong sổ); mỗi parser đọc file .xlsx gốc và bản .csv xuất từ cùng trang tính, hai bản cho cùng external_id nên không trùng; màn Import tự nhận dạng. Mỗi parser kiểm số dư đầu kỳ + các dòng = số dư cuối kỳ (và số dư chạy từng dòng nếu có) trước khi ghi gì. Dòng có ngày ≤ ngày số dư đầu kỳ của tài khoản đã nằm trong số dư đó: vẫn lưu vào `raw_events` nhưng không tạo đề xuất, để không tính hai lần.

Chuyển nội bộ: hai dòng ở hai tài khoản của mình, cùng loại tiền, ngược dấu, số tiền bằng nhau (hoặc lệch đúng bằng phí ghi trên dòng gốc), ngày cách nhau tối đa 3 ngày, và `pair_with` của mỗi dòng cho phép tài khoản bên kia (parser đặt khi sao kê nói rõ đối tác, ví dụ MoMo "Thanh toán…"/"Nhận từ <người>" là 'none', "Nạp tiền vào ví từ Techcombank" là 'institution:techcom'), được ghép thành MỘT bút toán chuyển, không phụ thuộc thứ tự import. Chuyển giữa hai sổ ghi đủ để mỗi sổ tự cân, ví dụ rút Payoneer về VIB USD: sổ Kinh doanh Payoneer − / Vốn chủ:Rút về Cá nhân + / Phí chuyển tiền:Payoneer +; sổ Cá nhân VIB USD + / Thu nhập:Rút từ Kinh doanh −.

## Ngân sách, định kỳ, dự báo, mục tiêu

**Ngân sách** 10 hạng mục: Nhà ở và tiện ích · Ăn uống · Đi lại · Sức khoẻ và bảo hiểm · Gia đình và giáo dục · Mua sắm cá nhân · Giải trí và du lịch · Subscription và dịch vụ số · Quà tặng và từ thiện · Khác. Vượt 100% hiện đỏ. Thuế, trả gốc nợ và chuyển nội bộ không nằm trong ngân sách; lãi vay thì có. Đã chi = tổng posting đã ghi vào 10 tài khoản này (gồm tài khoản con) trong tháng, quy ra VND theo tỷ giá; thuế, gốc nợ, chuyển nội bộ không bao giờ ghi vào các tài khoản đó nên tự nhiên bị loại. Lãi vay ghi vào hạng mục của khoản vay (mặc định Khác).

**Khoản định kỳ** khai một lần với mẫu bút toán và lịch lặp; đến hạn tạo đề xuất trong Hộp duyệt, giao dịch nhập vào khớp (cùng tài khoản, cùng số tiền, ngày trong ±3 ngày so với hạn) thì gắn vào đề xuất đó, không tạo đề xuất thứ hai.

**Dự báo 31/12** cho mỗi tháng còn lại: thực nhận dự kiến (trung bình 3 tháng × tốc độ tăng trung vị 6 tháng) + khoản định kỳ và khoản lớn đã biết + chi biến động (trung bình 6 tháng). Giá đầu tư giữ nguyên trừ khi đặt giả định. Dải thấp–cao từ dao động thực 6 tháng. Bấm vào thấy đủ thành phần.

**Mục tiêu** (`goals`): chỉ số, mức, kỳ hạn. Đầu tiên: thực nhận ≥ $40.000/tháng.

## Dashboard 5 giây

| Ô | Số lớn | Dòng phụ | Bấm vào |
| --- | --- | --- | --- |
| Tài sản ròng | Tổng tài sản − tổng nợ | Thay đổi so với cuối tháng trước: để dành · giá · tỷ giá | Bảng cân đối |
| Thực nhận tháng này | Đã về + đang về, so với $40.000 | Thanh tiến độ hai màu; thu, chi, ròng | Màn Kinh doanh |
| Dự báo 31/12 | Tài sản ròng dự kiến | Dải thấp–cao | Thành phần dự báo |

Dải cảnh báo chỉ hiện khi có việc: chờ duyệt, lệch sao kê, thẻ đến hạn, ngân sách vượt, giá cũ, tích hợp lỗi, khoản vay trễ.

Màn: Tổng quan · Kinh doanh · Sổ cái + Hộp duyệt · Tài khoản + Đối soát · Đầu tư · Ngân sách · Báo cáo. PWA điện thoại ưu tiên xem ba ô và nhập một khoản chi dưới 10 giây.

## Kỹ thuật

Stack: Next.js 16, Drizzle, postgres.js (Supabase transaction pooler), Vercel, Basic Auth bằng biến môi trường; dựng mới từ đầu trong repo này:

1. **TypeScript strict.** Kiểu `Money { amount: Decimal; commodity: string }`.
2. **Không dùng `Number` cho tiền.** `numeric` về dạng chuỗi, tính bằng decimal.js; cộng dồn lớn để Postgres làm.
3. **Logic sổ cái trong `src/ledger/`.** UI, adapter, cron chỉ gọi module này.
4. **Test bất biến trên Postgres thật**, không mock DB.
5. **Cron Vercel:** tỷ giá hằng ngày, tích hợp hằng ngày, giá tài sản hằng tuần, nháp định kỳ hằng ngày.

Bảo mật: Basic Auth trong proxy của Next 16, so sánh thời gian hằng, chặn tạm IP khi sai nhiều; cron dùng `CRON_SECRET`; webhook ngoài Basic Auth nhưng bắt buộc xác thực chữ ký; tắt Data API của Supabase và bật `FORCE ROW LEVEL SECURITY` trên mọi bảng `wm_`; hai role Postgres: `wm_owner` (sở hữu bảng, chỉ chạy migration, không lên Vercel) và `wm_app` (runtime, DML tối thiểu, không thể tắt trigger hay xoá audit); khoá API trong biến môi trường; backup `pg_dump` + CSV hằng tuần. postgres.js qua pooler cần `prepare: false`.

## Lộ trình

1. **Lõi sổ cái.** TypeScript, schema + trigger, cây tài khoản, nhập bút toán tay, bút toán đảo, số dư đầu kỳ, đối soát, ô Tài sản ròng, Basic Auth. Bảng `prices` có từ giai đoạn này nhưng chỉ chứa tỷ giá USD/VND nhập tay (để quy đổi ô Tài sản ròng); cron tỷ giá thuộc giai đoạn 3.
    - Xong khi: số dư mọi tài khoản thật khớp sao kê cùng ngày; test bất biến xanh.
1b. **Gia cố trước khi có dữ liệu thật.** Tách role `wm_owner` / `wm_app`, `FORCE ROW LEVEL SECURITY`, policy cho `wm_app`; job sao lưu `pg_dump` hằng tuần; deploy lên Supabase + Vercel.
    - Xong khi: test kết nối bằng `wm_app` chứng minh không tắt được trigger, không sửa/xoá được bút toán đã ghi hay audit; một bản sao lưu đã được khôi phục thử thành công vào DB trống.
2a. **Dòng tiền cá nhân.** `raw_events`, import sao kê (Techcombank, VIB, LeoBank, MoMo, Payoneer), Hộp duyệt, `match_rules`, ghép giao dịch, ngân sách, khoản định kỳ.
    - Xong khi: một tháng sao kê thật của mọi tài khoản đi qua Hộp duyệt, số dư cuối tháng khớp sao kê từng tài khoản; import lại cùng file không tạo bản ghi mới.
2b. **Thực nhận.** Adapter Paddle, App Store Connect, Google Play, `tax_rules`, màn Kinh doanh, ô Thực nhận, route cron có `CRON_SECRET`.
    - Xong khi: một tháng trọn vẹn có thực nhận khớp báo cáo thanh toán của cả ba nền tảng và sao kê, lệch dưới 1 USD.
3. **Đầu tư, cho vay, dự báo, mục tiêu.** Lô và giá vốn, quỹ, trái phiếu, `loans`, adapter giá, tỷ giá tự động, dự báo 31/12, `goals`, PWA.
    - Xong khi: thay đổi tài sản ròng giữa hai tháng tách đủ ba phần (để dành, giá, tỷ giá) và cộng lại đúng tổng.
4. **Thuế và tự động hoá ngân hàng.** Báo cáo khai/quyết toán thuế, xuất PDF/CSV hai đồng tiền, adapter biến động số dư.
    - Xong khi: nhập tay dưới 2 phút/ngày và bộ số liệu khai thuế xuất ra không cần chỉnh tay.

Cần xác nhận trước giai đoạn 2a/2b:

- [ ] Mức thuế và ngưỡng hiện hành cho cá nhân kinh doanh bán phần mềm/app ra nước ngoài, kỳ khai
- [ ] Apple, Google, Paddle trả tiền về đâu (Payoneer?), USD hay VND
- [ ] Định dạng sao kê xuất được của Techcombank, VIB, LeoBank, MoMo, Payoneer
