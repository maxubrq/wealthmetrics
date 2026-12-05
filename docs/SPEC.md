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

Hai sổ dùng chung khung năm loại; tài khoản lá là nơi ghi bút toán, tài khoản cha chỉ để cộng dồn. Được thêm, đổi tên, sửa ngân hàng (`institution`, dùng để gán sao kê vào đúng tài khoản), ẩn và hiện lại. Đổi loại tiền chỉ khi tài khoản chưa có bút toán. Không ẩn tài khoản còn số dư khác 0. Xoá chỉ cho tài khoản lá thuộc Tài sản hoặc Nợ chưa từng có bút toán (kể cả bút toán đã đảo) và không gắn với gì (sổ tiết kiệm, khoản vay, lô đầu tư, quy tắc, khoản định kỳ, sao kê, số dư sao kê, ngân sách, đề xuất trong Hộp duyệt), không phải Cho vay:Dự phòng (chốt 05/12/2026). Xoá là đánh dấu `removed_at`, không xoá dòng trong database (role chạy app không có quyền DELETE): tài khoản biến khỏi mọi màn hình và danh sách, thông tin ngân hàng bị xoá để sao kê không gán nhầm, database từ chối mọi posting mới vào nó. Thêm lại tài khoản cùng tên dưới cùng nhóm thì dùng lại dòng đó. Tài khoản đã có bút toán chỉ ẩn được.

**Thêm theo nhu cầu** (chốt 05/12/2026). Màn Tài khoản có một nút "+ Thêm", hỏi trước "thêm gì", rồi mở đúng form cho loại đó:

- Tài khoản ngân hàng, ví, tiền mặt: lá dưới Tài sản:Tiền; tên, ngân hàng, loại (ngân hàng/ví/tiền mặt), loại tiền, số dư hiện có.
- Sổ tiết kiệm có kỳ hạn: form mở sổ (lãi suất, kỳ hạn, cách trả lãi, tái tục).
- Chứng chỉ tiền gửi giữ tới hạn: cùng form và cùng cơ chế với sổ tiết kiệm có kỳ hạn (lãi dồn tích, đáo hạn, rút trước hạn), chỉ khác nhãn và gợi ý tên.
- Trái phiếu, chứng chỉ tiền gửi chuyển nhượng: form khai mã (mã, tên, tổ chức phát hành, mệnh giá, lãi coupon %/năm, số lần trả lãi mỗi năm 1/2/4/12, ngày phát hành, ngày đáo hạn, cơ sở tính ngày, đồng yết giá) và lệnh mua đầu tiên (tài khoản đầu tư, số lượng, giá mua, phí, lãi dồn tích trả cho bên bán nếu mua giữa kỳ, ngày mua, tiền từ đâu hoặc mua từ trước), cùng một giao dịch. Mã đã có thì không khai lại; mua thêm và bán ở màn Đầu tư.
- Khoản gửi rút linh hoạt: form mở sổ chế độ nhập lãi tay, chỉ hỏi tên, ngân hàng, số tiền, ngày gửi, tiền từ đâu.
- Thẻ tín dụng: lá dưới Nợ:Thẻ tín dụng; tên, ngân hàng, loại tiền, hạn mức (tuỳ chọn), dư nợ hiện tại. Hạn mức lưu ở `accounts.credit_limit` (≥ 0, cùng loại tiền với thẻ), sửa được sau; màn Tài khoản hiện hạn mức và phần còn được chi = hạn mức − dư nợ (âm thì đỏ).
- Khoản vay nợ: lá dưới Nợ:Vay; tên, loại tiền, dư nợ hiện tại.
- Khoản cho vay: form cho vay; lịch trả chọn một lần cuối kỳ, gốc đều, niên kim, hoặc lịch riêng (nhập từng kỳ: ngày, gốc, lãi; tổng gốc phải bằng số cho vay).
- Đầu tư: chuyển sang màn Đầu tư.
- Tài sản khác (nhà, xe, cổ phần, bảo hiểm…): lá dưới nhóm chọn; tên, loại tiền, giá trị hiện tại, mất giá %/năm (tuỳ chọn, xem "Mất giá ước tính").
- Tài khoản khác: form chung (chọn nhóm cha), dùng cho sổ Kinh doanh và các trường hợp còn lại.

