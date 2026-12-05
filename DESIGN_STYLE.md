# Sổ Tài Sản — Design Style v2 (Neo-Swiss, toàn màn hình)

> Spec để implement. Viết theo cách nghĩ của Massimo Vignelli (mô phỏng, không phải lời ông).
> Mọi quy tắc về màn hình, tương tác, chế độ tối là **ngoại suy** từ nguyên tắc in ấn, được đánh dấu `[ngoại suy]`.
> Áp dụng cho web (`src/`, `app/`) và Flutter (`mobile/lib/`). Dữ liệu và API **không đổi**.
>
> **v2.1 (29/10/2026)** sửa phân cấp chữ: xem **§2.7**. Nơi §2.7 mâu thuẫn với §2.2, §3, §5 thì §2.7 thắng. Chưa implement.
>
> **v2 (27/10/2026)** thay v1. Các phần giữ nguyên ý của v1 được ghi "giữ từ v1". Phần thay đổi so với bản web đang chạy được tổng hợp ở **§10 Danh sách việc cho người implement**.

---

## 0. Ba yêu cầu mới và cách hệ thống trả lời

| Yêu cầu | Trả lời của hệ thống | Mục |
|---|---|---|
| Biết **chính xác** mình có bao nhiêu ngay khi vào trang | Con số tài sản ròng viết đủ chữ số, cỡ trưng bày co giãn cho vừa bề ngang, hiện tức thì từ bộ nhớ máy rồi cập nhật | §3, §5.1 |
| Các trang **toàn màn hình** | Mỗi màn là một *khung* (frame) cao đúng một màn hình, lưới tràn bề ngang, rule dọc chia cột | §4, §5 |
| Học từ inspiration, dùng **CDA Independence** và **Cascadia Mono** | Lấy cấu trúc của ảnh mẫu, không lấy màu của chúng. Hai họ chữ, mỗi họ một nghĩa: chữ cho lời, mono cho số | §1.1, §2.2 |

Phán tổng thể về bản web v1: cấu trúc đúng, nhưng còn rụt rè. Con số quan trọng nhất đang viết "2,47 tỷ", tức là con số được làm tròn đúng ở chỗ người đọc cần sự chính xác nhất. Trang đang là một cột hẹp 1104 px giữa màn hình rộng, nên khoảng trắng hai bên là khoảng trắng bị bỏ quên, không phải khoảng trắng được sắp đặt. v2 sửa đúng hai điều đó.

---

## 1. Brief nghĩa (giữ từ v1, bổ sung)

- **Đối tượng:** một người, một sổ tài sản riêng.
- **Hai câu hỏi phải trả lời trong 3 giây:**
  1. *Tôi có chính xác bao nhiêu, đang giàu lên hay nghèo đi?*
  2. *Tháng này tiền vào, ra thế nào?*
- **Hành động thường xuyên nhất:** ghi một giao dịch, ≤ 3 chạm.
- **Tuổi thọ:** 10 năm.

### 1.1 Đọc inspiration (`inspiration/`)

Mình đọc bốn ảnh như đọc bản vẽ kỹ thuật, không như moodboard. Lấy cấu trúc, bỏ trang trí.

| Ảnh | Lấy | Bỏ | Lý do bỏ |
|---|---|---|---|
| **Golden Suisse** (`2e3556…`) | Một màn hình chia thành các ô bằng rule dọc 1 px; chữ lớn neo ở góc dưới-trái của ô; dải ô dưới cùng gồm tiêu đề trái và metadata nhỏ phải | Logo tia sáng, icon thẻ | Không mang nghĩa trong một sổ cá nhân |
| **POSI 2022** (`345fb6…`) | Con số khổng lồ với đơn vị nhỏ treo sau ("85%"); bảng số có rule đậm chia nhóm; ô Δ viền mảnh ("+20%") cạnh con số | Hộp bo góc quanh khối số; đỏ dùng cho tăng trưởng | Hộp không mang nghĩa. Đỏ của mình đã có một nghĩa duy nhất là tiền đi ra (§2.1); dùng đỏ cho tăng trưởng là phá nghĩa |
| **Adlytics** (`4f2a08…`) | Con số khổng lồ góc trên-phải "80.000+" và bốn cột bậc thang Q1–Q4 chiếm nửa dưới khung; nhãn đánh số (1)(2)(3) | Nền xanh dương toàn khung, ảnh người | Thêm màu thứ hai không có nội dung để mang. Ảnh stock là trang trí |
| **Holographik** (`c5cb99…`) | Tiêu đề lớn kẹp giữa hai rule ngang; dòng metadata cuối khung chia trái-giữa-phải | Chấm tròn vàng có mũi tên | Một màu nữa, một hình tròn nữa, không thêm nghĩa |

Ba ảnh có nền gần đen. Vì vậy **v2 vẽ bản gốc ở chế độ tối**; chế độ sáng vẫn giữ đủ, cùng cấu trúc (§2.1).

---

## 2. Token

### 2.1 Màu (giữ từ v1, thêm một token)

Bốn mức xám, một màu tín hiệu. Không thêm xanh dương, không thêm vàng.

| Token | Dark (bản gốc) | Light | Dùng cho |
|---|---|---|---|
| `--paper` | `#0B0B0B` | `#FFFFFF` | Nền |
| `--ink` | `#F2F2F2` | `#0A0A0A` | Chữ chính, số dương, rule 2 px, đường dữ liệu thực tế, khối bậc thang |
| `--ink-2` | `#A3A3A3` | `#5C5C5C` | Nhãn, metadata, tiêu đề cột |
| `--ink-3` | `#6B6B6B` | `#9A9A9A` | Chỉ cho phần tử không phải chữ |
| `--hairline` | `#2A2A2A` | `#DADADA` | Rule 1 px ngang **và dọc** |
| `--fill` | `#1A1A1A` | `#F2F2F2` | Nền ô nhập, rãnh thanh tiến độ, khối bậc thang "chưa tới" |
| `--signal` | `#FF453A` | `#E30613` | **Một nghĩa duy nhất: tiền đi ra hoặc tiền đang nợ** |

- Mặc định theo `prefers-color-scheme`; người dùng chọn tay ở Cài đặt (giữ từ v1). Mọi mockup và ảnh chụp kiểm tra trong spec là bản tối.
- Δ dương: `--ink`. Δ âm: `--signal` và dấu `−`. Không bao giờ dùng màu thay cho dấu.

### 2.2 Chữ — hai họ, hai nghĩa

Bạn đưa hai font. Mình kiểm cả hai bằng fontTools và in mẫu thử, rồi giao cho mỗi họ một nghĩa. Lời là CDA Independence, số là Cascadia Mono. Một sans và một mono, như năm dòng kẻ và bảy nốt nhạc: ít, nhưng đủ.

**Kết quả kiểm tra (đo ngày 27/10/2026):**

