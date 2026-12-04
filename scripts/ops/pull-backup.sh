#!/bin/bash
# Take an encrypted copy of the production database to this machine and prove it restores.
# Reads production only (pg_dump and row counts). The temporary restored copy holds real data and is always deleted.
#
#   BACKUP_RECIPIENT=age1... AGE_IDENTITY=~/key.txt PROJECT_ID=<railway project id> \
#     RAILWAY_DIR=<folder linked to the project> scripts/ops/pull-backup.sh
#
# No password is read or passed: access is the operator's own railway login. The dump is encrypted in the pipe and is never
# written in the clear. The restore test does write a plaintext database under a mode-700 /tmp directory until it is removed.
#
# Needs: railway CLI (logged in), age, PostgreSQL 17 client and server tools.
set -euo pipefail
umask 077
: "${BACKUP_RECIPIENT:?age public key to encrypt to}" "${AGE_IDENTITY:?age private key file, for the restore test}"
RAILWAY_DIR=${RAILWAY_DIR:-$PWD}
OUT_DIR=${OUT_DIR:-$HOME/nook-backups}
PGBIN=${PGBIN:-/opt/homebrew/opt/postgresql@17/bin}
: "${PROJECT_ID:?Railway project id the folder must be linked to}"
PORT=${RESTORE_PORT:-5499}
[ -r "$AGE_IDENTITY" ] || { echo "cannot read AGE_IDENTITY" >&2; exit 1; }
[ "$(df -k "$HOME" | awk 'NR==2 {print $4}')" -gt 3145728 ] || { echo "less than 3 GiB free: not starting" >&2; exit 1; }
cd "$RAILWAY_DIR"
linked=$(railway status --json | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["id"])')
[ "$linked" = "$PROJECT_ID" ] || { echo "wrong Railway project: $linked" >&2; exit 1; }

# A killed run (kill -9, power loss) cannot clean up after itself, and its leftover holds real data.
leftover=$(find /tmp/ -maxdepth 1 -name 'nkr.*' -print -quit)
[ -z "$leftover" ] || { echo "a previous restore directory remains: $leftover . Stop its database, delete it, then retry." >&2; exit 1; }
mkdir -p "$OUT_DIR"
OUT="$OUT_DIR/nook-manual-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
T=$(mktemp -d /tmp/nkr.XXXXXX)
ok=0
trap 'exit 130' INT TERM HUP
cleanup() {
  "$PGBIN/pg_ctl" -D "$T/data" -m immediate stop >/dev/null 2>&1 || true
  case "$T" in /tmp/nkr.*) rm -rf "$T" ;; esac
  [ "$ok" = 1 ] || { [ -f "$OUT" ] && mv "$OUT" "$OUT.UNVERIFIED"; echo "FAILED: no verified backup was produced" >&2; }
}
trap cleanup EXIT

# Run a command on the database service and keep only what is between the markers.
remote() {
  railway ssh -s postgres-17 -e production -- "echo NOOK\"\"BEGIN; $1 && echo NOOK\"\"END" </dev/null 2>/dev/null |
    perl -ne 's/\e\[[0-9;?]*[a-zA-Z]//g; s/\r//g; if(/NOOKEND/){$e=1;$on=0} print if $on && /\S/; $on=1 if /NOOKBEGIN/; END{exit($e?0:1)}'
}
PSQL_REMOTE='PAGER=cat psql -P pager=off -X -At -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d nook'
COUNTS="select table_name||'='||(xpath('/row/c/text()', query_to_xml(format('select count(*) c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1"

echo "1/4 downloading and encrypting"
remote 'pg_dump -U "${POSTGRES_USER:-postgres}" -d nook -Fc | base64' | grep -E '^[A-Za-z0-9+/=]+$' | base64 -d |
  age -r "$BACKUP_RECIPIENT" -o "$OUT"

echo "2/4 restoring into a temporary local database"
"$PGBIN/initdb" -D "$T/data" -U postgres -E UTF8 --auth=trust >/dev/null
"$PGBIN/pg_ctl" -D "$T/data" -l "$T/log" -o "-c listen_addresses='' -k $T -p $PORT -c timezone=UTC" -w start >/dev/null
"$PGBIN/createdb" -h "$T" -p "$PORT" -U postgres restored
age -d -i "$AGE_IDENTITY" "$OUT" |
  "$PGBIN/pg_restore" -h "$T" -p "$PORT" -U postgres -d restored --no-owner --no-privileges --exit-on-error

echo "3/4 comparing row counts with production (do not enter data while this runs)"
B64=$(printf '%s' "$COUNTS" | base64 | tr -d '\n')
remote "echo $B64 | base64 -d | $PSQL_REMOTE" | grep -E '^[a-z_]+=[0-9]+$' | LC_ALL=C sort >"$T/live"
"$PGBIN/psql" -h "$T" -p "$PORT" -U postgres -d restored -XAt -v ON_ERROR_STOP=1 -c "$COUNTS" | LC_ALL=C sort >"$T/restored"
[ -s "$T/live" ] || { echo "could not read production counts" >&2; exit 1; }
diff "$T/live" "$T/restored" || { echo "row counts differ" >&2; exit 1; }

echo "4/4 recording"
ok=1
sum=$(shasum -a 256 "$OUT" | cut -d' ' -f1)
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $(basename "$OUT") sha256=$sum tables=$(wc -l <"$T/live" | tr -d ' ') restore=ok" >>"$OUT_DIR/verified.log"
echo "OK: $OUT"
echo "sha256 $sum. Copy this file off this machine; keep the key somewhere else."