Số dư hiện có hoặc dư nợ hiện tại (nhập số dương, để trống nếu bằng 0) ghi như số dư đầu kỳ tại ngày chọn (mặc định hôm nay), cùng giao dịch với việc tạo tài khoản. Nhóm Tài sản:Tiền gửi có kỳ hạn, Tài sản:Phải thu lãi và Tài sản:Cho vay chỉ nhận lá do form riêng tạo (mở sổ, cho vay, trái phiếu): form thêm tài khoản thường từ chối và chỉ sang form đúng, vì lá tạo tay không có kỳ hạn, lãi suất, lịch thu nên không tự ghi lãi và dự báo không biết tới.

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
    - Phải thu lãi: mỗi sổ tiết kiệm, mỗi trái phiếu một lá (tạo tự động, giữ lãi dồn tích đã ghi sổ)
    - Đầu tư: Chứng khoán VN · Chứng khoán quốc tế · ETF/quỹ index · Quỹ mở · Trái phiếu · Crypto · Vàng (thêm lá cùng cấp cho từng công ty chứng khoán nếu cần)
    - Bất động sản · Xe · Tài sản khác
    - Cổ phần, ESOP
    - Cho vay: mỗi người vay một lá; Cho vay:Dự phòng (giảm trừ)
    - Bảo hiểm có giá trị hoàn lại
- Nợ
    - Thẻ tín dụng: mỗi thẻ một lá
    - Vay: mua nhà · mua xe · margin · vay cá nhân
- Thu nhập
    - Rút từ Kinh doanh · Cổ tức · Lãi tiền gửi · Lãi cho vay · Lãi trái phiếu · Cho thuê · Lương · Thu nhập khác
    - Lãi/lỗ đầu tư đã thực hiện · Lãi/lỗ tỷ giá đã thực hiện · Hoàn nhập dự phòng
- Chi phí: theo 10 hạng mục ngân sách; ngoài ngân sách: Dự phòng nợ khó đòi · Phí và thuế đầu tư (Phí giao dịch · Thuế bán chứng khoán)
- Vốn chủ
    - Số dư đầu kỳ (dùng một lần khi khởi tạo)
    - Đánh giá lại tài sản (lãi/lỗ chưa thực hiện của tài sản nhập tay)
    - Chuyển đổi tiền tệ (tài khoản trung gian)
    - Trung gian mua bán tài sản (để mỗi loại hàng tự cân khi mua/bán; số dư = các vị thế đang mở theo giá vốn)

Hợp nhất: cặp "Vốn chủ:Rút về Cá nhân" (Kinh doanh) và "Thu nhập:Rút từ Kinh doanh" (Cá nhân) triệt tiêu nhau, tiền không bị đếm hai lần.

## Mô hình dữ liệu

Bốn bảng lõi (`books`, `accounts`, `transactions`, `postings`) đủ để trả lời câu hỏi tài sản ròng; các bảng còn lại thêm dần theo lộ trình. Tiền tố bảng `wm_`, Drizzle quản lý migration.

