# Triển khai: Supabase + Vercel + sao lưu

Tài liệu cho giai đoạn 1b. Các bước đánh dấu **[tay]** cần đăng nhập Supabase, Vercel hoặc GitHub: bạn tự làm, không giao cho agent.

## 0. Ba role, ba chuỗi kết nối

| Role | Dùng cho | Quyền | Chuỗi kết nối ở đâu |
|---|---|---|---|
| `wm_owner` | `npm run db:migrate`, `db:seed`, `db:check` | Sở hữu mọi bảng, hàm, trigger `wm_` | `MIGRATION_DATABASE_URL`, chỉ trong `.env.local` trên máy bạn |
| `wm_app` | App trên Vercel | DML tối thiểu: không `DELETE`, `TRUNCATE`, DDL; không sở hữu gì | `DATABASE_URL`, trên Vercel và `.env.local` |
| `wm_backup` | `pg_dump` hằng tuần | Chỉ `SELECT` | `BACKUP_DATABASE_URL`, secret của GitHub Actions |

Qua pooler của Supabase, username có dạng `<role>.<project-ref>`, ví dụ `wm_app.abcdefghijklmnop`. Kết nối trực tiếp (`db.<ref>.supabase.co`) dùng tên role trơn.

- **Transaction pooler, cổng 6543:** cho app. postgres.js đặt `prepare: false`.
- **Session pooler, cổng 5432:** cho migrate và `pg_dump`. Hỗ trợ IPv4; kết nối trực tiếp chỉ có IPv6 nếu không mua add-on.

```
DATABASE_URL=postgres://wm_app.<ref>:<pass>@aws-<n>-<region>.pooler.supabase.com:6543/postgres
MIGRATION_DATABASE_URL=postgres://wm_owner.<ref>:<pass>@aws-<n>-<region>.pooler.supabase.com:5432/postgres
BACKUP_DATABASE_URL=postgres://wm_backup.<ref>:<pass>@aws-<n>-<region>.pooler.supabase.com:5432/postgres
```

Lấy `<ref>`, `<n>` và `<region>` trong Supabase: **Connect** (nút trên cùng) → Connection string. Chép đúng host: số cụm `aws-<n>` khác nhau giữa các project, đừng tự đoán `aws-0`. Ở đó thay `postgres.<ref>` bằng tên role tương ứng.

Mật khẩu role chỉ gồm chữ và số (lệnh ở bước 1 sinh đúng như vậy). Ký tự như `@ # % / ?` làm hỏng URL nếu không mã hoá. Đừng nhầm với mật khẩu `postgres` của project.

App từ chối khởi động nếu `DATABASE_URL` đăng nhập bằng `wm_owner`, `postgres`, `supabase_admin` hoặc `service_role`.

## 1. Tạo mật khẩu

Trên máy bạn, tạo ba mật khẩu ngẫu nhiên, cộng mật khẩu Basic Auth và `CRON_SECRET`:

```sh
for n in wm_owner wm_app wm_backup AUTH_PASSWORD CRON_SECRET; do
  printf '%s=%s\n' "$n" "$(openssl rand -base64 36 | tr -d '/+=' | cut -c1-40)"
done
```

Lưu vào trình quản lý mật khẩu. Không dán vào chat, issue hay commit nào.

## 2. Tạo role trên Supabase [tay]

Supabase → **SQL Editor**, chạy bằng role mặc định `postgres` (thay ba mật khẩu):

```sql
create role wm_owner  login password '<mật khẩu wm_owner>'  nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
create role wm_app    login password '<mật khẩu wm_app>'    nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
create role wm_backup login password '<mật khẩu wm_backup>' nosuperuser nocreatedb nocreaterole noinherit nobypassrls;

-- drizzle tạo schema nếu chưa có (CREATE SCHEMA IF NOT EXISTS) nên cần CREATE trên database.
grant create on database postgres to wm_owner;
revoke create on schema public from public;
grant usage, create on schema public to wm_owner;
grant usage on schema public to wm_app, wm_backup;

-- Kiểm tra: ba dòng, cột cuối đều false.
select rolname, rolsuper or rolbypassrls or rolcreaterole or rolcreatedb as privileged
from pg_roles where rolname like 'wm\_%';
```

