#!/usr/bin/env bash
# Secondary logical backups only. No scheduler or Railway storage is provisioned here.
# Required: BACKUP_DB_HOST/NAME/USER/PASSWORD, DB_CA_PEM, AGE_RECIPIENTS, BACKUP_DIR,
# BACKUP_EXPECTED_MIGRATIONS_SHA256; non-rehearsal runs also require BACKUP_STORAGE_APPROVAL
# and Railway's RAILWAY_VOLUME_MOUNT_PATH. No private encryption identity belongs on this job.
# Approved SQL authority: ../verify_privileges.sql (copied unchanged into the image).
# Each published directory contains an encrypted artifact and its manifest. Pending directories
# are never recovery points. A crash can leave a lock/pending directory: fail closed, do not auto-unlock.
# Interruption behavior at each publication stage (see the publish step below):
#  before/after file sync, after staging-directory sync, during rename: nothing is visible under a
#   nook-* name (rename(2) is all-or-nothing); a complete or partial .pending.* directory may remain.
#  after rename, before parent-directory sync: the complete, already-synced pair may or may not survive
#   a power loss; this run never reports success or sends a heartbeat, and the lock stays.
# Atomic visibility (one rename) and crash durability (ordered fsyncs) are separate guarantees.
# Trusted digest: SHA-256 is computed over age's output stream, BEFORE the bytes reach the volume, and printed
# to stdout as one `NOOK-ARTIFACT-DIGEST v1 ...` line. The manifest lives beside the artifact and is NOT a trust
# anchor. The printed line becomes one only when an operator records it where volume writers cannot edit it.
set -Eeuo pipefail
umask 077
fail() { printf 'STOP: backup failed: %s\n' "$1" >&2; exit 1; }
need() { [ -n "${!1:-}" ] || fail "missing variable $1"; }
for v in BACKUP_DB_HOST BACKUP_DB_NAME BACKUP_DB_USER BACKUP_DB_PASSWORD DB_CA_PEM AGE_RECIPIENTS BACKUP_DIR BACKUP_EXPECTED_MIGRATIONS_SHA256; do need "$v"; done
[ "$BACKUP_DB_USER" = nook_backup ] || fail 'use the approved nook_backup role'
for tool in psql pg_dump age python3; do command -v "$tool" >/dev/null || fail "required tool missing: $tool"; done
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
VERIFY_SQL="$HERE/../verify_privileges.sql"
[ -f "$VERIFY_SQL" ] || fail 'approved privilege verifier missing'
if [ "${BACKUP_ALLOW_UNMOUNTED:-0}" = 1 ]; then
  case "$BACKUP_DB_HOST" in localhost|127.0.0.1|::1) ;; *) fail 'unmounted rehearsal requires a loopback database host';; esac
else
  need BACKUP_STORAGE_APPROVAL
  need RAILWAY_VOLUME_MOUNT_PATH
  [ "$BACKUP_DIR" = "$RAILWAY_VOLUME_MOUNT_PATH" ] || fail 'destination must equal the approved Railway mount'
fi
[[ "$BACKUP_EXPECTED_MIGRATIONS_SHA256" =~ ^[0-9a-f]{64}$ ]] || fail 'invalid expected migration hash'
client="$(pg_dump --version 2>/dev/null)" || fail 'cannot inspect dump client'
[[ "$client" =~ ^pg_dump\ \(PostgreSQL\)\ 17\. ]] || fail 'pg_dump must be PostgreSQL 17'
keep_daily="${BACKUP_KEEP_DAILY:-14}"; keep_weekly="${BACKUP_KEEP_WEEKLY:-8}"; keep_monthly="${BACKUP_KEEP_MONTHLY:-12}"
for n in "$keep_daily" "$keep_weekly" "$keep_monthly"; do
  [[ "$n" =~ ^[1-9][0-9]{0,3}$ ]] && [ "$n" -le 3650 ] || fail 'BACKUP_KEEP_* must be integers from 1 to 3650'