| | CDA Independence VAR | Cascadia Mono VAR |
|---|---|---|
| File | `fonts/CDA_Independence/Variable/CDAIndependenceVAR.ttf` (479 KB) | `fonts/Cascadia_Mono/CascadiaMono-VariableFont_wght.ttf` (632 KB) |
| Giấy phép | SIL OFL 1.1 (ghi trong bảng `name`); **gói tải về không kèm file OFL.txt** | SIL OFL 1.1, có `OFL.txt`; Reserved Font Name: "Cascadia Code" |
| Tiếng Việt | Đủ toàn bộ 134 ký tự có dấu và `₫` | Đủ |
| Trục | `wght` 300–900 (Regular = **420**), `slnt` 0–12, **`SRFF` 2–10** = cỡ quang học: **Text = 2, Deck = 5, Display = 10** | `wght` 200–700 |
| Chữ số | Mặc định là số tỷ lệ; có `tnum` (mọi số rộng 600/1000 em) | Đều độ rộng sẵn |
| Dấu trừ `−` U+2212 | Có | Có |
| x-height | 0,495 em | 0,518 em |
| Ligature lập trình | — | Không (Cascadia **Mono** không có ligature, đúng thứ cần) |

**Phân vai:**

| Vai | Họ | Trục | Cỡ / dòng | Độ đậm |
|---|---|---|---|---|
| Lời ở cỡ thân: tên dòng, nhãn, nút, tab | CDA Independence **Text** | `SRFF 2` | 16 / 24 | 420, 600 |
| Tiêu đề màn hình, tiêu đề khung | CDA Independence **Deck** | `SRFF 5` | 32 / 40 | 420 |
| Con số trưng bày (chỉ tài sản ròng) | CDA Independence **Display**, **số tỷ lệ** | `SRFF 10` | co giãn, §3.2 | 420 |
| Con số cỡ title: Thu/Chi/Còn lại, tài sản ròng ở Cân đối | CDA Independence **Deck**, `tnum` | `SRFF 5` | 32 / 40 | 420 |
| **Mọi con số cỡ thân:** bảng, sổ giao dịch, ngày, %, tỷ giá | **Cascadia Mono** | — | **15** / 24 | 400, 600 |
| Nhãn trong biểu đồ, ô Δ | Cascadia Mono | — | 12 / 16 | 400 |

Lý do cho từng quyết định:

- **Vì sao mono cho số:** chữ số mono thẳng cột mà không cần bật tính năng nào, dấu phẩy và dấu chấm cũng rộng bằng chữ số. Nhờ vậy cột tiền thẳng như sổ cái viết tay trên giấy kẻ ô. Đây là lý do thực dụng, không phải gu.
- **Vì sao mono cỡ 15 mà không phải 16:** đây là ngoại lệ có tên. x-height của Cascadia (0,518) lớn hơn CDA (0,495), và mono lại rộng hơn. Ở 15 px, x-height của mono (7,8 px) khớp với CDA 16 px (7,9 px). Hai cỡ này là **một cỡ quang học**: cùng dòng 24 px, mắt đọc như nhau. Luật "hai cỡ mỗi màn" đếm theo cỡ quang học.
- **Vì sao con số trưng bày dùng số tỷ lệ:** đó là một con số đứng một mình, không có cột nào để thẳng hàng. Bật `tnum` ở cỡ 100 px sẽ tạo khe hở quanh chữ "1" (mình đã thấy trên mẫu in thử). Mọi số khác cỡ title đều phải bật `tnum`.
- **Vì sao chỉ hai độ đậm cho mỗi họ:** CDA dùng 420 và 700, Cascadia dùng 400 và 700 (v2.1, §2.7.3; bản v2 ghi 600). Dòng tổng cộng là chỗ duy nhất dùng 600 cho số.
- **SRFF theo cỡ chữ:** dùng Text cho cỡ ≤ 24 px, Deck cho 32 px, Display cho ≥ 48 px. Không bao giờ dùng Display ở cỡ thân: phần chân chữ loe ra sẽ nhòe ở 16 px.
- Không dùng `slnt` (nghiêng). Muốn nhấn mạnh thì dùng độ đậm 600 hoặc màu `--ink-2`.

**Nạp font (web):**

1. Chép hai file `.ttf` biến thể vào `app/fonts/`, kèm `OFL.txt` của Cascadia. Với CDA, tạo `app/fonts/CDA-Independence-OFL.txt` ghi bản quyền "Copyright 2026 Cōllective Design Agency", kèm toàn văn OFL 1.1, vì gói tải về thiếu file này. OFL yêu cầu phân phối font kèm giấy phép.
2. Dùng `next/font/local`, khai hai biến CSS `--font-text` (CDA) và `--font-mono` (Cascadia), `display: 'swap'`, `preload: true` cho CDA.
3. Đặt trục quang học bằng `font-variation-settings: "SRFF" 2 | 5 | 10`. Đặt độ đậm bằng `font-weight`, không viết `"wght"` trong `font-variation-settings`.
4. **Subset để giảm dung lượng** (khuyến nghị, không bắt buộc): bộ `latin + latin-ext + vietnamese + ₫ − →` giảm mỗi file xuống dưới khoảng 100 KB dạng woff2. Có hai lưu ý giấy phép. CDA không khai Reserved Font Name nên subset được. Cascadia có RFN "Cascadia Code": bản đã subset là "Modified Version" theo OFL, nên không được mang tên "Cascadia Code". Đổi tên family trong bảng `name` của bản subset thành `NW Mono` cho chắc. Nếu không muốn bận tâm chuyện này, dùng nguyên file `.ttf`, chấp nhận nặng hơn khoảng 1 MB ở lần tải đầu (lần sau đã có cache của service worker).

**Flutter:** khai hai family trong `pubspec.yaml`. Đặt trục bằng `FontVariation('SRFF', 2/5/10)` và `FontVariation('wght', 420)`. Số dùng `fontFamily: 'CascadiaMono'`; số cỡ title dùng `FontFeature.tabularFigures()`.

**Fallback:** `--font-text: 'CDA Independence', 'Inter', system-ui, sans-serif` và `--font-mono: 'Cascadia Mono', ui-monospace, 'SF Mono', Menlo, monospace`.

### 2.3 Khoảng cách (giữ từ v1)

Đơn vị gốc là một dòng thân: **24 px**. Thang: 4, 8, 12, 16, 24, 48, 96. Không có giá trị nào khác.

### 2.4 Rule (giữ từ v1, thêm rule dọc)

- Rule 2 px `--ink`: mở một khung hoặc một mục lớn. Chữ treo dưới rule, cách 8 px.
- Rule 1 px `--hairline` **ngang**: giữa các dòng bảng.
- **Mới:** rule 1 px `--hairline` **dọc**: giữa các ô của một khung (như ảnh Golden Suisse). Rule dọc chạy hết chiều cao ô, không chừa khe.
- Rule 1 px `--ink`: dòng tổng cộng.
- Không hộp, không bo góc (trừ ô nhập 2 px), không bóng.

### 2.5 Ô Δ (mới, từ POSI)

Ô nhỏ ghi mức thay đổi, đặt ngay sau một con số.

- Cascadia Mono 12/16, viền 1 px, padding 0 4 px, cao 16 px, căn baseline với con số đi kèm.
- Δ dương: viền và chữ `--ink-2`. Δ âm: viền và chữ `--signal`, có dấu `−`.
- Không nền, không bo góc.
- Chỉ đặt cạnh một con số. Không bao giờ đứng một mình.