Không `grant wm_owner to` bất kỳ role nào. `db:check` sẽ báo lỗi nếu `wm_app` hoặc `wm_backup` là thành viên của `wm_owner`.

## 3. Tắt Data API [tay]

Supabase → **Project Settings → Data API** (bản mới: **Integrations → Data API**): tắt **Enable Data API**.

Lý do: `service_role` (có trong khoá API) vượt được RLS. Migration `0003` đã thu quyền của `anon` và `authenticated` trên bảng `wm_`, nhưng tắt hẳn Data API thì không còn đường REST hay GraphQL nào vào DB.

WealthMetrics cần một project Supabase riêng: không dùng chung với app khác, vì tắt Data API sẽ làm hỏng app đó, và migration, `pg_dump` giả định schema `public` chỉ có đối tượng của WealthMetrics.

Nên làm thêm: **Database → Network Restrictions**, chỉ cho IP bạn dùng. Nhưng Vercel và GitHub Actions không có IP cố định, nên chỉ bật khi đã có cách cho phép hai bên đó.

## 4. Migrate và seed bằng `wm_owner` [tay, trên máy bạn]

Thêm `MIGRATION_DATABASE_URL` vào `.env.local`, rồi chạy:

```sh
npm run db:migrate   # drizzle/0000–0004: bảng, trigger, audit, RLS, tách role
npm run db:seed      # 2 sổ, cây tài khoản; chạy lại không sinh thêm
npm run db:check     # phải in "roles, grants, RLS: ĐẠT"
```

Migration `0004` dừng ngay nếu thiếu một trong ba role, hoặc nếu bạn chạy bằng role khác `wm_owner`.

Seed tạm tắt `FORCE ROW LEVEL SECURITY` rồi bật lại, trong cùng một transaction: session khác không bao giờ thấy bảng ở trạng thái tắt FORCE. Đây là chốt an toàn với chính owner, không phải ranh giới bảo mật, vì owner luôn tự `ALTER` được bảng của mình. Vì vậy chuỗi `wm_owner` chỉ nằm trên máy bạn.

Sau khi xong, có thể xoá `MIGRATION_DATABASE_URL` khỏi `.env.local` và chỉ thêm lại khi có migration mới.

## 5. Vercel [tay]

1. **Import** repo trên Vercel. Framework: Next.js. Không cần đổi lệnh build.
2. **Settings → Environment Variables**, môi trường Production (Preview chỉ thêm nếu bạn thật sự dùng):

   | Biến | Giá trị |
   |---|---|
   | `DATABASE_URL` | chuỗi `wm_app`, transaction pooler 6543 |
   | `AUTH_USERNAME` | tên đăng nhập Basic Auth |
   | `AUTH_PASSWORD` | mật khẩu dài ngẫu nhiên (bước 1) |
   | `CRON_SECRET` | chuỗi ngẫu nhiên (bước 1), ít nhất 16 ký tự; từ giai đoạn 2a dùng cho `/api/cron/recurring` (lịch trong `vercel.json`, 06:00 giờ VN) |

   **Không bao giờ** thêm `MIGRATION_DATABASE_URL` hay `BACKUP_DATABASE_URL` lên Vercel.
3. **Settings → Functions → Function Region:** chọn cùng vùng với Supabase (ví dụ Seoul `icn1` nếu DB ở `ap-northeast-2`, Singapore `sin1` nếu ở `ap-southeast-1`).
4. Deploy, rồi kiểm tra:
   - không có mật khẩu → `401`; sai mật khẩu → `401`; đúng → trang Tổng quan;
   - nhập một bút toán thử, đảo nó, xem số dư về như cũ.

