#!/bin/bash
# Disposable local validation of docs/release/restore-acl-verification.sql. NO NETWORK in the container.
set -u -o pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SP=$(mktemp -d)
N=nook-acl-validation
DB=nook_acl_validation
MIG=nook_ci_full_migrator; RT=nook_ci_full_runtime; RO=nook_val_readonly
PSQL(){ docker exec -i "$N" psql -U postgres -X -q -At -v ON_ERROR_STOP=1 "$@"; }
VER(){ docker exec -i "$N" psql -U postgres -d $DB -X -q -At -F'|' -v ON_ERROR_STOP=1 -v runtime_role=$RT -v migrator_role=$MIG -v readonly_role=$RO -f - < $ROOT/docs/release/restore-acl-verification.sql; }
cleanup(){ docker rm -f "$N" >/dev/null 2>&1; echo "container removed: $(docker ps -a --filter name=$N --format '{{.Names}}' | wc -l) remaining"; }
trap cleanup EXIT
docker rm -f $N >/dev/null 2>&1
docker run -d --rm --name $N --network none -e POSTGRES_HOST_AUTH_METHOD=trust --mount type=tmpfs,destination=/var/lib/postgresql/data "${NOOK_DISPOSABLE_PG_IMAGE:-postgres:17.11-alpine}" >/dev/null || exit 1
echo "network mode: $(docker inspect -f '{{.HostConfig.NetworkMode}}' $N); server: $(docker exec $N postgres --version)"
for i in $(seq 1 40); do docker exec $N pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2
# --- provision like CI (scripts/qa/phase4-disposable.mjs)
PSQL -c "CREATE ROLE $MIG LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS" -c "CREATE ROLE $RT LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS" -c "REVOKE ALL ON DATABASE postgres FROM PUBLIC" -c "CREATE DATABASE $DB OWNER $MIG" -c "REVOKE ALL ON DATABASE $DB FROM PUBLIC" -c "GRANT CONNECT ON DATABASE $DB TO $RT" >/dev/null || exit 1
docker exec -i $N psql -U $MIG -d $DB -X -q -v ON_ERROR_STOP=1 -c "REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO $RT;" || exit 1
n=0; for f in $(ls -d $ROOT/prisma/migrations/*/ | sort); do n=$((n+1)); docker exec -i $N psql -U $MIG -d $DB -X -q -v ON_ERROR_STOP=1 -f - < $f/migration.sql >/dev/null 2>$SP/mig-err.txt || { echo "migration failed: $f"; head -3 $SP/mig-err.txt; exit 1; }; done
echo "migrations applied: $n"
# --- the real production grant script, with this run's role names
docker exec -i $N psql -U postgres -d $DB -X -q -v ON_ERROR_STOP=1 -c "CREATE ROLE $RO LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; GRANT CONNECT ON DATABASE $DB TO $RO; GRANT USAGE ON SCHEMA public TO $RO; ALTER ROLE $RO SET default_transaction_read_only = on;" || exit 1
# migrations applied with psql create no ledger; grants.sql and the dump role expect it
docker exec -i $N psql -U $MIG -d $DB -X -q -v ON_ERROR_STOP=1 -c "CREATE TABLE _prisma_migrations(id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0)" || exit 1
sed -e "s/nook_app/$RT/g" -e "s/nook_backup/$RO/g" -e "s/nook_migrator/$MIG/g" $ROOT/docs/production/deploy-kit/grants.sql \
  | docker exec -i $N psql -U $MIG -d $DB -X -q -v ON_ERROR_STOP=1 -f - >/dev/null || { echo "grants.sql FAILED"; exit 1; }
echo "tables: $(PSQL -d $DB -c "SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'")"
echo "=== BASELINE (expect SUMMARY|violations|0)"; base=$(VER); echo "$base"
pass=0; fail=0
mut(){ # name | inject | revert | expected-substring
  local name="$1" inj="$2" rev="$3" exp="$4"
  PSQL -d $DB -c "$inj" >/dev/null 2>$SP/mut-err.txt || { echo "INJECT-ERROR $name: $(head -1 $SP/mut-err.txt)"; fail=$((fail+1)); return; }
  out=$(VER 2>&1)
  if echo "$out" | grep -qF "$exp"; then echo "DETECTED  $name"; pass=$((pass+1)); else echo "MISSED    $name  (wanted: $exp)"; echo "$out" | head -4 | sed 's/^/          /'; fail=$((fail+1)); fi
  PSQL -d $DB -c "$rev" >/dev/null 2>$SP/mut-err.txt || echo "REVERT-ERROR $name: $(head -1 $SP/mut-err.txt)"
}
FN=$(PSQL -d $DB -c "SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e') ORDER BY 1 LIMIT 1")
echo "=== INJECTED DEVIATIONS (function used: $FN)"
mut "runtime DELETE on payments" "GRANT DELETE ON payments TO $RT" "REVOKE DELETE ON payments FROM $RT" "FAIL|runtime_privilege|payments|DELETE actual=true expected=false"
mut "runtime lacks UPDATE on invoices" "REVOKE UPDATE ON invoices FROM $RT" "GRANT UPDATE ON invoices TO $RT" "FAIL|runtime_privilege|invoices|UPDATE actual=false expected=true"
mut "runtime lacks SELECT on payments" "REVOKE SELECT ON payments FROM $RT" "GRANT SELECT ON payments TO $RT" "FAIL|runtime_privilege|payments|SELECT actual=false expected=true"
mut "runtime UPDATE on audit_events" "GRANT UPDATE ON audit_events TO $RT" "REVOKE UPDATE ON audit_events FROM $RT" "FAIL|runtime_privilege|audit_events|UPDATE actual=true expected=false"
mut "runtime column-level UPDATE on append-only transfers" "GRANT UPDATE (reason) ON transfers TO $RT" "REVOKE UPDATE (reason) ON transfers FROM $RT" "FAIL|runtime_privilege|transfers|UPDATE actual=true expected=false"
mut "runtime TRUNCATE on beds" "GRANT TRUNCATE ON beds TO $RT" "REVOKE TRUNCATE ON beds FROM $RT" "FAIL|runtime_privilege|beds|TRUNCATE actual=true expected=false"
mut "runtime TRIGGER on residents" "GRANT TRIGGER ON residents TO $RT" "REVOKE TRIGGER ON residents FROM $RT" "FAIL|runtime_privilege|residents|TRIGGER actual=true expected=false"
mut "runtime UPDATE on the view" "GRANT UPDATE ON effective_stay_assignments TO $RT" "REVOKE UPDATE ON effective_stay_assignments FROM $RT" "FAIL|runtime_privilege|effective_stay_assignments|UPDATE actual=true expected=false"
mut "read-only role INSERT on residents" "GRANT INSERT ON residents TO $RO" "REVOKE INSERT ON residents FROM $RO" "FAIL|readonly_can_write|residents|INSERT"
mut "read-only role column-level UPDATE" "GRANT UPDATE (first_name) ON residents TO $RO" "REVOKE UPDATE (first_name) ON residents FROM $RO" "FAIL|readonly_can_write|residents|UPDATE"
mut "read-only role CREATE on schema" "GRANT CREATE ON SCHEMA public TO $RO" "REVOKE CREATE ON SCHEMA public FROM $RO" "FAIL|readonly_schema_create|public"
mut "default privileges exist" "ALTER DEFAULT PRIVILEGES FOR ROLE $MIG IN SCHEMA public GRANT SELECT ON TABLES TO $RT" "ALTER DEFAULT PRIVILEGES FOR ROLE $MIG IN SCHEMA public REVOKE SELECT ON TABLES FROM $RT" "FAIL|default_privileges"
mut "PUBLIC holds TEMP on the database" "GRANT TEMP ON DATABASE $DB TO PUBLIC" "REVOKE TEMP ON DATABASE $DB FROM PUBLIC" "FAIL|database_level|$DB|PUBLIC holds TEMPORARY"
mut "PUBLIC USAGE on schema" "GRANT USAGE ON SCHEMA public TO PUBLIC" "REVOKE USAGE ON SCHEMA public FROM PUBLIC" "FAIL|schema_public_privilege|public|PUBLIC holds USAGE"
mut "runtime CREATE on schema" "GRANT CREATE ON SCHEMA public TO $RT" "REVOKE CREATE ON SCHEMA public FROM $RT" "FAIL|schema_runtime_privilege|public"
mut "a sequence exists" "CREATE SEQUENCE public.zz_seq" "DROP SEQUENCE public.zz_seq" "FAIL|sequence_exists|zz_seq"
mut "function ACL grants EXECUTE to runtime" "GRANT EXECUTE ON FUNCTION $FN TO $RT" "REVOKE EXECUTE ON FUNCTION $FN FROM $RT" "FAIL|function_owner_or_acl"
mut "runtime owns a table" "CREATE TABLE public.zz_owned(id int); ALTER TABLE public.zz_owned OWNER TO $RT" "DROP TABLE public.zz_owned" "FAIL|runtime_owns_object|$RT"
mut "runtime role gains CREATEDB" "ALTER ROLE $RT CREATEDB" "ALTER ROLE $RT NOCREATEDB" "FAIL|runtime_role_attribute|$RT"
mut "table owner is not the migrator" "ALTER TABLE beds OWNER TO postgres" "ALTER TABLE beds OWNER TO $MIG" "FAIL|relation_owner|beds"
mut "database owner changed" "ALTER DATABASE $DB OWNER TO postgres" "ALTER DATABASE $DB OWNER TO $MIG" "FAIL|database_level|$DB|owner=postgres"
mut "expected table missing" "ALTER TABLE beds RENAME TO beds_x" "ALTER TABLE beds_x RENAME TO beds" "FAIL|missing_object|beds"
mut "runtime CREATE on database" "GRANT CREATE ON DATABASE $DB TO $RT" "REVOKE CREATE ON DATABASE $DB FROM $RT" "FAIL|database_level|$DB|runtime CREATE=true"
ENUM=$(PSQL -d $DB -c "SELECT t.typname FROM pg_type t WHERE t.typnamespace='public'::regnamespace AND t.typtype='e' ORDER BY 1 LIMIT 1")
mut "function EXECUTE revoked from PUBLIC (differs from default)" "REVOKE EXECUTE ON FUNCTION $FN FROM PUBLIC" "GRANT EXECUTE ON FUNCTION $FN TO PUBLIC" "FAIL|function_owner_or_acl"
mut "runtime role is a member of another role" "GRANT pg_read_all_data TO $RT" "REVOKE pg_read_all_data FROM $RT" "FAIL|role_membership|$RT|member of pg_read_all_data"
mut "read-only role is a member of another role" "GRANT pg_write_all_data TO $RO" "REVOKE pg_write_all_data FROM $RO" "FAIL|role_membership|$RO|member of pg_write_all_data"
mut "an extra schema exists" "CREATE SCHEMA zz_extra" "DROP SCHEMA zz_extra" "FAIL|extra_schema|zz_extra"
mut "enum type owned by someone else" "ALTER TYPE public.\"$ENUM\" OWNER TO postgres" "ALTER TYPE public.\"$ENUM\" OWNER TO $MIG" "FAIL|type_owner|$ENUM"
mut "runtime role cannot connect" "REVOKE CONNECT ON DATABASE $DB FROM $RT" "GRANT CONNECT ON DATABASE $DB TO $RT" "FAIL|database_level|$DB|runtime role lacks CONNECT"
mut "read-only role has TEMP on the database" "GRANT TEMP ON DATABASE $DB TO $RO" "REVOKE TEMP ON DATABASE $DB FROM $RO" "FAIL|database_level|$DB|read-only role CREATE=false TEMP=true"
mut "runtime SELECT on a table the CI matrix does not know (extra relation)" "CREATE TABLE public.zz_extra_rel(id int); GRANT SELECT ON public.zz_extra_rel TO $RT" "DROP TABLE public.zz_extra_rel" "FAIL|unexpected_relation|zz_extra_rel"
mut "runtime INSERT on platform_admins" "GRANT INSERT ON platform_admins TO $RT" "REVOKE INSERT ON platform_admins FROM $RT" "FAIL|runtime_privilege|platform_admins|INSERT actual=true expected=false"
mut "runtime UPDATE on payments (append-only in production)" "GRANT UPDATE ON payments TO $RT" "REVOKE UPDATE ON payments FROM $RT" "FAIL|runtime_privilege|payments|UPDATE actual=true expected=false"
mut "runtime DELETE on resident_photos" "GRANT DELETE ON resident_photos TO $RT" "REVOKE DELETE ON resident_photos FROM $RT" "FAIL|runtime_privilege|resident_photos|DELETE actual=true expected=false"
mut "dump role cannot read a table" "REVOKE SELECT ON resident_onboardings FROM $RO" "GRANT SELECT ON resident_onboardings TO $RO" "FAIL|readonly_cannot_read|resident_onboardings"
mut "dump role cannot read the ledger" "REVOKE SELECT ON _prisma_migrations FROM $RO" "GRANT SELECT ON _prisma_migrations TO $RO" "FAIL|readonly_cannot_read|_prisma_migrations"
echo "=== detected: $pass  missed/errors: $fail"
echo "=== BASELINE AGAIN after all reverts (expect 0 violations)"; again=$(VER); echo "$again"
[ "$base" = "SUMMARY|violations|0|" ] && [ "$again" = "SUMMARY|violations|0|" ] || { echo "RESULT: baseline is not clean"; fail=$((fail+1)); }

# --- restore comparison: a real dump and restore must match; a deliberately wrong copy must not
fingerprint(){ docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on -c TimeZone=UTC' $N psql -U postgres -d $1 -X -q -At -F'|' -v ON_ERROR_STOP=1 -v runtime_role=$RT -f - < $ROOT/scripts/ops/restore-verify.sql | sort; }
restore_copy(){ PSQL -c "DROP DATABASE IF EXISTS $COPY" -c "CREATE DATABASE $COPY OWNER $MIG" >/dev/null && docker exec $N pg_dump -U postgres -Fc -f /tmp/acl.dump $DB && docker exec $N pg_restore -U postgres --exit-on-error -d $COPY /tmp/acl.dump; }
COPY=${DB}_copy
restore_copy || { echo "restore FAILED"; exit 1; }
fingerprint $DB > $SP/source.txt && fingerprint $COPY > $SP/copy.txt || { echo "fingerprint FAILED"; exit 1; }
echo "=== RESTORE (valid copy): $(wc -l < $SP/source.txt | tr -d ' ') facts"
if diff $SP/source.txt $SP/copy.txt; then echo "MATCH     restored copy equals its source"; pass=$((pass+1)); else echo "MISMATCH  a valid restore was reported as different"; fail=$((fail+1)); fi
wrong(){ # name | statement run on a fresh restored copy
  restore_copy && PSQL -d $COPY -c "$2" >/dev/null 2>$SP/mut-err.txt || { echo "INJECT-ERROR $1: $(head -1 $SP/mut-err.txt)"; fail=$((fail+1)); return; }
  fingerprint $COPY > $SP/copy.txt || { echo "FINGERPRINT-ERROR $1"; fail=$((fail+1)); return; }
  if diff -q $SP/source.txt $SP/copy.txt >/dev/null; then echo "MISSED    $1"; fail=$((fail+1)); else echo "DETECTED  $1"; pass=$((pass+1)); fi
}
CHECK(){ echo "ALTER TABLE $1 DROP CONSTRAINT $2, ADD CONSTRAINT $2 CHECK ($3)"; }
wrong "changed bound in an equivalence-listed check" "$(CHECK resident_onboardings resident_onboardings_progress_check 'step BETWEEN 0 AND 8 AND version >= 1')"
wrong "AND turned into OR in an equivalence-listed check" "$(CHECK resident_onboardings resident_onboardings_progress_check 'step BETWEEN 0 AND 7 OR version >= 1')"
wrong "dropped clause in an equivalence-listed check" "$(CHECK resident_photos resident_photos_size_check 'bytes BETWEEN 1 AND 512000')"
wrong "changed bound in the deposit money check" 'DO $x$ DECLARE d text; BEGIN SELECT replace(pg_get_constraintdef(oid), $o$9999999999.99$o$, $n$999999999.99$n$) INTO d FROM pg_constraint WHERE conname = $c$resident_deposits_money_valid$c$; EXECUTE $a$ALTER TABLE resident_deposits DROP CONSTRAINT resident_deposits_money_valid, ADD CONSTRAINT resident_deposits_money_valid $a$ || d; END $x$'
wrong "missing constraint" "ALTER TABLE resident_photos DROP CONSTRAINT resident_photos_size_check"
wrong "missing trigger" "DROP TRIGGER invoices_guard ON invoices"
wrong "disabled trigger" "ALTER TABLE invoices DISABLE TRIGGER invoices_guard"
wrong "extra privilege after restore" "GRANT DELETE ON payments TO $RT"
wrong "extra row" "INSERT INTO organizations(id, name, updated_at) VALUES (gen_random_uuid(), 'zz', now())"

echo "=== TOTAL passed: $pass  failed: $fail"
[ $fail -eq 0 ]