### 2.6 Chuyển động `[ngoại suy]` (giữ từ v1)

Chuyển màn: không có hiệu ứng, hoặc opacity 120 ms. Sheet trượt lên 200 ms. Con số trưng bày **không chạy đếm** (count-up): số đếm lên là trò giải trí, và nó làm người dùng thấy một con số sai trong 600 ms.

### 2.7 Phân cấp chữ (v2.1)

Phán tổng thể: bộ token đúng, cách dùng chưa đúng. Hệ thống có đủ bậc, nhưng mắt không biết bậc nào là bậc nào, vì gần như cả ứng dụng nằm trên một cỡ (16) và chỉ có hai công cụ để phân biệt: độ đậm 420/600 và màu `--ink-2`. Mình đọc từ CSS và JSX, chưa xem bản dựng trên màn hình, nên các con số bên dưới cần được kiểm bằng mắt ở bước cuối (§7).

#### 2.7.1 Năm chỗ hỏng

1. **Một độ đậm gánh tám nghĩa.** `--w-strong` (600) đang là: tên thương hiệu, đề mục (`.section__label`), dòng nhóm (`.row--group`), dòng tổng (`.row--total`), tab đang chọn, nút, tiêu đề sheet, số tổng ngày. Tám việc khác nhau mà cùng một dáng chữ thì không việc nào được nhận ra. Cộng thêm: trục `wght` của font bị cắt ở 400–600 (`scripts/subset-fonts.py:32`), mà Regular của CDA là 420. Khoảng cách 420 → 600 quá hẹp để mắt đọc thành hai bậc, nhất là chữ sáng trên nền tối.
2. **Nhãn và giá trị cùng cỡ.** `.tile__label`, `.field__label`, `.row__meta`, `.table th`, `.legend` đều 16 `--ink-2`, ngang cỡ với giá trị 15 mono bên cạnh. Mắt chỉ có màu để phân biệt "cái gì" với "bao nhiêu". Nhãn phải lùi xuống một bậc về cỡ, không chỉ về màu.
3. **Tiêu đề màn hình tranh với con số.** Tiêu đề mobile (`.title`) là 32/40 Deck, trùng hệt `.figure__num` (Thu / Chi / Còn lại). Hai thứ khác nghĩa, cùng dáng. Và tiêu đề ấy chép lại đúng chữ đang sáng ở thanh tab dưới: một chi tiết không mang nghĩa mới thì bỏ.
4. **Đề mục dính nhầm vào mục trước.** `.section__head` cách nội dung của nó 24 px, còn `.section` cách mục kế tiếp 48 px. Tỉ lệ 1:2 là quá yếu: đề mục đứng giữa, không thuộc bên nào. Vignelli: dòng trống ở **trên** đề mục, không ở dưới. Đề mục phải nằm sát cái nó đặt tên.
5. **Ba loại phụ chú, một dáng.** "· dự kiến", "Giá trị, ₫", "So với tháng trước", ghi chú dòng, nhãn trục đều là `--ink-2`, nhưng cỡ lúc 16 lúc 12. Không có quy tắc nào bảo cái nào cỡ nào.

#### 2.7.2 Thang bậc: bốn cỡ, mỗi cỡ một việc

Không thêm cỡ mới ngoài thang đã có (12, 16, 32, hero). Đổi là **việc được giao cho từng cỡ**.

| Bậc | Việc duy nhất | Cỡ / dòng | Họ, trục | Đậm | Màu |
|---|---|---|---|---|---|
| **H** Hero | Tài sản ròng, một lần mỗi app | co giãn 48–192, §3.2 | CDA Display, số tỷ lệ | 420 | `--ink` |
| **F** Figure | Con số cỡ title: Thu / Chi / Còn lại, tài sản ròng ở Cân đối, ô nhập số tiền | 32 / 40 | CDA Deck, `tnum` | 420 | `--ink`; `--signal` nếu âm |
| **B** Body | Nội dung: tên dòng, nút, tab, đề mục, số trong bảng | 16 / 24 (số mono 15 / 24) | CDA Text; Cascadia | 420 / **700** | `--ink` |
| **M** Meta | Mọi thứ *nói về* một thứ khác: nhãn trên giá trị, tiêu đề cột, ghi chú dòng, đơn vị, trạng thái, chân khung, trục biểu đồ, chú giải | 12 / 16 | CDA Text (lời) hoặc Cascadia (số) | 420 / 400 | `--ink-2` |

Luật kèm theo:

- **32 chỉ dành cho số.** Không chữ nào khác được dùng cỡ 32 (xem 2.7.4, tiêu đề mobile). Nhìn thấy 32 là biết đang nhìn một con số.
- **12 chỉ dành cho meta, và meta luôn `--ink-2`.** Ngược lại, `--ink-2` ở cỡ 16 chỉ còn hai chỗ: tab chưa chọn và link. Phần chữ chạy cùng dòng với nội dung ("Tháng 10" + "· dự kiến") giữ cỡ của dòng, vì đó là một câu, không phải hai bậc.
- Meta là lời thì dùng CDA Text 12; meta là số (ngày, giờ, %, ô Δ, trục) thì Cascadia 12. Giữ §2.2: lời một họ, số một họ.
- **Tỉ lệ cỡ:** 12 : 16 : 32 = 3 : 4 : 8. Body so với Figure đúng gấp đôi (H2).

#### 2.7.3 Độ đậm: Regular 420, Strong 700, ba nghĩa

Đổi `--w-strong` từ 600 lên **700** (CDA) và Cascadia 700 (trục gốc của Cascadia là 200–700). Hai độ đậm cho mỗi họ, giữ nguyên luật. Mức 700 là điểm xuất phát; kiểm bằng mắt, nếu nặng quá cho tiếng Việt có dấu thì lùi về 680, nhưng không lùi về 600.

Strong chỉ được mang **ba nghĩa**, và mỗi nghĩa có một dấu hiệu đi kèm để không lẫn nhau:

| Nghĩa | Dấu hiệu đi kèm | Áp dụng |
|---|---|---|
| **Đề mục**: tên của khối bên dưới | Luôn có rule ngay trên (2 px ink, hoặc 1 px hairline cho mục phụ), luôn không có số cùng dòng | `.section__label`, `.sheet__title`, `.topbar__brand` |
| **Tổng**: kết quả của các dòng bên trên | Luôn có số cùng dòng; dòng tổng có rule 1 px `--ink` trên | `.row--total`, `.row--group` (tổng nhóm), `Amount.strong` của tổng ngày |
| **Đang chọn**: vị trí hiện tại | Luôn kèm rule 2 px (tab) hoặc nền đảo (segmented, choice) | `.tab[aria-current]`, `.topbar__tab[aria-current]`, `.segmented__opt[aria-pressed]` |

Nút (`.btn`) là khối nền đảo, tự nó đã là dấu hiệu; chữ 700 ở đó giữ nguyên.

**Cảnh báo kỹ thuật:** tab đổi 420 → 700 sẽ làm tab rộng ra và đẩy các tab bên cạnh. Giữ chỗ bằng bản sao tàng hình ở độ đậm 700:

```css
.tab::after, .topbar__tab::after {
  content: attr(data-label); display: block; height: 0; overflow: hidden;
  visibility: hidden; font-weight: var(--w-strong);
}
```

(`Nav.jsx` thêm `data-label={titles[k]}` cho mỗi tab.)

#### 2.7.4 Từng phần tử, trước và sau

| Phần tử | Hiện tại | Sau |
|---|---|---|
| Tiêu đề mobile `.title` | 32/40 Deck, trùng thanh tab | **Bỏ khỏi mắt**: `h1` giữ trong DOM với `.sr-only`. Hàng đầu mobile = tên app **B 700** bên trái, VNĐ│USD bên phải, giống thanh trên của desktop. Hai nền tảng cùng một khung |
| Nhãn hero "Tài sản ròng" | 16 600 | **B 700** (đề mục, dưới rule 2 px) |
| Ngày cạnh nhãn hero | mono 15 `--ink-2` | **M** mono 12 |
| Dòng Δ: "So với tháng trước" | 16 `--ink-2` | **M** 12 |
| Dòng Δ: số `+14.500.000` | mono 15 | giữ **B** mono 15 |
| Nhãn ô `Tài sản`, `Nợ` (`.tile__label`) | 16 `--ink-2` | **M** 12, đặt trên giá trị, cách 4 px |
| Tiêu đề cột bảng (`.table th`) | 16 `--ink-2` | **M** 12, căn baseline với dòng đầu |
| Nhãn field (`.field__label`, `__hint`) | 16 `--ink-2` | **M** 12; `__error` cũng 12 nhưng `--signal` |
| Ghi chú dòng (`.row__meta`) | 16 `--ink-2` | **M** 12 |
| "Giá trị, ₫" / "₫" ở đầu mục (`.section__head` action) | 16 `--ink-2` | **M** 12, mono nếu là đơn vị |
| Chú giải biểu đồ (`.legend`, `.key`) | 16 `--ink-2` | **M** 12 |
| Readout biểu đồ (`.chart__readout`) | 16 `--ink-2` + giá trị `--ink` | nhãn **M** 12, giá trị **B** `--ink` |
| Dòng nhóm `Tiền mặt  1.200.000` | 600, không rule | **B 700 = Tổng**; phía trên cách 24 px (một dòng trống), không rule |
| Đề mục phụ `Thứ Hai, 27/10` (Cashflow) | 600 + hairline | giữ: **B 700 = Đề mục** dưới rule 1 px hairline; tổng ngày bên phải là **Tổng** nên 700 mono |
| Nhãn thu / chi trong trio | 16 `--ink-2` | **M** 12 |
| `.skeleton`, `.empty` | 16 `--ink-2` | `.empty` thành **B** 420 `--ink-2` (đây là lời nói với người dùng, không phải meta) |

Chỗ nào không có trong bảng và hiện là 16 `--ink-2`: hỏi "nó nói về thứ gì khác?". Nếu có thì M. Nếu nó tự đứng một mình thì B `--ink`.

#### 2.7.5 Khoảng cách của đề mục (dòng trống ở trên, không ở dưới)

Ba khoảng, gấp đôi nhau (H10):

| Khoảng | Giá trị | Ở đâu |
|---|---|---|
| Đề mục → nội dung của nó | **12 px** (`--s-3`) | `.section__head` margin-bottom; nếu nội dung là danh sách dòng thì dùng luôn padding 12 px của dòng đầu, margin = 0 |
| Giữa hai mục phụ | **24 px** (`--s-6`) | `.section--minor` margin-bottom, `.row--group` padding-top |
| Giữa hai mục lớn | **48 px** (`--s-12`) | `.section` margin-bottom |

Tức `.section__head` margin-bottom: 24 → 12 (hoặc 0 trong danh sách), bỏ mẹo `margin: calc(-1 * var(--s-6)) 0` của `.section__note` và đặt note ngay dưới đề mục như một dòng **M**.

#### 2.7.6 Con số cũng theo bậc

- Số trong bảng và sổ giao dịch: **B** mono 15, 400. Dòng tổng: 700.
- Số lớn hơn không bao giờ được rút ngắn để "cho đẹp" (giữ §3.1). Phân cấp được làm bằng bậc **F** và **H**, không bằng cách bớt chữ số.
- Số ở bậc **M** (ngày, giờ, ô Δ, trục) luôn `--ink-2`, trừ Δ âm dùng `--signal`.

#### 2.7.7 Việc cho người implement

1. `tokens.css`: `--w-strong: 700`. Thêm `--t-meta: 12px; --lh-meta: 16px` (đã có `--t-micro`/`--lh-micro`; **giữ tên cũ**, chỉ ghi nhận đó là bậc M).
2. `scripts/subset-fonts.py:32,34`: nới trục CDA `wght` thành `(400, 700)`; Cascadia thành `(400, 700)`. Chạy lại `python3 scripts/subset-fonts.py`. Kiểm kích thước woff2 vẫn dưới ~120 KB mỗi file.
3. `ui.css`: thêm class `.meta` (CDA Text 12/16 `--ink-2`, `font-variation-settings: var(--opsz-text)`) và `.meta.num` (Cascadia 12/16). Chuyển `.tile__label`, `.field__label`, `.field__hint`, `.row__meta`, `.table th`, `.legend`, `.trio__label`, `.chart__readout` sang `.meta`.
4. `ui.css`: `.section__head` margin-bottom 12; sửa `.section__note`; `.section--minor .section__head` giữ 0.
5. `Nav.jsx`: `.title` thành `.sr-only` trên mobile, thêm `.header__brand`; thêm `data-label` cho tab và CSS giữ chỗ (2.7.3).
6. `Overview.jsx`: các `<span className="muted">` đứng một mình (không nối tiếp một câu) đổi sang `.meta`.
7. Chạy `?grid` và kiểm các cỡ chữ ở 320, 375, 768, 1440 px.

---

## 3. Cách viết số (làm lại)

### 3.1 Nguyên tắc: chính xác là mặc định

v1 rút gọn số ở nhiều chỗ ("2,47 tỷ", bảng tính bằng "tr ₫"). v2 đảo lại:

> **Mọi con số mà người đọc dựa vào để quyết định đều viết đủ chữ số. Chỉ trục biểu đồ và ô Δ được rút gọn.**

| Ngữ cảnh | Định dạng | Ví dụ |
|---|---|---|
| Con số trưng bày, figure cỡ title | Đủ chữ số, dấu chấm phân nghìn; đơn vị là một phần tử riêng, Cascadia 15 `--ink-2`, treo ở baseline sau số | `2.470.183.500` `₫` |
| Bảng, sổ giao dịch | Đủ chữ số, **không** đơn vị trong ô; đơn vị ở tiêu đề cột (`Giá trị, ₫`) | `1.600.000.000` |
| Trục biểu đồ | Rút gọn theo luật `compact` bên dưới | `2,40 tỷ`, `50 tr` |
| Ô Δ | Rút gọn cho số tiền, % một chữ số thập phân | `+14,5 tr`, `−1,8 %` |
| USD | Đủ chữ số, không lẻ cent ở figure; 2 chữ số lẻ trong sổ giao dịch | `97.251` `$` |