### Vercel Firewall: giới hạn tốc độ cho toàn site [tay]

Khoá IP trong `proxy.ts` chỉ giữ trong bộ nhớ từng instance, nên chỉ là lớp phụ. Lớp chặn thật nằm ở Vercel Firewall.

Project → **Firewall → Configure → + New Rule**:

- **Name:** `rate-limit-all`
- **If:** `Request Path` `starts with` `/`
- **Then:** `Rate Limit`, Fixed Window, **60 giây**, **120 request** mỗi IP; khi vượt: **Deny** (429), hoặc Challenge nếu gói của bạn có
- **Save**, rồi **Review Changes → Publish**

Một người dùng thật hiếm khi vượt 120 request/phút. Nếu gói Vercel của bạn giới hạn số luật hoặc cửa sổ thời gian, giữ đúng một luật này cho toàn site.

Nên bật thêm trong Firewall → Bot Management: **Attack Challenge Mode** khi thấy bị dò mật khẩu.

## 6. Sao lưu hằng tuần [tay: khoá và secret]

Workflow `.github/workflows/backup.yml` chạy lúc 02:00 sáng thứ Hai giờ Việt Nam, và chạy tay được.

Workflow chạy `scripts/backup.sh`:
1. đếm số dòng, tính tổng theo loại tiền;
2. chạy `pg_dump` bằng `wm_backup`;
3. đếm lại; nếu số liệu đổi giữa chừng thì báo lỗi;
4. gói bản dump cùng `manifest.json`, mã hoá bằng `age`;
5. lưu thành artifact, giữ 90 ngày.

Vì sao đọc được qua FORCE RLS: `wm_backup` không phải owner, có policy `FOR SELECT` trên mọi bảng `wm_`, và `pg_dump` chạy với `--enable-row-security`. Đây là Postgres chuẩn, Supabase không chặn.

**Cài một lần:**

1. Tạo cặp khoá trên máy bạn:
   ```sh
   brew install age
   mkdir -p ~/.config/age && age-keygen -o ~/.config/age/wealthmetrics.txt
   age-keygen -y ~/.config/age/wealthmetrics.txt   # in ra public key age1…
   ```
   Chép file khoá bí mật `~/.config/age/wealthmetrics.txt` vào trình quản lý mật khẩu. Mất file này thì không giải mã được bản sao lưu nào.
2. GitHub → repo → **Settings → Secrets and variables → Actions → New repository secret**:
   - `BACKUP_DATABASE_URL`: chuỗi `wm_backup`, session pooler 5432;
   - `AGE_RECIPIENT`: public key `age1…`.
3. Đẩy code lên GitHub. Vào **Actions → backup → Run workflow** để chạy thử lần đầu.

Lưu ý: artifact của repo public thì ai đọc được repo cũng tải được. File đã mã hoá, nhưng repo này nên để private.

**Khôi phục thử, mỗi tháng một lần và ngay sau lần chạy đầu:**

```sh
# Actions → lần chạy backup → Artifacts → tải về rồi giải nén zip
npm run backup:restore -- ~/Downloads/wealthmetrics-…tar.age            # khoá mặc định ~/.config/age/wealthmetrics.txt
npm run backup:restore -- <file> --identity <khoá> --drop                 # xoá DB khôi phục sau khi kiểm
```

Script làm các bước:
1. giải mã;
2. tạo DB trống `wm_restore_<thời điểm>` trên Postgres local;
3. chạy `pg_restore --exit-on-error`;
4. so nội dung với manifest: số dòng từng bảng, số bút toán posted, tổng theo loại tiền;
5. chạy `scripts/sql/verify-ledger.sql`: mọi bút toán ≥ 2 dòng và cân theo (sổ, loại tiền); mọi sổ cân theo loại tiền; trigger còn đủ và đang bật; FORCE RLS trên mọi bảng.

Exit code khác 0 nghĩa là có kiểm tra không đạt.