| Bảng | Giữ gì | Cột chính |
| --- | --- | --- |
| `books` | Sổ Cá nhân, Kinh doanh | name, base_currency |
| `accounts` | Cây tài khoản | book_id, parent_id, type (asset/liability/equity/income/expense), subtype (bank, card, cash, receivable, investment, property, loan…), currency, institution, opened_on, closed_on, cost_method (avg/fifo, cho tài khoản đầu tư; mặc định avg), credit_limit (hạn mức thẻ tín dụng, tuỳ chọn), removed_at (đã xoá, chỉ tài khoản chưa dùng), depreciation_rate (mất giá mỗi năm, phân số 0 < r < 1, chỉ tài sản nhập tay), depreciation_since (ngày bắt đầu tính mất giá) |
| `transactions` | Phần đầu bút toán | book_id, occurred_on, recorded_at, status (draft/posted), description, payee, source, idempotency_key, reverses_id |
| `postings` | Các dòng của bút toán | transaction_id, account_id, amount `numeric(28,8)`, commodity, cost_amount + cost_commodity (khi mua tài sản), lot_id, category_id, memo |
| `commodities` | VND, USD, mã CK, ccq, trái phiếu, coin, vàng | code, kind (fiat/stock/etf/fund/bond/crypto/metal/other), decimals, quote (đồng yết giá; trống với fiat), unit, price_provider + provider_symbol; với bond thêm face_value, coupon_rate, coupon_freq, issued_on, matures_on, issuer, day_count |
| `prices` | Giá và tỷ giá theo ngày | commodity, quote, on_date, price, source (manual/provider/trade), fetched_at. Cùng ngày: manual > provider > trade |
| `price_fetches` | Nhật ký adapter giá (chỉ ghi thêm) | provider, commodity, ok, rows, error, at |
| `lots` | Lô mua đầu tư (chỉ ghi thêm) | account_id, commodity, acquired_on, quantity, unit_cost (gồm phí mua), trade_price, cost_commodity, transaction_id |
| `lot_disposals` | Phần lô đã bán (chỉ ghi thêm) | lot_id, transaction_id, quantity, cost. Phần còn lại của lô = quantity − tổng đã bán (không tính bút toán đã đảo); không lưu cột remaining |
| `deposits` | Điều khoản sổ tiết kiệm | account_id, receivable_account_id, payout_account_id, principal, currency, rate, day_count, opened_on, matures_on, interest_mode (at_maturity/periodic/manual; manual: matures_on được trống, rollover = none), period_months, rollover (none/principal/principal_interest), early_rate, previous_id, closed_on, close_kind |
| `loans` | Điều khoản cho vay | account_id, counterparty, principal, currency, rate, day_count, disbursed_on, repayment (bullet/equal_principal/annuity/custom), collateral, note, attachments, closed_on |
| `loan_installments` | Lịch trả (chỉ ghi thêm) | loan_id, version, seq, due_on, principal, interest; lập lại lịch = version mới, version lớn nhất là lịch đang dùng |
| `balance_assertions` | Số dư theo sao kê | account_id, on_date, amount, commodity |
| `budgets` | Ngân sách | account_id (một trong 10 tài khoản Chi phí của sổ Cá nhân), month, limit, currency. Hạng mục chính là tài khoản chi phí, không có bảng `categories` riêng |
| `recurring_rules` | Khoản định kỳ | name, account_id (tài khoản trả/nhận), counter_account_id, amount (có dấu, phía account_id), commodity, freq (weekly/monthly/yearly), interval, start_on, end_on, next_on, auto_post, enabled. Mẫu hai dòng; khoản nhiều dòng (gốc + lãi) để sau |
| `goals` | Mục tiêu | metric (net_take_home, net_worth, savings_rate…), target, currency, period |
| `tax_rules` | Thuế có hiệu lực theo ngày, theo dải doanh thu năm | jurisdiction, activity, revenue_min, revenue_max (VND/năm), pit_method (exempt/revenue_pct/profit), rate_pit, vat_treatment (exempt/zero/pct), rate_vat, filing_period (quarter/month), settlement_deadline, legal_basis, effective_from, effective_to |
| `imports` | Nhật ký mỗi lần tải file (chỉ ghi thêm) | source, account_id, file_name, file_sha256, period_from/to, closing_balance, rows_total, rows_new |
| `raw_events` | Hộp thư tích hợp (chỉ ghi thêm) | import_id, source, external_id, account_id, occurred_on, amount (có dấu, phía tài khoản, đã gồm phí), commodity, description, fee, balance_after, pair_with (null = mọi tài khoản · 'none' = không bao giờ ghép · 'institution:X' = chỉ tài khoản ở X), payload jsonb, received_at |
| `proposals` | Đề xuất trong Hộp duyệt | kind (single/transfer/recurring/schedule; schedule = kỳ trả lãi, đáo hạn, kỳ thu nợ, khoá `schedule_key` unique), status (pending/approved/skipped/merged), book_id, occurred_on, description, postings jsonb (mỗi dòng có role event/fee/counter/clearing), match_rule_id, recurring_rule_id + due_on (unique), transaction_id khi đã duyệt, merged_into, hint. Đã quyết thì không đổi nữa |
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
| Tỷ giá tham chiếu hằng ngày | Vietcombank, giá **mua chuyển khoản** (số VND thật nhận được khi bán USD); dự phòng là một API quốc tế có VND | Quy đổi khi xem, đánh giá lại số dư ngoại tệ |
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
| Tỷ giá USD/VND | Vietcombank (mua chuyển khoản); dự phòng open.er-api.com | Hằng ngày |
| Crypto | CoinGecko | Giá USD |
| Chứng khoán quốc tế | Yahoo (chart, không chính thức), dự phòng Stooq; Alpha Vantage nếu có `ALPHA_VANTAGE_KEY` | Giá USD |
| Chứng khoán VN, ETF niêm yết | VPS, dự phòng VNDirect rồi TCBS (đều không chính thức) | Có thể hỏng; giữ giá cũ khi lỗi |
| Quỹ mở | NAV/ccq qua Fmarket (không chính thức) | Ghi phí mua, phí bán theo thời gian nắm giữ |
| Trái phiếu | Không niêm yết: giá giao dịch gần nhất, không có thì giá vốn | Lãi dồn tích vào "Phải thu lãi", là thu nhập |
| Vàng | SJC, dự phòng PNJ (có cả vàng miếng SJC), **giá mua vào** | Giá theo lượng; mã có `unit` = chỉ thì theo chỉ |
| BĐS, xe, cổ phần riêng | Nhập tay | Đánh giá lại khi muốn; có thể đặt mất giá %/năm (xem dưới) |