- Dấu âm là `−` (U+2212). Số dương trong ngữ cảnh Δ có `+`. Giữ từ v1.
- Hàm định dạng (`src/lib/format.js`) chỉ còn hai chế độ: `exact` (mặc định) và `compact` (trục, Δ). Bỏ chế độ `table` tính theo triệu.
- Luật `compact`: chọn đơn vị **sau khi làm tròn**. Dưới 1.000: đủ số. Nghìn: 0 chữ số thập phân. Triệu ("tr"): 1 chữ số thập phân, bỏ ",0" ở cuối. Tỷ: luôn 2 chữ số thập phân.
- **Cập nhật bảng tham chiếu §7.2** (test bắt buộc, Flutter phải khớp):

| Giá trị | `exact` | `compact` |
|---|---|---|
| 0 | `0` | `0` |
| 999 | `999` | `999` |
| 1.000 | `1.000` | `1 nghìn` |
| 185.000 | `185.000` | `185 nghìn` |
| 1.200.000 | `1.200.000` | `1,2 tr` |
| 38.500.000 | `38.500.000` | `38,5 tr` |
| 999.999.999 | `999.999.999` | `1,00 tỷ` |
| 1.000.000.000 | `1.000.000.000` | `1,00 tỷ` |
| 2.470.183.500 | `2.470.183.500` | `2,47 tỷ` |
| −630.000.000 | `−630.000.000` | `−630 tr` |

### 3.2 Con số trưng bày co giãn vừa bề ngang

Con số tài sản ròng có thể dài 11 ký tự ("470.000.000") hoặc 17 ký tự ("−12.470.183.500"). Một cỡ cố định thì hoặc tràn trên điện thoại, hoặc bé xíu trên desktop. Vì vậy đây là **cỡ co giãn duy nhất của hệ thống**. Ngoại lệ có tên: con số quan trọng nhất phải lớn nhất có thể mà vẫn nằm trên một dòng.

Thuật toán:

1. Vùng chứa: 4 cột trên điện thoại; 8 cột trên desktop (§4).
2. Đo bề rộng chuỗi ở 100 px (CDA Display, số tỷ lệ). Bề rộng đó **không gồm đơn vị**: đơn vị `₫` là phần tử riêng ở cỡ thân.
3. `size = floor(100 × (bề rộng vùng − bề rộng đơn vị − 8) / bề rộng đo được)`.
4. **Làm tròn xuống bội số của 8**, rồi kẹp trong khoảng **48 – 192 px**. Bội số 8 giữ con số trên lưới dọc.
5. line-height = size (đặc). letter-spacing = −0,02 em.
6. Tính lại khi đổi kích thước cửa sổ hoặc đổi VND/USD. Dùng `ResizeObserver`, không dùng sự kiện `resize`.
7. Nếu chuỗi vẫn tràn ở 48 px (trường hợp cực hiếm), cho xuống dòng ở dấu chấm phân nghìn gần giữa nhất, không cắt bớt chữ số.

Ở 375 px, `2.470.183.500` ra khoảng 48–56 px; ở 1440 px, khoảng 160–176 px.

---

## 4. Lưới toàn màn hình (làm lại)

### 4.1 Khung (frame)

Mỗi màn là một hoặc nhiều **khung**. Một khung cao đúng **một màn hình** (`100svh` trên điện thoại, `100dvh` trên desktop), trừ thanh điều hướng. Khung là trang trong một ấn phẩm: có lề, có lưới, có dòng metadata ở chân.

- **Bỏ** max-width 1104 px và cột giữa. Lưới tràn hết bề ngang cửa sổ.
- Desktop: cuộn giữa các khung dùng `scroll-snap-type: y proximity` `[ngoại suy]`. Dùng `proximity`, không dùng `mandatory`, để không giật khi nội dung dài hơn một khung.
- Khung chứa danh sách dài (sổ giao dịch, bảng tài sản) trên desktop: ô chứa danh sách **cuộn bên trong**, khung giữ nguyên. Trên điện thoại: cuộn trang bình thường; chỉ khung đầu tiên bị khóa cao đúng một màn hình.

### 4.2 Điện thoại (< 900 px)

- 4 cột, lề ngoài 16 px, gutter 16 px (giữ từ v1).
- Thanh điều hướng dưới, nút + là ô thứ 5 (giữ từ v1, §9 của v1).

### 4.3 Desktop / Tauri (≥ 900 px)

- **12 cột tràn bề ngang**, lề ngoài **48 px**, gutter **24 px**. Ở 1440 px mỗi cột ≈ 90 px.
- **Điều hướng chuyển lên thanh trên** (như Golden Suisse), cao 72 px (3 dòng):
  - cột 1–3: "Sổ Tài Sản" (CDA Text 600);
  - cột 4–9: 4 tab, chữ thân, tab đang chọn 600 + rule 2 px **dưới** chữ;
  - cột 10–12: căn phải, chuyển VNĐ │ USD và nút "+ Giao dịch" (nền `--ink`, 48 px).
  - Rule 1 px `--hairline` dưới thanh.
- Bỏ thanh trái 2 cột của v1: nó lấy 2/12 bề ngang để chứa 4 chữ.

### 4.4 Dòng chân khung (từ Holographik)

Mỗi khung kết thúc bằng một dòng 24 px, rule 1 px `--hairline` phía trên, chữ Cascadia 12/16 `--ink-2`, chia ba:

- trái: tên khung ("01 Tài sản ròng");
- giữa: nguồn số liệu ("Theo 5 tài sản, 3 khoản nợ");
- phải: thời điểm ("Cập nhật 17:12 · 27/10/2026").

Dòng này trả lời câu "số này từ đâu, lúc nào" (kiểm chứng được). Nó không phải trang trí.

---

## 5. Màn hình

Kiến trúc 4 tab giữ từ v1: **Tổng quan · Dòng tiền · Cân đối · Dự báo**. Tab mặc định khi mở app: Tổng quan.

### 5.1 Tổng quan — khung 01 "Tài sản ròng" (yêu cầu số 1)

Đây là màn hình quan trọng nhất của app. Mở app lên, thứ đầu tiên người dùng thấy là con số này, đủ chữ số, chiếm hết bề ngang.

**Điện thoại 375 × 667 (khung = màn hình − thanh dưới):**

