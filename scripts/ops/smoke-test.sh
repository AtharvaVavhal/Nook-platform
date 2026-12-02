#!/bin/sh
# Post-deployment API smoke test. Sends no credentials that exist and writes nothing.
#   sh scripts/ops/smoke-test.sh https://api.example https://app.example
# A web page answering 200 FAILS: every API check requires the API's own JSON answer.
set -u
API="${1:?API base address}"; WEB="${2:?staff portal origin}"; V="$API/api/v1"; failed=0
t=$(mktemp -d) || exit 2
trap 'rm -rf "${t:?}"' EXIT
check() { if [ "$2" = 0 ]; then echo "PASS  $1"; else echo "FAIL  $1"; failed=1; fi; }
get() { curl -sS -m 15 -o "$t/body" -D "$t/head" -w '%{http_code}' "$@" 2>/dev/null; }
has() { grep -qi "$1" "$2"; }

c=$(get "$V/health"); [ "$c" = 200 ] && has '"service":"nook-api"' "$t/body"; check "health is the Nook API" $?
c=$(get "$V/health/database"); [ "$c" = 200 ] && has '"dependency":"database"' "$t/body"; check "database health" $?
for p in residents finance/outstanding properties auth/me; do
  c=$(get "$V/$p"); [ "$c" = 401 ]; check "anonymous $p refused (got $c)" $?
done
c=$(get -X POST -H "Origin: $WEB" -H 'content-type: application/json' -d '{"email":"nobody@invalid.example","password":"not-a-real-password"}' "$V/auth/login")
[ "$c" = 401 ]; check "invalid login refused (got $c)" $?
c=$(get -X POST -H "Origin: $WEB" -H 'content-type: application/json' -d '{' "$V/auth/login"); [ "$c" = 400 ]; check "malformed request refused (got $c)" $?
c=$(get -X OPTIONS -H "Origin: $WEB" -H 'access-control-request-method: GET' "$V/residents")
grep -qi "^access-control-allow-origin: $WEB" "$t/head"; check "CORS allows the staff portal" $?
c=$(get -X OPTIONS -H 'Origin: https://evil.invalid' -H 'access-control-request-method: GET' "$V/residents")
! has '^access-control-allow-origin' "$t/head"; check "CORS refuses another origin" $?
for p in resident-auth/csrf resident-auth/otp/request; do
  m=GET; [ "$p" = resident-auth/csrf ] || m=POST
  c=$(get -X "$m" "$V/$p"); [ "$c" = 404 ]; check "resident sign-in off: $m $p (got $c)" $?
done
case "$WEB" in
  https://*)
    c=$(get "$WEB/"); [ "$c" = 200 ] && has '<title>Nook</title>' "$t/body" && has '/assets/' "$t/body"; check "staff portal is the application, not a placeholder" $?
    for h in content-security-policy strict-transport-security x-frame-options; do has "^$h:" "$t/head"; check "staff portal header $h" $?; done ;;
esac
[ "$failed" = 0 ] && echo 'RESULT: PASS (sign-in with a real account, Secure cookies and restart still need a person)' || echo 'RESULT: FAIL'
exit "$failed"