Nguồn được chọn theo `price_provider` của từng mã (vn-stock, intl-stock, fund, gold, crypto; trống = chỉ nhập tay; trái phiếu mặc định trống), `provider_symbol` là mã bên nguồn (mặc định chính mã đó; crypto là id CoinGecko như `bitcoin`). Mỗi nhóm thử lần lượt các nguồn trong bảng, nguồn đầu tiên trả giá hợp lệ thì dừng. Adapter chỉ chạy trong cron (`/api/cron/prices`, hằng ngày, `CRON_SECRET`) hoặc khi bấm "Cập nhật giá"; trang chỉ đọc database nên nguồn lỗi không làm hỏng trang. Tỷ giá lấy mỗi ngày; loại "hằng tuần" chạy khi lần thành công gần nhất đã quá 7 ngày, nên lần lỗi được thử lại hôm sau. Mỗi lần chạy ghi một dòng `price_fetches`. Không có giá cho một ngày thì dùng giá gần nhất trước đó và gắn cờ **giá cũ**; dải cảnh báo hiện "giá cũ n ngày" khi tỷ giá cũ quá 3 ngày, giá khác cũ quá 10 ngày. Không có giá nào thì dùng giá `trade` (giá khớp của chính lệnh mua/bán) rồi đến giá vốn bình quân.

Giá đổi không tạo bút toán; giá trị = số lượng × giá mới nhất, tính lúc xem. Giá của mỗi loại hàng yết bằng đồng `quote` của nó (FPT bằng VND, AAPL bằng USD); quy ra đồng báo cáo qua tỷ giá, nên AAPL → USD → VND. Chỉ tài sản nhập tay ghi bút toán đánh giá lại vào "Vốn chủ:Đánh giá lại tài sản" (nguồn `revaluation`).

**Mất giá ước tính (chốt 05/12/2026).** Tài sản nhập tay (subtype `property` hoặc `other`, có loại tiền cố định) có thể mang tỷ lệ mất giá mỗi năm `r`, tính trên **giá trị còn lại** (không phải khấu hao đều trên giá gốc): xe 1 tỷ, 10%/năm → 900 triệu → 810 triệu. Mỗi cuối tháng, cron ghi một bút toán đánh giá lại (nguồn `revaluation`, khoá `depreciation:<account>:<ngày>`): tài sản giảm `số dư × (1 − (1 − r)^(ngày/365))`, làm tròn theo số lẻ của loại tiền, đối ứng "Vốn chủ:Đánh giá lại tài sản". `ngày` tính từ cuối tháng trước, hoặc từ `depreciation_since` nếu muộn hơn. Đặt hay đổi tỷ lệ thì `depreciation_since` = hôm nay: không ghi bù các tháng đã qua. Bỏ tỷ lệ thì dừng. Số dư ≤ 0, tài khoản ẩn hoặc đã xoá thì bỏ qua. Đánh giá lại tay vẫn dùng được; tháng sau tính tiếp trên giá trị mới.

Khung tài khoản của tài sản nhập tay hiện **Giá gốc** (số dư trừ tổng các bút toán đánh giá lại), **Giá trị ước tính** (số dư) và **Lãi/lỗ ước tính** (tổng các bút toán đánh giá lại; âm có dấu −). Đây là lãi/lỗ chưa thực hiện: tính vào tài sản ròng ở phần "giá", không vào thu nhập hay chi phí.

**Mua và bán.** Mỗi lần mua tạo một lô; phí mua tính vào giá vốn. Vị thế có từ trước ngày bắt đầu sổ ghi như một lệnh mua theo ngày và giá vốn gốc, tiền đối ứng là Vốn chủ:Số dư đầu kỳ thay cho tài khoản tiền (tính là *để dành*, như số dư đầu kỳ). Bút toán đi qua "Vốn chủ:Trung gian mua bán tài sản" để mỗi loại hàng tự cân (ví dụ mua 1.000 FPT giá 100.000, phí 150.000; rồi bán 400 giá 120.000, phí 72.000, thuế 48.000, giá vốn bình quân 100.150):

| Tài khoản | FPT (mua) | VND (mua) | FPT (bán) | VND (bán) |
| --- | --- | --- | --- | --- |
| Đầu tư:Chứng khoán VN | +1.000 (giá vốn 100.150.000) | | −400 (giá vốn 40.060.000) | |
| Vốn chủ:Trung gian mua bán tài sản | −1.000 | +100.150.000 | +400 | −40.060.000 |
| Tiền | | −100.150.000 | | +47.880.000 |
| Chi phí:Phí và thuế đầu tư:Phí giao dịch | | | | +72.000 |
| Chi phí:Phí và thuế đầu tư:Thuế bán chứng khoán | | | | +48.000 |
| Thu nhập:Lãi/lỗ đầu tư đã thực hiện | | | | −7.940.000 |

Lãi/lỗ đã thực hiện = giá bán gộp − giá vốn; phí và thuế bán là dòng riêng. Giá vốn bình quân: mọi lô giảm theo cùng tỷ lệ; FIFO: lô cũ trước. Bán hết một vị thế trả đúng phần giá vốn còn lại. Đảo bút toán bán thì lô hồi lại. Mua mỗi lần ghi thêm giá `trade` của ngày đó.