```
┌──────────────────────────────────────┐
│ Tổng quan                 VNĐ │ USD │  ← 72px
├━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┤  ← rule 2px
│ Tài sản ròng              27/10/2026 │  ← CDA 16 · Cascadia 15 ink-2
│                                      │
│ 2.470.183.500 ₫                      │  ← CDA Display co giãn (~56px) + ₫ cỡ thân
│ +14.500.000  [+0,6 %]  tháng trước   │  ← Cascadia 15, đủ chữ số; ô Δ
│ +412.500.000 [+20,0 %] 12 tháng trước│
├──────────────────┬───────────────────┤  ← rule ngang 1px + rule dọc 1px
│ Tài sản          │ Nợ                │  ← 2 ô, mỗi ô 2 cột
│ 3.102.500.000    │ −630.000.000      │  ← Cascadia 15; nợ signal
├────────┬────────┬┴───────┬───────────┤
│        │        │        │ ▇▇▇▇▇▇▇▇▇ │  ← 4 khối bậc thang = 4 quý gần nhất
│        │        │ ▇▇▇▇▇▇ │ ▇▇▇▇▇▇▇▇▇ │     (từ Adlytics), cao = phần còn lại
│ ▇▇▇▇▇▇ │ ▇▇▇▇▇▇ │ ▇▇▇▇▇▇ │ ▇▇▇▇▇▇▇▇▇ │     của khung, tối thiểu 96px
│ Q1/26  │ Q2/26  │ Q3/26  │ Q4/26     │  ← Cascadia 12, trong khối, trên-trái
│ 2,31tỷ │ 2,35tỷ │ 2,42tỷ │ 2,47tỷ    │
├────────┴────────┴────────┴───────────┤
│ 01 Tài sản ròng   Cập nhật 17:12     │  ← dòng chân khung
├━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┤
│ Tổng quan  Dòng tiền  Cân đối  Dự báo [+]│
└──────────────────────────────────────┘
```

**Desktop 1440 × 900:**

```
┌ Sổ Tài Sản      Tổng quan  Dòng tiền  Cân đối  Dự báo      VNĐ│USD  [+ Giao dịch] ┐
├───────────────────────────────────────────────────────────────────────────────────┤
│ Tài sản ròng                                       │ Tháng trước                  │
│                                                    │ +14.500.000   [+0,6 %]       │
│                                                    │ 12 tháng trước               │
│                                                    │ +412.500.000  [+20,0 %]      │
│ 2.470.183.500 ₫                                    │ Nợ / tài sản        20,3 %   │
│ (CDA Display ~168px, cột 1–8, neo đáy ô)           │ (cột 9–12)                   │
├───────────────┬───────────────┬───────────────┬───┴───────────────────────────────┤
│ Q1/2026       │ Q2/2026       │ Q3/2026       │ Q4/2026 · hôm nay                 │
│ 2.310.000.000 │ 2.350.000.000 │ 2.420.000.000 │ 2.470.183.500                     │
│ ▇▇▇▇▇▇▇▇▇▇▇▇▇ │ ▇▇▇▇▇▇▇▇▇▇▇▇▇ │ ▇▇▇▇▇▇▇▇▇▇▇▇▇ │ ▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇ │ ← 4 khối, mỗi khối 3 cột
├───────────────┴───────┬───────┴───────────────┴───────────────────────────────────┤
│ Tài sản  3.102.500.000│ Nợ  −630.000.000      │ Tháng 10 còn lại  −11.800.000     │ ← 3 ô, mỗi ô 4 cột
├───────────────────────┴───────────────────────┴───────────────────────────────────┤
│ 01 Tài sản ròng          Theo 5 tài sản, 3 khoản nợ          Cập nhật 17:12 · 27/10 │
└───────────────────────────────────────────────────────────────────────────────────┘
```

Quy tắc của khung 01:

- **Thứ tự đọc:** nhãn → con số → Δ → tài sản/nợ → lịch sử. Con số là phần tử lớn nhất, sáng nhất, và nằm trong nửa trên khung ở mọi kích thước màn hình.
- **Khối bậc thang 4 quý** (thay cho biểu đồ đường ở khung đầu):
  - Mỗi khối là giá trị tài sản ròng ở **cuối quý**, lấy từ snapshot gần ngày cuối quý nhất. Quý hiện tại dùng số hôm nay và ghi "hôm nay".
  - Chiều cao khối tỷ lệ với giá trị, **trục bắt đầu từ 0**. Bậc thang làm từ một nửa trục là nói dối bằng hình.
  - Khối tô `--ink`; phần trống phía trên tô `--fill`. Khối của quý hiện tại có rule 2 px `--ink` ở đỉnh.
  - Quý có giá trị âm: khối tô `--signal`, nằm dưới đường 0. Đường 0 là rule 1 px `--ink`.
  - Thiếu snapshot cho quý nào thì ô đó ghi "—" và "chưa có số"; không nội suy.
  - Nhãn quý và giá trị nằm trong khối, góc trên-trái, như Adlytics. Trên điện thoại dùng `compact`; trên desktop dùng `exact`.
- Bấm khối quý → sang tab Dự báo, biểu đồ cuộn tới quý đó.
- Bấm ô Tài sản hoặc Nợ → sang tab Cân đối. Bấm "Tháng 10 còn lại" → sang tab Dòng tiền.

**Tức thì: hiện số trước, cập nhật sau** `[ngoại suy]` (A4, A13):

1. Mỗi lần tải dữ liệu thành công, lưu `{ netWorth, totalAssets, totalLiabilities, quarters, at }` vào `localStorage` (khóa `nw_last`, bọc try/catch).
2. Lần mở sau, khung 01 vẽ **ngay** từ `nw_last`, trước khi gọi API. Dòng chân khung ghi `Số lúc 17:10 · đang cập nhật` (`--ink-2`).
3. Khi API trả về, thay số và đổi dòng chân thành `Cập nhật 17:12`. **Không làm hiệu ứng** khi số đổi.
4. API lỗi: giữ số cũ, dòng chân ghi `Không cập nhật được · số lúc 17:10 · Thử lại` (chữ `--signal`, "Thử lại" là liên kết).
5. Chưa từng có `nw_last` (lần đầu dùng): hiện skeleton đúng kích thước, như v1.
6. Đăng xuất: xoá `nw_last`. Số tài sản không được ở lại trên máy sau khi đăng xuất.

### 5.1b Tổng quan — khung 02 "Tháng này"

Giữ nội dung của mục "Tháng 10" trong v1, bố cục lại theo khung:

- Desktop: cột 1–4 là Thu / Chi / Còn lại (xếp dọc, CDA Deck 32 `tnum`) và tỷ lệ tiết kiệm. Cột 5–12 là biểu đồ cột 12 tháng, cao bằng phần còn lại của khung.
- Điện thoại: như v1.
- Kết thúc bằng dòng chân "02 Tháng 10 · 31 giao dịch · Cập nhật 17:12".

### 5.2 Dòng tiền (giữ từ v1, đổi bố cục desktop)

- Desktop là một khung chia hai, rule dọc ở giữa:
  - cột 1–4: thanh tháng, chuyển Giao dịch │ Phân tích, Thu/Chi/Còn lại;
  - cột 5–12: sổ giao dịch hoặc phân tích, **cuộn bên trong**.
- Sổ giao dịch: số dùng Cascadia 15, căn phải, đủ chữ số (§3.1).
- Bảng 12 tháng (Phân tích), theo kiểu POSI:
  - cột: Tháng | Thu | Chi | Còn lại | Tiết kiệm;
  - cột Tiết kiệm có ô Δ so với tháng trước;
  - rule 1 px `--ink` mỗi 3 tháng (chia quý).

### 5.3 Cân đối (giữ từ v1, đổi bố cục desktop)

