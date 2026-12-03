#!/usr/bin/env bash
# Encrypted logical backup of the WealthMetrics schema (docs/DEPLOY.md §Sao lưu).
#
#   BACKUP_DATABASE_URL  role wm_backup (SELECT only, reads through FORCE RLS via its policy)
#   AGE_RECIPIENT        age public key ("age1…"); the private key never leaves your machine
#   OUT_DIR              where to write the .age file (default: ./backups)
#
# Output: $OUT_DIR/wealthmetrics-<UTC time>.tar.age, a tar of dump.pgc (pg_dump custom format)
# and manifest.json (row counts and per-commodity totals, checked again on restore).
# Nothing unencrypted is left behind.
set -euo pipefail

: "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is not set}"
: "${AGE_RECIPIENT:?AGE_RECIPIENT is not set}"
OUT_DIR="${OUT_DIR:-backups}"
HERE="$(cd "$(dirname "$0")" && pwd)"

for tool in pg_dump psql age tar; do
  command -v "$tool" >/dev/null || { echo "backup: $tool not found" >&2; exit 1; }
done

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
umask 077

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT_DIR"
out="$OUT_DIR/wealthmetrics-$stamp.tar.age"

manifest() {
  psql "$BACKUP_DATABASE_URL" --no-psqlrc -v ON_ERROR_STOP=1 -At -f "$HERE/sql/manifest.sql"
}

before="$(manifest)"

# --enable-row-security: wm_backup is not the owner, so it reads through its RLS policy.
pg_dump "$BACKUP_DATABASE_URL" \
  --format=custom --compress=9 \
  --schema=public \
  --enable-row-security \
  --no-subscriptions --no-publications \
  --file="$work/dump.pgc"

after="$(manifest)"
if [[ "$before" != "$after" ]]; then
  echo "backup: the ledger changed while dumping; run again" >&2
  echo "  before: $before" >&2
  echo "  after:  $after" >&2
  exit 1
fi

server_version="$(psql "$BACKUP_DATABASE_URL" --no-psqlrc -At -c 'show server_version')"
dump_version="$(pg_dump --version)"
cat >"$work/manifest.json" <<JSON
{"created_at":"$stamp","server_version":"$server_version","pg_dump":"$dump_version","ledger":$after}
JSON

tar -C "$work" -cf "$work/backup.tar" dump.pgc manifest.json
age --encrypt --recipient "$AGE_RECIPIENT" --output "$out" "$work/backup.tar"

echo "backup: wrote $out ($(wc -c <"$out" | tr -d ' ') bytes)"
echo "backup: $after"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "file=$out" >>"$GITHUB_OUTPUT"
fi