**Lãi dồn tích** (tiền gửi có kỳ hạn và trái phiếu dùng chung):

- Lãi dồn đến hết ngày *d* = làm tròn(gốc × lãi suất × số ngày từ ngày bắt đầu kỳ tới *d*+1 / mẫu số), mẫu số theo quy ước ngày (mặc định actual/365; có actual/360, actual/actual, 30/360). Mỗi bút toán ghi phần chênh của số luỹ kế, nên tổng các bút toán của một kỳ bằng đúng tiền lãi cả kỳ.
- Cuối mỗi tháng (cron tự ghi, khoá chống trùng theo công cụ và ngày): Phải thu lãi:[X] + / Thu nhập:Lãi tiền gửi (hoặc Lãi trái phiếu) −. Màn hình tự tính phần dồn tới hôm nay, không tạo bút toán; tài sản ròng chỉ tính phần đã ghi sổ.
- Kỳ trả lãi và ngày đáo hạn sinh đề xuất `schedule` trong Hộp duyệt: Tiền + / Phải thu lãi:[X] − (phần đã dồn) / Thu nhập − (phần từ cuối tháng trước tới ngày trả); đáo hạn thêm Sổ TK − gốc. Ghép với dòng sao kê khi tiền về.
- Đáo hạn có tái tục: gốc (và lãi nếu chọn) ở lại tài khoản sổ tiết kiệm, tạo kỳ mới nối bằng `previous_id`.
- Tất toán trước hạn ghi theo số tiền **thực nhận**: Tiền + thực nhận / Sổ TK − gốc / Phải thu lãi − toàn bộ phần đã dồn / Thu nhập ± phần chênh (thường là ghi nợ, vì chỉ hưởng lãi không kỳ hạn). Form gợi ý số tiền theo `early_rate`.
- **Khoản gửi nhập lãi tay** (chốt 05/12/2026), cho khoản gửi rút linh hoạt và sổ có kỳ hạn mà công thức không khớp: `interest_mode = manual`, ngày đáo hạn không bắt buộc, không tái tục tự động. Cron không dồn lãi, không tạo lịch cho khoản này. Mỗi lần nhận lãi (bao nhiêu lần cũng được) ghi một bút toán: Nơi nhận (chính khoản gửi hoặc tài khoản nhận) + lãi ròng / Thu nhập:Lãi tiền gửi − lãi gộp / Chi phí:Phí và thuế đầu tư:Phí và thuế tiền gửi + phí và thuế (ngoài ngân sách). Nạp thêm, rút bớt là chuyển khoản thường. Đóng khoản gửi khi số dư về 0.
    - Lãi ròng = tổng lãi gộp − phí − thuế của các lần ghi lãi (không tính bút toán đã đảo).
    - % lãi ròng/năm = lãi ròng ÷ số dư bình quân theo ngày của tài khoản khoản gửi × 365 ÷ số ngày đã giữ (từ ngày gửi tới hôm nay hoặc ngày đóng). Nạp, rút giữa chừng được tính đúng nhờ số dư bình quân theo ngày.
    - Dự báo: số dư hiện tại × % lãi ròng/năm thực × số ngày còn lại ÷ 365; chưa có lần ghi lãi nào thì tính 0 và ghi rõ.
- Trái phiếu mua giữa kỳ: phần lãi dồn tích trả cho bên bán ghi vào Phải thu lãi, không vào giá vốn; coupon kỳ đó trừ phần này trước khi ghi thu nhập. Coupon tính trên số lượng nắm giữ từng ngày.

**Cho vay** là tài sản, không phải chi tiêu:

| Sự kiện | Bút toán | Ảnh hưởng |
| --- | --- | --- |
| Giải ngân | Cho vay:[Người vay] + / Ngân hàng − | Tài sản ròng không đổi |
| Đến kỳ trả | Bản nháp trong Hộp duyệt theo lịch | Ghép khi tiền về |
| Thu gốc và lãi | Ngân hàng + / Cho vay − (gốc) / Thu nhập:Lãi cho vay − (lãi) | Lãi là thu nhập |
| Trễ hạn | Không bút toán; trạng thái "Trễ n ngày" | Cảnh báo trên Tổng quan |
| Nghi khó đòi | Chi phí:Dự phòng nợ khó đòi + / Cho vay:Dự phòng − | Tài sản ròng giảm |
| Hoàn nhập khi thu được | Cho vay:Dự phòng + / Thu nhập:Hoàn nhập dự phòng − | Tài sản ròng tăng; chi phí kỳ trước không bị sửa |
| Xoá nợ | Cho vay:Dự phòng + / Cho vay:[Người vay] −; phần vượt dự phòng ghi Chi phí:Dự phòng nợ khó đòi + | Khoản vay đóng |