- Đầu khung, toàn bề ngang: "Tài sản ròng" và con số `exact` cỡ title (CDA Deck 32 `tnum`), rồi thanh phân bổ cao 16 px chạy **hết bề ngang 12 cột**.
- Bên dưới chia đôi, rule dọc ở giữa: Tài sản ở cột 1–6, Nợ ở cột 7–12. Mỗi bên cuộn bên trong trên desktop.
- Tiêu đề cột ghi `Giá trị, ₫` và `Còn lại, ₫`. Mọi số dùng Cascadia, đủ chữ số.

### 5.4 Dự báo (giữ từ v1, đổi bố cục)

- Khung 01: biểu đồ đường (thực tế + dự báo) cao bằng phần còn lại của khung, toàn bề ngang. Đây là nơi biểu đồ đường chuyển tới sau khi rời Tổng quan.
- Khung 02: bảng dự báo (cột 1–8) và lịch trả nợ (cột 9–12), rule dọc ở giữa.
- Cài đặt: khung riêng cuối cùng, chiếm cột 1–6.

### 5.5 Sheet, ô nhập, đăng nhập (giữ từ v1)

Chỉ đổi họ chữ:
- ô nhập số tiền: Cascadia 32/40 (cỡ title);
- ô nhập chữ: CDA Text 16.

Màn đăng nhập là một khung toàn màn hình:
- "Sổ Tài Sản" dùng CDA Display, cỡ co giãn theo §3.2 nhưng trần 96 px, neo góc dưới-trái của nửa trên;
- form nằm ở cột 1–4 trên desktop.

### 5.6 Hành động khó quay lại (chốt 05/12/2026)

Xoá, ẩn, đóng khoản gửi, tất toán trước hạn, xoá nợ, đảo bút toán, lưu trữ mục tiêu. **Không dùng đỏ**: `--signal` giữ một nghĩa là tiền đi ra hoặc tiền đang nợ (§2.1). Thay vào đó, ba dấu hiệu:

1. **Vùng riêng.** Đặt cuối khối, sau một rule 2 px `--ink` (`.danger`), có đề mục nói việc ("Xoá hoặc ẩn", "Xoá nợ"). Không trộn với các form thường phía trên.
2. **Nhãn nói rõ việc và đối tượng.** "Xoá Techcom CD", không phải "Xoá" hay "OK".
3. **Bấm hai lần.** Lần đầu nút đổi thành "Bấm lần nữa để …" kèm một dòng hệ quả cỡ M `--ink-2`; sau 5 giây không bấm thì trở lại. Không dùng hộp `confirm` của trình duyệt.

---

## 6. Những thứ bị cấm (giữ từ v1, bổ sung)

- Mọi điều cấm của v1: bo góc > 2 px, hộp viền, bóng, blur, gradient, emoji, màu ngoài 7 token, uppercase + letter-spacing.
- **Mới:** rút gọn số ở bất kỳ chỗ nào ngoài trục biểu đồ và ô Δ.
- **Mới:** count-up, chạy số, hiệu ứng khi số đổi.
- **Mới:** nền màu toàn khung (xanh của Adlytics, vàng của Holographik).
- **Mới:** dùng CDA Independence cho cột số, hoặc Cascadia Mono cho lời. Mỗi họ chỉ một nghĩa.
- **Mới:** dùng `SRFF 10` (Display) ở cỡ dưới 48 px.
- **v2.1:** chữ không phải số ở cỡ 32; `--ink-2` ở cỡ 16 ngoài tab chưa chọn và link; độ đậm 700 ngoài ba nghĩa Đề mục / Tổng / Đang chọn (và nút); khoảng đề mục → nội dung lớn hơn 12 px.

---

## 7. Danh sách kiểm tra trước khi merge (giữ từ v1, bổ sung)

- [ ] Mở app với `nw_last` có sẵn: con số tài sản ròng hiện ở **frame đầu tiên**, trước khi API trả về. Kiểm bằng cách throttle mạng xuống "Slow 3G".
- [ ] Con số tài sản ròng đủ chữ số, một dòng, không tràn ở 320, 375, 768, 1280, 1920 px; cỡ là bội số của 8.
- [ ] Không còn chuỗi `tỷ`/`tr` ngoài trục biểu đồ và ô Δ (grep `compact(` chỉ xuất hiện trong charts và DeltaChip).
- [ ] Mọi phần tử số cỡ thân dùng `--font-mono`; mọi phần tử lời dùng `--font-text`.
- [ ] Desktop 1440 × 900: khung 01 vừa đúng một màn hình, không có thanh cuộn ngang, không có khoảng trống hai bên ngoài lề 48 px.
- [ ] Khối bậc thang có trục từ 0; quý thiếu dữ liệu ghi "—".
- [ ] Đăng xuất xoá `nw_last`.
- [ ] Có file giấy phép OFL cho cả hai font trong `app/fonts/` (và `mobile/assets/fonts/`).
- [ ] **v2.1, thử mờ mắt:** nheo mắt hoặc blur ảnh chụp 4 px. Phải còn thấy đúng thứ tự: hero → figure → đề mục → nội dung. Meta phải biến mất trước tiên.
- [ ] **v2.1, thử xóa màu:** chụp thang xám. Nhãn và giá trị vẫn phải phân biệt được bằng cỡ, không chỉ bằng độ xám.
- [ ] **v2.1, tiếng Việt ở cỡ 12:** in chuỗi `Ặ Ẫ Ể Ợ Ữ Ỳ Ở Ừ` ở 12/16, màn 1x và 2x. Nếu dấu chạm dòng trên thì nâng `--t-micro` lên 13 (đổi một token), không đổi cấu trúc.
- [ ] **v2.1:** grep `--w-strong`: mỗi chỗ dùng phải gọi tên được một trong ba nghĩa (Đề mục / Tổng / Đang chọn) hoặc là `.btn`.
- [ ] **v2.1:** tab đổi trạng thái không làm các tab bên cạnh xê dịch (đo bằng `getBoundingClientRect` trước và sau).
- [ ] Mọi mục của checklist v1: tương phản, vùng chạm 48 px, 3 chạm để thêm giao dịch, overlay lưới (`?grid`, cập nhật thành 12 cột tràn bề ngang).

---

## 8. Tóm tắt một dòng

Một màn hình, một con số, đủ chữ số. Chữ của Dinh Độc Lập cho lời, chữ của máy cho số; rule dọc và rule ngang thay cho hộp. Không nhàm, nhưng cũng không phải giải trí.

---

## 9. Nhật ký implement

### 2026-10-27 — v1 web xong; Flutter chưa làm

Lệch khỏi spec v1, có lý do, áp dụng cho cả Flutter:

1. **Nút + nằm trong tab bar** (ô thứ 5, 48 × 48), không nổi phía trên. Khi nổi, nó che cột số căn phải lúc cuộn. Pragmatics thắng.
2. **Thu / Chi / Còn lại xếp thành 3 dòng khi màn < 600 px.** Ba số cỡ title không vừa 4 cột của điện thoại 375 px.
3. ~~Thanh tháng không cho đi tới tháng tương lai.~~ **Đã bỏ ngày 27/10/2026**, xem mục "Giao dịch dự kiến" bên dưới.
4. **Kéo-thả sắp xếp tài sản chưa có trên web.** API `POST /api/assets/reorder` đã sẵn.