**Sao lưu của Supabase:** gói Free không có bản sao lưu tải về được. Từ gói Pro có bản hằng ngày; muốn khôi phục về thời điểm bất kỳ thì cần add-on PITR. Nên dùng cả hai: Supabase để khôi phục nhanh, file `age` để còn dữ liệu nếu mất cả tài khoản Supabase.

### Khôi phục thật vào project mới

1. Làm lại bước 2 và 3 trên project mới.
2. Giải mã và giải nén bằng tay:
   ```sh
   age -d -i ~/.config/age/wealthmetrics.txt -o backup.tar <file>
   tar -xf backup.tar
   ```
3. Chạy:
   ```sh
   pg_restore --no-owner --role=wm_owner --exit-on-error -d "$MIGRATION_DATABASE_URL" dump.pgc
   ```
   Bản dump đã có cả bảng `drizzle_migrations`, nên các migration sau vẫn chạy tiếp đúng chỗ.
4. Chạy `npm run db:check`, rồi đổi `DATABASE_URL` trên Vercel sang project mới.

## 7. Xoay mật khẩu

Cả ba role đều đổi trong Supabase SQL Editor bằng `postgres`:

```sql
alter role <role> password '<mật khẩu mới>';
```

Supavisor kiểm mật khẩu khi mở kết nối mới; kết nối đang mở vẫn chạy cho tới khi đóng.

| Role | Sau khi đổi |
|---|---|
| `wm_app` | Vercel → Environment Variables: sửa `DATABASE_URL` → **Redeploy**. Ứng dụng gián đoạn vài giây giữa lúc đổi và lúc deploy xong; muốn tránh thì tạo thêm role `wm_app2` cùng quyền rồi chuyển dần (cần thêm policy, nên làm qua migration). |
| `wm_backup` | GitHub secret `BACKUP_DATABASE_URL` → chạy tay workflow một lần để thử. |
| `wm_owner` | Sửa `MIGRATION_DATABASE_URL` trong `.env.local`. Chạy `npm run db:check`. |
| Basic Auth | Vercel: sửa `AUTH_PASSWORD` → Redeploy. |
| `CRON_SECRET` | Vercel: sửa biến → Redeploy. Vercel Cron tự gửi giá trị mới. |
| Khoá `age` | Tạo cặp mới, thay `AGE_RECIPIENT`. **Giữ khoá cũ** để còn mở được các bản sao lưu cũ. |

Nên xoay khi nghi lộ (chuỗi kết nối dán nhầm chỗ, máy mất), và tối thiểu mỗi năm một lần.

## 8. Danh sách việc làm tay

- [ ] Bước 1: tạo năm mật khẩu ngẫu nhiên, lưu vào trình quản lý mật khẩu.
- [ ] Bước 2: SQL Editor trên Supabase: tạo `wm_owner`, `wm_app`, `wm_backup`, cấp quyền schema.
- [ ] Bước 3: tắt Data API.
- [ ] Bước 4: `.env.local` có `MIGRATION_DATABASE_URL` và `DATABASE_URL` (wm_app) → `npm run db:migrate && npm run db:seed && npm run db:check`.
- [ ] Bước 5: Vercel: import repo, đặt `DATABASE_URL`, `AUTH_USERNAME`, `AUTH_PASSWORD`, `CRON_SECRET`; chọn region; deploy; thử 401/200.
- [ ] Bước 5: Vercel Firewall: luật `rate-limit-all`, publish.
- [ ] Bước 6: tạo khoá `age`, cất khoá bí mật; thêm secret `BACKUP_DATABASE_URL` và `AGE_RECIPIENT` trên GitHub; repo để private.
- [ ] Bước 6: đẩy code (`git push`), chạy tay workflow `backup`, tải artifact, `npm run backup:restore -- <file> --drop`, thấy "bất biến ĐẠT".
- [ ] Đặt lịch nhắc hằng tháng: khôi phục thử bản sao lưu mới nhất.