Lãi cho vay ghi khi thực thu, không dồn tích. Lịch trả sinh từ `repayment` (một lần cuối kỳ, gốc đều, niên kim) hoặc nhập tay; khoản đang mở đổi được lịch cho phần còn nợ ("Đổi lịch trả": tổng gốc các kỳ mới bằng dư nợ hiện tại, phần đã thu giữ nguyên, lịch cũ vẫn lưu); trạng thái "đúng hạn / trễ n ngày" tính từ lịch và số đã thu luỹ kế (gốc trước, rồi lãi), không lưu. Lãi cho vay của cá nhân có thể chịu thuế TNCN (thu nhập từ đầu tư vốn); mức cụ thể đưa vào `tax_rules`.

**Tách thay đổi tài sản ròng** thành ba phần, cộng lại đúng tổng tới từng đơn vị đồng báo cáo:

- Ký hiệu: *D* đồng báo cáo; mỗi loại hàng *c* có đồng yết giá *Q(c)* (fiat: Q(c) = c); *p(c,t)* giá của c bằng Q(c), giá gần nhất ≤ t (fiat: p ≡ 1); *X(Q,t)* tỷ giá Q → D (bằng 1 khi Q = D); *P(c,t) = p·X*.
- Tài sản ròng NW(t) = Σ số lượng ròng của c trong tài khoản Tài sản và Nợ (cả hai sổ) × P(c,t), chỉ từ bút toán đã ghi.
- Chia (t0, t1] tại các ngày có posting vào tài sản hoặc nợ; trong mỗi đoạn [a, b] số lượng q của mỗi c không đổi. Hiệu ứng nắm giữ: **giá** += q·(p_b − p_a)·X_a; **tỷ giá** += q·p_b·(X_b − X_a).
- Mỗi bút toán trong kỳ định giá theo giá ngày của nó. Vì bút toán tự cân theo loại hàng, phần nó làm đổi tài sản ròng bằng −Σ các dòng Thu nhập, Chi phí, Vốn chủ của nó, xếp theo tài khoản: Thu nhập, Chi phí, Vốn chủ:Số dư đầu kỳ, Rút về Cá nhân → **để dành**; Vốn chủ:Đánh giá lại tài sản, Vốn chủ:Trung gian mua bán tài sản → **giá**; Vốn chủ:Chuyển đổi tiền tệ → **tỷ giá**.
- Hệ quả: tài sản ngoại tệ có giá biến động (ví dụ AAPL khi xem bằng VND) thì giá tăng trên sàn là *giá* (theo tỷ giá đầu đoạn), USD lên so với VND là *tỷ giá* (trên giá cuối đoạn); xem bằng USD thì AAPL không có phần tỷ giá, còn cổ phiếu VN thì có. Lãi/lỗ đã thực hiện, lãi dồn tích, dự phòng, phí và thuế bán, số dư đầu kỳ của tài khoản mới là *để dành*. Phí mua nằm trong giá vốn nên hiện ở *giá*. Đổi tiền theo tỷ giá thật khác tham chiếu: phần chênh là *tỷ giá*.
- Tính bằng Decimal độ chính xác cao; ΔNW = NW(t1) − NW(t0), mỗi vế làm tròn về đơn vị của D như khi hiển thị. Làm tròn *để dành* và *tỷ giá* về đơn vị của D, *giá* = ΔNW − hai phần kia (phần lẻ làm tròn rơi vào *giá*). Khi mọi giá yết bằng D và không có ngoại tệ thì *tỷ giá* đúng bằng 0.

## Thực nhận

Đo ở hai thời điểm vì nền tảng trả trễ: **thực nhận đã về** và **thực nhận đang về** (đã bán, chưa trả). Mục tiêu $40.000 so với tổng hai số theo tháng bán hàng.

1. **Doanh thu gộp** theo app, theo nền tảng.
2. − Thuế tiêu thụ nền tảng thu hộ (VAT/sales tax).
3. − Phí nền tảng: Apple/Google, Paddle.
4. − Hoàn tiền, chargeback.
5. − Thuế khấu trừ tại nguồn nước ngoài, nếu có.
6. = **Tiền nền tảng trả** (khớp báo cáo thanh toán).
7. − Phí Payoneer, phí ngân hàng nhận tiền quốc tế, chênh lệch tỷ giá.
8. − **Thuế TNCN kinh doanh VN**, trích trước hằng tháng vào "Nợ:Thuế phải nộp" = thuế suất × (doanh thu − chi phí được trừ) của tháng, theo `tax_rules` của dải doanh thu năm dự kiến (xem mục Thuế kinh doanh).
9. − Chi phí vận hành kinh doanh.
10. = **Thực nhận.**