done
case "$BACKUP_DIR" in /*) ;; *) fail 'BACKUP_DIR must be absolute';; esac
[ -d "$BACKUP_DIR" ] && [ ! -L "$BACKUP_DIR" ] && [ -w "$BACKUP_DIR" ] || fail 'destination must be an existing writable directory, not a symlink'
dev_of() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1"; }
if [ "${BACKUP_ALLOW_UNMOUNTED:-0}" != 1 ] && [ "$(dev_of "$BACKUP_DIR")" = "$(dev_of "$BACKUP_DIR/..")" ]; then fail 'destination is not a mounted volume'; fi
lock="$BACKUP_DIR/.nook-backup.lock"
mkdir "$lock" 2>/dev/null || fail 'another writer or an unrecovered lock exists'
work=''; pending=''
cleanup() {
  # Only directories created by this invocation are removed; published backups are never cleanup targets.
  [ -z "$work" ] || rm -rf -- "$work"
  [ -z "$pending" ] || rm -rf -- "$pending"
  rmdir "$lock" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
work="$(mktemp -d "${BACKUP_TMPDIR:-/tmp}/nook-backup.XXXXXX")"
printf '%s\n' "$DB_CA_PEM" > "$work/ca.pem"
# Do not inherit libpq redirects, service files, passfiles, startup options or unrelated credentials.
pg() (
  local _safe_path="$PATH" _safe_home="$work" _host="$BACKUP_DB_HOST" _port="${BACKUP_DB_PORT:-5432}" _db="$BACKUP_DB_NAME" _password="$BACKUP_DB_PASSWORD" key
  export -n _safe_path _safe_home _host _port _db _password
  while IFS= read -r key; do unset "$key" 2>/dev/null || exit 1; done < <(compgen -e)
  export PATH="$_safe_path" HOME="$_safe_home" LC_ALL=C
  export PGHOST="$_host" PGPORT="$_port" PGDATABASE="$_db" PGUSER=nook_backup PGPASSWORD="$_password"
  export PGSSLMODE=verify-ca PGSSLROOTCERT="$_safe_home/ca.pem" PGPASSFILE=/dev/null PGCONNECT_TIMEOUT=10
  export PGOPTIONS='-c default_transaction_read_only=on -c search_path=pg_catalog'
  exec "$@"
)
sql() { pg psql -X -qAt -v ON_ERROR_STOP=1 -c "$1" 2>/dev/null || fail 'database preflight query failed'; }
server="$(sql 'SHOW server_version_num')"
[[ "$server" =~ ^17[0-9]{4}$ ]] || fail 'unexpected server major version'
for rel in _prisma_migrations audit_events payments; do
  [ "$(sql "SELECT to_regclass('public.$rel') IS NOT NULL")" = t ] || fail 'database schema is not initialized'
done
# Explicit delimiter, independent of a user's psql configuration (-X).
ledger="$(pg psql -X -qAt -F '|' -v ON_ERROR_STOP=1 -c "SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL), count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) FROM public._prisma_migrations" 2>/dev/null)" || fail 'cannot read migration ledger'
[[ "$ledger" =~ ^[1-9][0-9]*\|0$ ]] || fail 'empty or unfinished migration ledger'
migrations="${ledger%%|*}"
actual="$(sql 'SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name COLLATE "C"' | python3 -c 'import sys,hashlib; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())')" || fail 'cannot fingerprint migration ledger'
[ "$actual" = "$BACKUP_EXPECTED_MIGRATIONS_SHA256" ] || fail 'migration ledger does not match the approved release'
violations="$(pg psql -X -qAt -v ON_ERROR_STOP=1 -f "$VERIFY_SQL" 2>/dev/null)" || fail 'approved privilege verification failed'
[ -z "$violations" ] || fail 'approved privilege verification found violations'
# Universal read-only/capability invariants supplement the approved public-schema matrix.
# No per-table grants or second application privilege matrix is maintained here.
unsafe="$(sql "SELECT EXISTS (
 SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
 UNION ALL SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)
 UNION ALL SELECT 1 FROM pg_database WHERE datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user)
 UNION ALL SELECT 1 FROM pg_namespace WHERE nspowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)
 UNION ALL SELECT 1 FROM pg_class WHERE relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)
 UNION ALL SELECT 1 FROM pg_proc WHERE proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)
 UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE')
 UNION ALL SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND
 CASE WHEN c.relkind IN ('r','p','v','m','f') THEN has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 WHEN c.relkind='S' THEN has_sequence_privilege(current_user,c.oid,'USAGE,UPDATE') ELSE false END
 UNION ALL SELECT 1 FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname<>'information_schema' AND has_schema_privilege(current_user,oid,'CREATE')
 UNION ALL SELECT 1 WHERE has_database_privilege(current_user,current_database(),'CREATE,TEMP'))")"
[ "$unsafe" = f ] || fail 'backup role has unexpected write privileges, ownership or capabilities'
read -r stamp dow dom <<< "$(date -u +'%Y%m%dT%H%M%SZ %u %d')"
[[ "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || fail 'invalid clock output'
backup_id="$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
[[ "$backup_id" =~ ^[0-9a-f]{32}$ ]] || fail 'invalid backup identifier'
name="nook-$stamp-$backup_id"
tiers='daily'; [ "$dow" != 7 ] || tiers="$tiers weekly"; [ "$dom" != 01 ] || tiers="$tiers monthly"
recipients=(); for key in $AGE_RECIPIENTS; do recipients+=(-r "$key"); done
for tier in $tiers; do
  [ ! -L "$BACKUP_DIR/$tier" ] || fail 'tier must not be a symlink'
  mkdir -p "$BACKUP_DIR/$tier"
  [ ! -e "$BACKUP_DIR/$tier/$name" ] && [ ! -L "$BACKUP_DIR/$tier/$name" ] || fail 'backup identifier collision'
done
pending="$(mktemp -d "$BACKUP_DIR/daily/.pending.XXXXXXXX")"
artifact="$name.dump.age"
# NOOK_STREAM_DIGEST: writes stdin to a new file and prints the SHA-256 of exactly the bytes it wrote.
STREAM_DIGEST='# NOOK_STREAM_DIGEST
import hashlib,sys
h=hashlib.sha256()
with open(sys.argv[1],"xb") as f:
 while True:
  b=sys.stdin.buffer.read(1<<20)
  if not b: break
  h.update(b);f.write(b)
print(h.hexdigest())'
if ! pg pg_dump --format=custom --serializable-deferrable --no-owner --no-acl 2>/dev/null \
  | env -i PATH="$PATH" LC_ALL=C HOME="$work" age "${recipients[@]}" 2>/dev/null \
  | python3 -I -c "$STREAM_DIGEST" "$pending/$artifact" > "$work/digest" 2>/dev/null; then fail 'dump, encryption or digest failed'; fi
stream_sha="$(cat "$work/digest")"
[[ "$stream_sha" =~ ^[0-9a-f]{64}$ ]] || fail 'artifact digest generation failed'
[ -s "$pending/$artifact" ] || fail 'encrypted artifact is empty'
# Final directories are immutable recovery points. Rename a complete pair on the same filesystem.
# All cooperating writers hold the volume lock; rename cannot replace a nonempty successful directory.
for tier in $tiers; do
  if [ "$tier" != daily ]; then
    original="$BACKUP_DIR/daily/$name/$artifact"
    pending="$(mktemp -d "$BACKUP_DIR/$tier/.pending.XXXXXXXX")"
    cp "$original" "$pending/$artifact"
  fi
  python3 - publish "$pending" "$BACKUP_DIR/$tier/$name" "$tier/$name/$artifact" "$migrations" "$stamp" "$stream_sha" <<'PY' || fail 'publication failed'
import fcntl,hashlib,json,os,pathlib,sys
stage,dest,obj,count,stamp,expected=sys.argv[2:]
stage=pathlib.Path(stage);dest=pathlib.Path(dest);artifact=stage/pathlib.PurePosixPath(obj).name
if os.path.lexists(dest): sys.exit(1)
def digest(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for chunk in iter(lambda:f.read(1024*1024),b''): h.update(chunk)
 return h.hexdigest()
def flush(fd):
 os.fsync(fd)
 full=getattr(fcntl,'F_FULLFSYNC',None)  # macOS: fsync alone does not reach stable storage
 if full is not None:
  try: fcntl.fcntl(fd,full)
  except OSError: pass
def sync(path,flags=0):
 fd=os.open(path,os.O_RDONLY|os.O_CLOEXEC|getattr(os,'O_NOFOLLOW',0)|flags)
 try: flush(fd)
 finally: os.close(fd)
# Publication order (each step durable before the next begins):
#  1 artifact contents  2 manifest contents  3 staging directory entries  4 atomic rename of the
#  whole staging directory  5 destination parent directory (+ its parent, for a new tier directory).
# Visibility is atomic because only step 4 makes the pair reachable under a recovery-point name.
# Durability is a separate property: steps 1-3 happen BEFORE the rename so that a durable rename can
# never expose a pair whose bytes or directory entries were lost; step 5 makes the rename itself durable.
sync(artifact)
manifest={'object':obj,'bytes':artifact.stat().st_size,'sha256':expected,'server_version':'17','migrations':int(count),'taken_at':stamp}
with (stage/(artifact.name+'.manifest.json')).open('x') as f:
 json.dump(manifest,f,separators=(',',':'));f.write('\n');f.flush();flush(f.fileno())
sync(stage,os.O_DIRECTORY)
if digest(artifact)!=manifest['sha256']: sys.exit(1)
os.rename(stage,dest)
sync(dest.parent,os.O_DIRECTORY)
sync(dest.parent.parent,os.O_DIRECTORY)
PY
  pending=''
  if [ "$tier" = daily ]; then
    # Emitted as soon as a recovery point exists, so a later failure cannot leave it without a record.
    size="$(wc -c < "$BACKUP_DIR/daily/$name/$artifact" | tr -d ' ')" || fail 'cannot size artifact'
    printf 'NOOK-ARTIFACT-DIGEST v1 name=%s bytes=%s sha256=%s\n' "$artifact" "$size" "$stream_sha" || fail 'cannot emit artifact digest'
  fi
done
# Keep the new recovery point plus at most N-1 other valid pairs, even after clock rollback.
for tier in $tiers; do
  case "$tier" in daily) keep="$keep_daily";; weekly) keep="$keep_weekly";; monthly) keep="$keep_monthly";; esac
  python3 - retain "$BACKUP_DIR/$tier" "$name" "$keep" <<'PY' || fail 'retention failed'
import datetime,hashlib,json,os,pathlib,re,secrets,shutil,sys
def unique(pairs):
 d={}
 for k,v in pairs:
  if k in d: raise ValueError()
  d[k]=v
 return d
root=pathlib.Path(sys.argv[2]);new=sys.argv[3];keep=int(sys.argv[4]);valid=[]
for p in root.iterdir():
 if p.name.startswith('.retired.') and not p.is_symlink() and p.is_dir(): shutil.rmtree(p)  # leftover of an interrupted retention
for p in root.iterdir():
 if p.is_symlink() or not p.is_dir() or not re.fullmatch(r'nook-\d{8}T\d{6}Z-[0-9a-f]{32}',p.name): continue
 a=p/(p.name+'.dump.age');m=p/(a.name+'.manifest.json')
 try:
  if a.is_symlink() or m.is_symlink() or set(x.name for x in p.iterdir())!={a.name,m.name}: continue
  info=json.loads(m.read_text(),object_pairs_hook=unique)
  if type(info) is not dict or set(info)!={'object','bytes','sha256','server_version','migrations','taken_at'}: continue
  if type(info['bytes']) is not int or info['bytes']<1 or type(info['migrations']) is not int or info['migrations']<1: continue
  if info['server_version']!='17' or info['taken_at']!=p.name[5:21]: continue
  datetime.datetime.strptime(info['taken_at'],'%Y%m%dT%H%M%SZ')
  h=hashlib.sha256()
  with a.open('rb') as f:
   for chunk in iter(lambda:f.read(1024*1024),b''): h.update(chunk)
  if info['object']!=root.name+'/'+p.name+'/'+a.name or info['bytes']!=a.stat().st_size or info['sha256']!=h.hexdigest(): continue
 except (OSError,ValueError,KeyError,TypeError): continue
 valid.append(p.name)
if new not in valid: sys.exit(1)
others=sorted((n for n in valid if n!=new),reverse=True)
for n in others[max(keep-1,0):]:
 # Rename first: the recovery-point name disappears atomically, never half-deleted.
 dead=root/('.retired.'+secrets.token_hex(8));os.rename(root/n,dead);shutil.rmtree(dead)
fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
try: os.fsync(fd)
finally: os.close(fd)
PY
done
printf 'Backup published: %s (tiers: %s); encrypted pairs verified locally.\n' "$name" "$tiers"
if [ -n "${HEARTBEAT_URL:-}" ]; then
  curl -fsS -m 10 "$HEARTBEAT_URL" >/dev/null 2>&1 || fail 'heartbeat failed'
fi