Cấu trúc web v1: token `src/styles/tokens.css`; primitive `src/styles/ui.css`, `src/components/ui.jsx`; định dạng số `src/lib/format.js` (+ test); phép tính `src/lib/finance.js` (+ test). Chạy test: `npm test`.

### 2026-10-27 — v2 web xong (§10 bước 1–5); Flutter chưa làm

Lệch khỏi spec v2, có lý do, áp dụng cho cả Flutter:

1. **Figure cỡ 32 dùng Deck (`SRFF 5`), không phải Display.** Bản §2.2 đầu tiên mâu thuẫn với §6 (cấm `SRFF 10` dưới 48 px). §6 có lý do thực dụng nên thắng; §2.2 đã sửa.
2. **Nhãn và giá trị của khối quý nằm trên vùng vẽ, không nằm trong khối.** Khối tô `--ink` (gần trắng ở chế độ tối); chữ đặt lên khối sẽ phải đảo màu theo chiều cao từng khối. Quý hiện tại được đánh dấu bằng rule 2 px ở đỉnh ô; chữ "· hôm nay" chỉ hiện trên desktop.
3. **Dòng chân khung chỉ ghi giờ khi là hôm nay** ("Cập nhật 17:48"). Ngày đã có ở đầu khung; trên điện thoại dòng chân phải vừa một dòng.
4. **Font được subset và giới hạn trục** (`scripts/subset-fonts.py`): CDA chỉ giữ `wght` 400–600 và `SRFF` 2–10, bỏ `slnt`; Cascadia subset đổi tên family thành "NW Mono" theo RFN của OFL. Tổng 1,1 MB → 101 KB woff2. Nguồn trong `fonts/` giữ nguyên.
5. **Màn đăng nhập dùng cỡ cố định** `min(96px, 1/6 bề ngang)` thay vì đo co giãn như con số tài sản ròng; tên app không thay đổi độ dài.
6. Kéo-thả sắp xếp tài sản vẫn chưa có trên web (như v1).

Cấu trúc web v2 để Flutter đối chiếu:

- Token: `src/styles/tokens.css` (tối là bản gốc). Primitive: `src/styles/ui.css`, `src/components/ui.jsx` (`Frame`, `FitNumber`, `DeltaChip`, `Figure`, `Amount`).
- Định dạng số: `src/lib/format.js` — `formatExact`, `formatCompact`, `formatStamp`; bảng tham chiếu trong `format.test.js`.
- Tổng quan: `overviewSummary` và `quarterEnds` trong `src/lib/finance.js`; cache máy `src/lib/lastKnown.js` (khóa `nw_last`, xoá khi đăng xuất).
- Font: `app/fonts/*.woff2` + `*-OFL.txt`. Chạy lại subset: `python3 scripts/subset-fonts.py` (cần `fonttools`, `brotli`).
- Test: `npm test` (24 test). Overlay lưới: `?grid`.

### 2026-10-27 — Giao dịch dự kiến (tháng tương lai)

Người dùng cần ghi trước những khoản sẽ chi để sắp xếp. Luật:

1. Thanh tháng đi được tới mọi tháng tương lai; ô ngày không có giới hạn trên.
2. **Giao dịch có ngày sau hôm nay là "dự kiến"** (`isPlanned` trong `src/lib/finance.js`). Hôm nay không tính là dự kiến.
3. Tổng tháng (Thu / Chi / Còn lại, tỷ lệ tiết kiệm, "Tháng này còn lại" ở Tổng quan) **gộp cả khoản dự kiến**, vì đó là mục đích của việc sắp xếp trước. Đổi lại, phần dự kiến luôn được nói rõ:
   - dòng "Trong đó dự kiến · n giao dịch chưa tới ngày" dưới tỷ lệ tiết kiệm, chỉ hiện khi n > 0;
   - tiêu đề ngày có hậu tố "· dự kiến" (`--ink-2`);
   - mỗi dòng giao dịch có metadata "Dự kiến" đứng trước ghi chú.
4. Màu không đổi: khoản chi dự kiến vẫn là `--signal` với dấu `−`. "Dự kiến" là trạng thái thời gian, nói bằng chữ, không bằng màu thứ hai.
5. Khi xem một tháng khác tháng hiện tại có link "+ Thêm giao dịch tháng N", điền sẵn ngày 1 của tháng đó. Nút + chung vẫn mặc định là hôm nay.
6. Tài sản ròng, snapshot và dự báo **không** dùng giao dịch dự kiến; chúng đọc số dư tài sản và nợ, không đọc sổ giao dịch.

### 2026-10-29 — v2.1: sửa phân cấp chữ (chỉ spec, chưa implement)

Người dùng thấy giao diện tốt về cấu trúc nhưng phân cấp thông tin của chữ chưa rõ. Nguyên nhân tìm được: gần như cả ứng dụng nằm trên một cỡ 16, phân cấp chỉ dựa vào độ đậm hẹp (420/600) và màu `--ink-2`; một độ đậm mang tám nghĩa; tiêu đề mobile trùng dáng với con số. Chi tiết và cách sửa ở **§2.7**. Đã đọc từ `src/styles/*.css` và JSX, **chưa xem bản dựng trên màn hình**; các con số độ đậm và cỡ 12 cho tiếng Việt cần được kiểm bằng mắt (§7).

---

## 10. Danh sách việc cho người implement (v1 → v2)

Thứ tự làm theo rủi ro, việc chạm vào con số làm trước:

1. **Định dạng số** (`src/lib/format.js` + test): thay bảng tham chiếu bằng §3.1; bỏ chế độ `table` (triệu); thêm `formatExact`, `formatCompact`; cập nhật mọi chỗ gọi `m.table`/`m.display`. *Chặn mọi bước sau.*
2. **Font:** chép file và giấy phép vào `app/fonts/`; `next/font/local`; token `--font-text`, `--font-mono`, `--t-mono: 15px`; class `.num` chuyển sang `--font-mono`; ba class cỡ quang học `.opsz-text/.opsz-deck/.opsz-display`.
3. **Lưới toàn màn hình:** bỏ max-width; 12 cột tràn bề ngang, lề 48; điều hướng desktop lên thanh trên (§4.3); thêm component `Frame` (cao 100svh/100dvh, có dòng chân §4.4) và `Cell` (ô có rule dọc).
4. **Khung 01 Tổng quan:** `FitNumber` (§3.2), `DeltaChip` (§2.5), `QuarterSteps` (§5.1, cần hàm `quarterEnds(snapshots, netWorth)` trong `finance.js` + test), cache `nw_last`.
5. **Khung 02 Tổng quan, Dòng tiền, Cân đối, Dự báo:** bố cục theo §5.1b–§5.4; cuộn trong ô trên desktop.
6. **Flutter:** sau khi web v2 ổn định, theo cùng spec.

Ước lượng: bước 1–2 khoảng nửa ngày; bước 3–4 khoảng một ngày; bước 5 khoảng một ngày.