Thuế suất và ngưỡng không viết cứng; nằm trong `tax_rules` có ngày hiệu lực.

### Thuế kinh doanh (chốt 04/12/2026, năm thuế 2026)

Đường tiền: Apple, Google, Paddle → Payoneer (USD) → tài khoản ngoại tệ ở ngân hàng VN. Apple, Google, Paddle là bên bán chính thức (merchant of record), nên **doanh thu tính thuế = tiền nền tảng trả (proceeds)** quy VND theo tỷ giá ngày ghi nhận; phí nền tảng không lặp lại thành chi phí.

Seed `tax_rules` (jurisdiction VN, activity = sản xuất/xuất bản phần mềm):

| Doanh thu năm (VND) | pit_method | rate_pit | Kỳ | Căn cứ |
| --- | --- | --- | --- | --- |
| ≤ 1 tỷ | exempt | 0 | thông báo doanh thu năm trước 31/01 năm sau | NĐ 68/2026 sửa bởi NĐ 141/2026 |
| > 1 – 3 tỷ | profit (hoặc revenue_pct trên phần vượt 1 tỷ, chọn tối thiểu 2 năm) | 15% | quý | Luật 109/2025/QH15, NĐ 68/2026 |
| > 3 – 50 tỷ | profit (bắt buộc) | 17% | tạm nộp quý; quyết toán 02/CNKD-TNCN-QTT trước 31/03 năm sau | như trên |
| > 50 tỷ | profit | 20% | tạm nộp tháng; quyết toán năm | như trên |

GTGT: vat_treatment = exempt (sản phẩm phần mềm) hoặc zero (xuất khẩu, tiêu dùng ngoài VN, thanh toán ngoại tệ qua ngân hàng); rate_vat = 0 trong cả hai trường hợp.

Quy tắc tính trong app:
- Dải áp dụng xác định theo doanh thu năm dự kiến (run-rate), tính lại mỗi tháng; đổi dải thì điều chỉnh phần trích trước của các tháng đã qua bằng một bút toán điều chỉnh.
- Chi phí được trừ = các tài khoản Chi phí của sổ Kinh doanh (vận hành, phí Payoneer/ngân hàng, chênh lệch tỷ giá đã thực hiện), trừ chính thuế TNCN.
- Màn Kinh doanh hiện: thuế đã trích, đã nộp, còn phải nộp, kỳ khai tới.

Gắn cờ (cần xác nhận bằng văn bản của cơ quan thuế quản lý):
- [ ] Doanh thu tính thuế là proceeds (đang dùng) hay giá người dùng trả.
- [ ] Phân loại ngành phần mềm để GTGT = 0 (nếu bị coi là "dịch vụ" thì GTGT 5% trên doanh thu). Khi có kết luận, cập nhật vat_treatment.
- [ ] Cách xuất hoá đơn điện tử (bắt buộc khi doanh thu năm > 1 tỷ) cho Apple, Google, Paddle.

Bảng trạng thái theo tháng bán: Doanh thu gộp · Nền tảng trả · Đã về · Còn phải thu · Thuế VN đã trích · Thực nhận · So với 40.000 · Trạng thái (Đang bán · Chờ trả · Đã về đủ · Lệch cần xem). Xuất được doanh thu theo tháng/quý/năm, theo nguồn, kèm thuế đã trích và đã nộp, bằng VND theo tỷ giá trên từng giao dịch.

## Kiến trúc tích hợp

adapter → hộp thư `raw_events` (chỉ ghi thêm) → chuẩn hoá + `match_rules` (đề xuất bút toán nháp) → Hộp duyệt → sổ cái. Nhập tay đi thẳng vào sổ cái. Thêm nguồn mới = thêm một adapter.

| Nguồn | Cách lấy | Tần suất | Ghi thành |
| --- | --- | --- | --- |
| App Store Connect | Sales & Trends (ngày) + Finance reports (tháng tài chính Apple), khoá `.p8` | Hằng ngày | Doanh thu + phí → Phải thu Apple; thanh toán → tất toán Phải thu |
| Google Play | Báo cáo earnings trong bucket GCS, service account | Hằng ngày | Như Apple |
| Paddle | API transactions + payouts; sau này webhook | Hằng ngày | Doanh thu, phí, thuế thu hộ → Paddle balance → payout |
| Payoneer | Import sao kê CSV; API nếu được cấp | Theo kỳ | Nhận payout của Apple, Google, Paddle (tất toán Phải thu) và rút về ngân hàng (chuyển nội bộ + dòng phí) |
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

**Dự báo 31/12** cho mỗi tháng còn lại: thực nhận dự kiến (trung bình 3 tháng × tốc độ tăng trung vị 6 tháng) + khoản định kỳ và khoản lớn đã biết + chi biến động (trung bình 6 tháng). Giá đầu tư giữ nguyên trừ khi đặt giả định. Dải thấp–cao từ dao động thực 6 tháng. Bấm vào thấy đủ thành phần. Đúng ngày 31/12 thì đích dự báo chuyển sang 31/12 năm sau (chốt 05/12/2026).

Chốt 05/12/2026, áp dụng cho tới khi giai đoạn 2b xong và sổ đủ dài:

- **Thu nhập dự kiến** tạm lấy mọi khoản thu đã ghi sổ (tài khoản Thu nhập của cả hai sổ). Không tính các khoản đã nằm trong lịch hoặc trong định kỳ (lãi tiền gửi, lãi trái phiếu, lãi cho vay theo lịch, khoản định kỳ), để không đếm hai lần. Cặp Rút từ Kinh doanh / Rút về Cá nhân cũng không tính. Khi 2b có thực nhận, phần thực nhận cộng vào theo cùng công thức.
- **Thiếu lịch sử**: chỉ dùng các tháng đã trọn trong sổ, tính từ tháng đầu tiên sau ngày số dư đầu kỳ. Trung bình 3 tháng hay 6 tháng lấy trên số tháng đang có (1 tháng thì dùng 1 tháng). Tốc độ tăng cần ít nhất 2 tháng; ít hơn thì coi bằng 0%. Tốc độ tăng (trung vị) kẹp trong ±30 %/tháng để vài tháng đột biến không đẩy dự báo đi quá xa; màn hình ghi khi đã kẹp. Không có tháng trọn nào thì phần thu nhập và chi biến động bằng 0, chỉ còn khoản đã biết. Màn hình ghi rõ "dựa trên N tháng".
- **Tiền gửi tái tục** trong dự báo theo cài đặt của sổ (chỉ gốc, hoặc gốc + lãi), cùng lãi suất và kỳ hạn hiện tại.
- **Dải thấp–cao** chỉ hiện khi có từ 3 tháng trọn trở lên; ít hơn thì ghi "chưa đủ dữ liệu cho dải".

**Mục tiêu** (`goals`): chỉ số, mức, kỳ hạn. Đầu tiên: thực nhận ≥ $40.000/tháng. Chỉ số `net_take_home` chỉ bật khi giai đoạn 2b xong.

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
3a. **Đầu tư, lãi dồn tích, cho vay.** Lô và giá vốn, quỹ, trái phiếu, tiền gửi có kỳ hạn (lãi dồn tích), `loans`, adapter giá, tỷ giá USD/VND tự động, tách thay đổi tài sản ròng.
    - Xong khi: thay đổi tài sản ròng giữa hai ngày bất kỳ tách đủ ba phần (để dành, giá, tỷ giá) và cộng lại đúng tổng tới từng đồng; lãi dồn tích của tiền gửi và trái phiếu khớp tính tay; vòng đời một khoản vay (giải ngân → thu → trễ → dự phòng → xoá nợ) đúng bút toán.
3b. **Dự báo, mục tiêu, điện thoại.** Dự báo 31/12, `goals`, PWA.
    - Xong khi: mọi số dự báo truy được về từng thành phần và các thành phần cộng đúng số hiển thị; mục tiêu hiện khoảng cách và mức cần đạt mỗi tháng; PWA cài được, nhập một khoản chi trong tối đa 3 chạm.
2b. **Thực nhận.** Adapter Paddle, App Store Connect, Google Play, `tax_rules`, màn Kinh doanh, ô Thực nhận, route cron có `CRON_SECRET`.
    - Xong khi: một tháng trọn vẹn có thực nhận khớp báo cáo thanh toán của cả ba nền tảng và sao kê, lệch dưới 1 USD.
    - Dời sau giai đoạn 3 (04/12/2026): Apple, Google, Paddle chưa đăng ký xong, chưa có doanh thu. Bắt đầu khi có tài khoản nền tảng và doanh thu đầu tiên.
4. **Thuế và tự động hoá ngân hàng.** Báo cáo khai/quyết toán thuế, xuất PDF/CSV hai đồng tiền, adapter biến động số dư.
    - Xong khi: nhập tay dưới 2 phút/ngày và bộ số liệu khai thuế xuất ra không cần chỉnh tay.

Cần xác nhận trước giai đoạn 2a/2b (2b đã dời):

- [x] Mức thuế và ngưỡng hiện hành, kỳ khai: xem mục Thuế kinh doanh (còn 3 điểm gắn cờ)
- [x] Apple, Google, Paddle trả về Payoneer bằng USD
- [ ] Định dạng sao kê xuất được của Techcombank, VIB, LeoBank, MoMo, Payoneer
