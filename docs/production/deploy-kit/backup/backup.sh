#!/usr/bin/env bash
# Secondary logical backups only. No scheduler or Railway storage is provisioned here.
# Required: BACKUP_DB_HOST/NAME/USER/PASSWORD, DB_CA_PEM, AGE_RECIPIENTS, BACKUP_DIR,
# BACKUP_EXPECTED_MIGRATIONS_SHA256; non-rehearsal runs also require BACKUP_STORAGE_APPROVAL
# and Railway's RAILWAY_VOLUME_MOUNT_PATH. No private encryption identity belongs on this job.
# Approved SQL authority: ../verify_privileges.sql (copied unchanged into the image).
# Each published directory contains an encrypted artifact and its manifest. Pending directories
# are never recovery points. A crash can leave a pending directory; it is reported and never deleted automatically.
# One writer at a time is enforced by a kernel lock (flock) on $BACKUP_DIR/.nook-backup.flock. The kernel releases it when
# the last process holding the descriptor exits, however it exits, so there is no stale lock to remove and an active
# writer's lock cannot be taken over. The file itself must never be deleted. The guarantee holds for writers on ONE host.
# Alerting: HEARTBEAT_URL is called after a complete success and BACKUP_FAILURE_URL after any handled failure; both are
# required outside the loopback rehearsal. A killed container or a schedule that never fires sends neither, so the
# receiving service must alert when the heartbeat stops arriving (docs/ops/BACKUP_RESTORE.md 6.8).
# Interruption behavior at each publication stage (see the publish step below):
#  before/after file sync, after staging-directory sync, during rename: nothing is visible under a
#   nook-* name (rename(2) is all-or-nothing); a complete or partial .pending.* directory may remain.
#  after rename, before parent-directory sync: the complete, already-synced pair may or may not survive
#   a power loss; this run never reports success or sends a heartbeat, and the lock stays.
# Atomic visibility (one rename) and crash durability (ordered fsyncs) are separate guarantees.
# Run reporting (V2.5d, optional): when BACKUP_REPORT_URL and BACKUP_REPORT_TOKEN are set, the supervisor tells the Nook API when a run
# starts and how it ended (outcome, size, artifact name and digest, and whether encryption and the integrity check finished). It is
# best effort and bounded (BACKUP_REPORT_TIMEOUT_SECONDS 3, BACKUP_REPORT_WAIT_SECONDS 12), prints one sanitized warning when a report
# is not delivered, and can never change this job's exit status, its notifications, its retention or its files. The token is not
# passed to the job. Optional BACKUP_RUN_TRIGGER=SCHEDULED|MANUAL is reported as given; otherwise the trigger is left unknown.
# Process control: the script runs itself under a small supervisor (PID 1 in the container). The supervisor runs the job
# in its own process group, forwards termination, enforces BACKUP_MAX_SECONDS, kills what ignores SIGTERM after
# BACKUP_STOP_GRACE_SECONDS, and is the one place failure notices are sent from, so cleanup cannot suppress them.
# Notifications count as delivered only when the response has BACKUP_NOTIFY_SUCCESS_STATUS (a 2xx code) and the body
# equals BACKUP_NOTIFY_SUCCESS_BODY; both are required whenever an address is set, and no provider is assumed. Optional:
# BACKUP_NOTIFY_ATTEMPTS (4), BACKUP_NOTIFY_TIMEOUT_SECONDS (10), BACKUP_NOTIFY_RETRY_SECONDS (2).
# Optional: BACKUP_MAX_SECONDS (3600), BACKUP_STOP_GRACE_SECONDS (5), BACKUP_LOCK_WAIT_SECONDS (60),
# BACKUP_STATEMENT_SECONDS (300).
# Trusted digest: SHA-256 is computed over age's output stream, BEFORE the bytes reach the volume, and printed
# to stdout as one `NOOK-ARTIFACT-DIGEST v1 ...` line. The manifest lives beside the artifact and is NOT a trust
# anchor. The printed line becomes one only when an operator records it where volume writers cannot edit it.
set -Eeuo pipefail
umask 077
# The job is recognised by what the supervisor put in its environment, never by its parent's process ID: if the
# supervisor has already died, a job that looked at its parent would conclude it was unsupervised and start over.
if [ -z "${NOOK_BACKUP_SUPERVISOR:-}" ]; then
  command -v python3 >/dev/null || { echo 'STOP: backup failed: required tool missing: python3' >&2; exit 1; }
  # Sends one notification. Delivered means: the configured 2xx status AND the configured body. Nothing else counts.
  read -r -d '' NOOK_BACKUP_NOTIFIER <<'PY' || true
import os,subprocess,sys,time
kind,message,attempts,limit=sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4])
env=os.environ
url=env.get('HEARTBEAT_URL' if kind=='heartbeat' else 'BACKUP_FAILURE_URL','')
want_status=env.get('BACKUP_NOTIFY_SUCCESS_STATUS','').encode();want_body=env.get('BACKUP_NOTIFY_SUCCESS_BODY','').strip().encode()
def give_up(why):
    print('WARNING: %s notification not delivered: %s'%(kind,why),file=sys.stderr,flush=True);sys.exit(1)
loop=env.get('BACKUP_ALLOW_UNMOUNTED')=='1' and url.startswith(('http://127.0.0.1:','http://127.0.0.1/','http://localhost:','http://localhost/'))
if any(c.isspace() or c in '"\\' for c in url) or not (loop or (url.startswith('https://') and len(url)>8)): give_up('the address is not acceptable')
if not want_status or not want_body: give_up('no success contract is configured')
why='no response'
for attempt in range(attempts):
    if attempt: time.sleep(int(env.get('BACKUP_NOTIFY_RETRY_SECONDS') or 2))
    try:
        # The address is a secret: standard input only, never the arguments, never printed. Redirects are not followed.
        r=subprocess.run(['curl','-q','-sS','-m',str(limit),'-w','\n%{http_code}','--data-raw',message,'-K','-'],
            input=('url = "%s"\n'%url).encode(),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=limit+5)
    except (OSError,subprocess.TimeoutExpired): why='no response';continue
    body,_,status=r.stdout.rpartition(b'\n')
    if r.returncode!=0: why='no valid response'
    elif status!=want_status: why='unexpected HTTP status %s'%(status.decode() if status.isdigit() else '?')
    elif len(body)>1000 or body.strip()!=want_body: why='unexpected response body'
    else: sys.exit(0)
give_up('%s after %d attempt(s)'%(why,attempts))
PY
  export NOOK_BACKUP_NOTIFIER
  read -r -d '' SUPERVISOR <<'PY' || true
import signal
# First, before anything else is loaded: as PID 1 an unhandled signal is silently discarded by the kernel.
received=[]
for s in (signal.SIGTERM,signal.SIGINT,signal.SIGHUP): signal.signal(s,lambda n,_: received.append(n))
import datetime,os,shutil,subprocess,sys,tempfile,time
# If standard input, output or error arrived closed, hold the slot so that no pipe below can land in it and be
# overwritten. Read-only and not inherited: writing still fails, and the job still sees the stream closed.
for fd in (0,1,2):
    try: os.fstat(fd)
    except OSError: os.open(os.devnull,os.O_RDONLY)
script=sys.argv[1];env=dict(os.environ)
def say(m): print(m,file=sys.stderr,flush=True)
# One reaper for every child, so that no exit status can be taken from whoever is waiting for it.
status_of={};children={}
def spawn(args,**kw):
    p=subprocess.Popen(args,start_new_session=True,**kw);children[p.pid]=p;return p
def reap():
    while True:
        try: pid,st=os.waitpid(-1,os.WNOHANG)   # also collects orphans when this process is PID 1
        except ChildProcessError: return
        if pid==0: return
        status_of[pid]=st
        if pid in children: children[pid].returncode=0
def exit_code(st): return -os.WTERMSIG(st) if os.WIFSIGNALED(st) else os.WEXITSTATUS(st)
def send(pid,sig):
    try: os.killpg(pid,sig)
    except (ProcessLookupError,PermissionError): pass
def alive(pid):
    try: os.killpg(pid,0);return True
    except (ProcessLookupError,PermissionError): return False
def setting(name,default,low,top):
    value=env.get(name) or str(default)
    ok=value.isascii() and value.isdigit() and low<=int(value)<=top
    env[name]=str(int(value)) if ok else str(default)
    return int(env[name]),ok
def start_notice(message,quick):
    if not env.get('BACKUP_FAILURE_URL'): return None
    attempts,limit=(1,3) if quick else (int(env['BACKUP_NOTIFY_ATTEMPTS']),int(env['BACKUP_NOTIFY_TIMEOUT_SECONDS']))
    try: return spawn([sys.executable,'-I','-c',env['NOOK_BACKUP_NOTIFIER'],'failure',message,str(attempts),str(limit)],env=env)
    except OSError: return False
def finish_notice(p,message,quick):
    # True or False for delivered or not, None when no address is configured. A termination signal during the retries
    # replaces them with one short attempt; a further signal abandons that too.
    if p is None: return None
    seen=len(received)
    while p is not False:
        reap()
        if p.pid in status_of:
            if exit_code(status_of[p.pid])==0: return True
            break
        if len(received)>seen:
            seen=len(received);send(p.pid,signal.SIGKILL)
            if quick: break
            say('WARNING: terminated while notifying; one short attempt follows')
            quick=True;p=start_notice(message,True)
        time.sleep(0.05)
    say('WARNING: the failure notification could not be sent')
    return False
def record(reason,stage):
    try:
        fd=os.open(os.path.join(env['BACKUP_DIR'],'.nook-backup.last-failure'),os.O_WRONLY|os.O_APPEND|os.O_CREAT|os.O_NOFOLLOW|os.O_NONBLOCK,0o600)
        with os.fdopen(fd,'a') as f:
            f.write('%s stage=%s reason=%s\n'%(datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),stage,reason))
    except (OSError,KeyError): say('WARNING: the failure record could not be written')
def stop(reason,stage='startup'):
    say('STOP: backup failed: '+reason);record(reason,stage)
    quick=bool(received)
    if finish_notice(start_notice('nook-backup failed: '+reason,quick),'nook-backup failed: '+reason,quick) is False:
        record('failure notification not delivered',stage)
    sys.exit(1)

# ---- run reporting (see the header): best effort, never fatal, never changes the result
import json,re,urllib.parse,uuid
REPORT_CODE="""
import json,sys,time,urllib.request,urllib.error
class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*a,**k): return None
d=json.load(sys.stdin);limit=int(d['limit']);body=json.dumps(d['body']).encode()
opener=urllib.request.build_opener(Stay)
for attempt in range(2):
    if attempt: time.sleep(1)
    try:
        req=urllib.request.Request(d['url'],data=body,method='POST',headers={'Authorization':'Bearer '+d['token'],'Content-Type':'application/json'})
        with opener.open(req,timeout=limit) as r:
            if r.status==200: sys.exit(0)
    except urllib.error.HTTPError as e:
        if e.code!=429 and e.code<500: print('rejected',file=sys.stderr);sys.exit(2)
    except Exception: pass
print('unreachable',file=sys.stderr);sys.exit(1)
"""
def report_target():
    url=env.get('BACKUP_REPORT_URL','').strip();token=env.get('BACKUP_REPORT_TOKEN','').strip()
    if not url or not token: return None
    if len(token)<32 or any(c.isspace() for c in url): say('WARNING: run reporting is not configured correctly; the backup is unaffected');return None
    try: u=urllib.parse.urlparse(url);host=u.hostname or ''
    except ValueError: u=None;host=''
    private=host in ('127.0.0.1','localhost','::1') or host.endswith('.railway.internal')
    if u is None or u.username or u.password or u.query or u.fragment or not (u.scheme=='https' or (u.scheme=='http' and private)):
        say('WARNING: the run report address is not acceptable; the backup is unaffected');return None
    limit,_=setting('BACKUP_REPORT_TIMEOUT_SECONDS',3,1,10);setting('BACKUP_REPORT_WAIT_SECONDS',12,1,60)
    return url,token,limit
def send_report(target,body):
    try:
        p=spawn([sys.executable,'-I','-c',REPORT_CODE],stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env={'PATH':env.get('PATH','/usr/bin:/bin')})
        p.stdin.write(json.dumps({'url':target[0],'token':target[1],'limit':target[2],'body':body}).encode());p.stdin.close()
        return p
    except OSError: return False
def wait_reports(procs):
    # Bounded: a slow or dead API costs the run at most BACKUP_REPORT_WAIT_SECONDS at the very end, after everything else is done.
    end=time.monotonic()+int(env.get('BACKUP_REPORT_WAIT_SECONDS') or 12);bad=False
    for p in procs:
        if p is False: bad=True;continue
        while True:
            reap()
            if p.pid in status_of:
                if exit_code(status_of[p.pid])!=0: bad=True
                break
            if time.monotonic()>=end: send(p.pid,signal.SIGKILL);bad=True;break
            time.sleep(0.05)
    if bad: say('WARNING: the run report was not delivered; the backup itself is unaffected')
def utcnow(): return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
def category(why):
    w=(why or '').lower()
    for needle,name in (('migration ledger','GUARD_REFUSED'),('privilege','GUARD_REFUSED'),('dump, encryption or digest','DUMP_OR_ENCRYPTION_FAILED'),
        ('publication','PUBLICATION_FAILED'),('retention','RETENTION_FAILED'),('heartbeat','NOTIFICATION_FAILED'),('timed out','TIMEOUT'),
        ('terminated','TERMINATED'),('missing variable','CONFIGURATION'),('invalid','CONFIGURATION'),('cannot connect','DATABASE_UNREACHABLE'),('connect','DATABASE_UNREACHABLE')):
        if needle in w: return name
    return 'OTHER'
def read_notes(state_dir):
    notes={}
    try:
        with open(os.path.join(state_dir,'report'),errors='replace') as f:
            for line in f.read(4000).splitlines():
                k,_,v=line.partition('=')
                if k in ('artifact','size','sha256','integrity','encryption'): notes[k]=v.strip()[:200]
    except OSError: pass
    return notes
limits={};invalid=None
for name,default,low,top in (('BACKUP_NOTIFY_ATTEMPTS',4,1,10),('BACKUP_NOTIFY_TIMEOUT_SECONDS',10,1,60),
        ('BACKUP_NOTIFY_RETRY_SECONDS',2,0,60),('BACKUP_MAX_SECONDS',3600,1,86400),('BACKUP_STOP_GRACE_SECONDS',5,1,300),
        ('BACKUP_LOCK_WAIT_SECONDS',60,1,3600),('BACKUP_STATEMENT_SECONDS',300,1,3600)):
    limits[name],ok=setting(name,default,low,top)
    if not ok and invalid is None: invalid=name
if invalid: stop('invalid '+invalid)
if env.get('HEARTBEAT_URL') or env.get('BACKUP_FAILURE_URL'):
    want=env.get('BACKUP_NOTIFY_SUCCESS_STATUS','');body=env.get('BACKUP_NOTIFY_SUCCESS_BODY','')
    if not (len(want)==3 and want.isascii() and want.isdigit() and want[0]=='2' and 0<len(body.strip())<=200 and '\n' not in body):
        stop('the notification success contract is not configured (BACKUP_NOTIFY_SUCCESS_STATUS and _BODY)')
try: state=tempfile.mkdtemp(prefix='nook-supervisor.',dir=env.get('BACKUP_TMPDIR') or '/tmp')
except OSError: stop('cannot create a temporary directory')
env['NOOK_BACKUP_SUPERVISOR']=str(os.getpid());env['NOOK_BACKUP_STATE']=state
# The job never receives the reporting token. Reporting starts only now, so a refused start (bad settings) is never reported.
target=report_target();run_id=uuid.uuid4().hex;run_started=utcnow()
trigger=env.get('BACKUP_RUN_TRIGGER','') if env.get('BACKUP_RUN_TRIGGER','') in ('SCHEDULED','MANUAL') else None
base_report={'schemaVersion':1,'runId':run_id,'type':'DATABASE','startedAt':run_started}
if trigger: base_report['trigger']=trigger
start_proc=send_report(target,dict(base_report,phase='START')) if target else None
def finish_report(ok,why,notes):
    if not target: return
    body=dict(base_report,phase='FINISH',completedAt=utcnow(),status='SUCCESS' if ok else 'FAILED')
    if not ok: body['failureCategory']=category(why)
    if notes.get('artifact'): body['artifactReference']=notes['artifact']
    if notes.get('size','').isdigit(): body['sizeBytes']=int(notes['size'])
    if notes.get('sha256'): body['artifactSha256']=notes['sha256']
    for key,name in (('integrity','integrity'),('encryption','encryption')):
        if notes.get(key): body[name]=notes[key]
    wait_reports([start_proc,send_report(target,body)])
def read(name,default):
    try:
        with open(os.path.join(state,name),errors='replace') as f: return f.readline().strip()[:200] or default
    except OSError: return default
def terminated(): return 'terminated by %s'%signal.Signals(received[0]).name
if received: stop(terminated()+' before the job started')
# The job waits at a gate and does nothing until its guard is in place. If this supervisor dies before opening the gate,
# the job reads end-of-file and exits; if it dies afterwards, the guard kills the job.
gate_r,gate_w=os.pipe();env['NOOK_BACKUP_GATE']=str(gate_r)
try: job=spawn(['bash',script],env={k:v for k,v in env.items() if not k.startswith('BACKUP_REPORT_')},pass_fds=[gate_r])
except OSError: stop('cannot start the backup job')
pg=job.pid;os.close(gate_r)
r,w=os.pipe();ready_r,ready_w=os.pipe()
try: guard=os.fork()
except OSError: stop('cannot start the guard process')
if guard==0:
    try:
        os.setsid()
        for fd in (w,gate_w,ready_r): os.close(fd)
        null=os.open(os.devnull,os.O_RDWR)
        for fd in (0,1,2): os.dup2(null,fd)
        os.write(ready_w,b'1');os.close(ready_w)
        if not os.read(r,1): os.killpg(pg,signal.SIGKILL)
    finally: os._exit(0)
os.close(r);os.close(ready_w)
guarded=os.read(ready_r,1)==b'1';os.close(ready_r)
if guarded and not received:
    try: os.write(gate_w,b'go\n')
    except OSError: pass
os.close(gate_w)
deadline=time.monotonic()+limits['BACKUP_MAX_SECONDS'];why=None;stage='startup';kill_at=None;early=None;signalled=False
while pg not in status_of:
    reap()
    if pg in status_of: break
    now=time.monotonic()
    if why is None and (received or now>=deadline):
        stage=read('stage','startup');signalled=bool(received)
        why=terminated() if signalled else 'timed out after %d seconds'%limits['BACKUP_MAX_SECONDS']
        why+=' during '+stage
        say('STOP: backup failed: '+why)
        send(pg,signal.SIGTERM);kill_at=now+limits['BACKUP_STOP_GRACE_SECONDS']
        # A platform may not wait, so a signal is announced at once with one short attempt. A timeout is announced with
        # the normal retries once the job has been stopped.
        if signalled: early=start_notice('nook-backup failed: '+why,True)
    if kill_at is not None and now>=kill_at:
        say('WARNING: the job ignored SIGTERM and was killed');send(pg,signal.SIGKILL);kill_at=None
    time.sleep(0.05)
# Nothing belonging to the job may outlive it: a survivor would keep the lock.
if alive(pg):
    send(pg,signal.SIGKILL);end=time.monotonic()+5
    while alive(pg) and time.monotonic()<end: reap();time.sleep(0.05)
    if alive(pg): say('WARNING: some backup processes could not be stopped; the lock may still be held')
try: os.write(w,b'x')
except OSError: pass
code=exit_code(status_of[pg])
if why is None and received: why=terminated()+' during '+read('stage','startup');signalled=True
if why is None and code==0:
    finish_report(True,None,read_notes(state));shutil.rmtree(state,ignore_errors=True);sys.exit(0)
if why is None:
    stage=read('stage','startup')
    why=read('reason','killed by signal %d during %s'%(-code,stage) if code<0 else 'unexpected error or termination')
notes=read_notes(state)
shutil.rmtree(state,ignore_errors=True)
record(why,stage)
message='nook-backup failed: '+why
if early is not None: delivered=finish_notice(early,message,True)
else:
    quick=signalled or bool(received)
    delivered=finish_notice(start_notice(message,quick),message,quick)
if delivered is False: record('failure notification not delivered',stage)
finish_report(False,why,notes)
if code<0 and not why.startswith(('terminated by','timed out')):
    if -code!=signal.SIGKILL: signal.signal(-code,signal.SIG_DFL)
    os.kill(os.getpid(),-code)
sys.exit(1)
PY
  exec python3 -I -c "$SUPERVISOR" "${BASH_SOURCE[0]}"
fi
# Nothing runs, and no child exists, until the supervisor has its guard in place and opens the gate.
gate=''
IFS= read -r gate <&"${NOOK_BACKUP_GATE:-}" && [ "$gate" = go ] || { echo 'STOP: backup failed: the supervisor did not release the job' >&2; exit 1; }
eval "exec $((NOOK_BACKUP_GATE))<&-"
reason_file="$NOOK_BACKUP_STATE/reason"
stage() { printf '%s\n' "$1" > "$NOOK_BACKUP_STATE/stage" 2>/dev/null || true; }
# Facts for the run report. Best effort: a failed write only means the report has less in it.
note() { printf '%s=%s\n' "$1" "$2" >> "$NOOK_BACKUP_STATE/report" 2>/dev/null || true; }
warn() { printf 'WARNING: %s\n' "$1" >&2 || true; }
work=''; pending=''; locked=0; lockfile=''
# The first reason wins, and is kept in a file so that a failure inside a subshell is not lost.
fail() {
  [ -s "$reason_file" ] || printf '%s\n' "$1" > "$reason_file" 2>/dev/null || true
  printf 'STOP: backup failed: %s\n' "$1" >&2; exit 1
}
# notify heartbeat|failure <message>
notify() {
  python3 -I -c "$NOOK_BACKUP_NOTIFIER" "$1" "$2" "$BACKUP_NOTIFY_ATTEMPTS" "$BACKUP_NOTIFY_TIMEOUT_SECONDS" >/dev/null
}
# Every step stands alone: one that fails must not stop the others or change the result. The failure notice is sent by
# the supervisor, after this. Only directories created by this run are removed; published backups are never targets.
cleanup() {
  local status=$? dirty=0
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  if [ -n "$work" ] && ! rm -rf -- "$work" 2>/dev/null; then warn 'temporary files could not be removed'; fi
  if [ -n "$pending" ] && ! rm -rf -- "$pending" 2>/dev/null; then
    dirty=1; warn 'staging data could not be removed; it is kept and is not a recovery point'
  fi
  # A marker left in place makes the next run report that this one did not finish.
  if [ "$locked" = 1 ] && [ "$dirty" = 0 ] && ! : 2>/dev/null > "$lockfile"; then warn 'the run marker could not be cleared'; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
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
  need HEARTBEAT_URL
  need BACKUP_FAILURE_URL
  command -v curl >/dev/null || fail 'required tool missing: curl'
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
# A directory lock written by the previous version of this script says nothing about whether its writer is alive.
legacy="$BACKUP_DIR/.nook-backup.lock"
[ ! -e "$legacy" ] && [ ! -L "$legacy" ] || fail 'a lock from an earlier version exists; follow docs/ops/BACKUP_RESTORE.md 6.8'
stage lock
lockfile="$BACKUP_DIR/.nook-backup.flock"
[ ! -L "$lockfile" ] && { [ ! -e "$lockfile" ] || [ -f "$lockfile" ]; } || fail 'lock path is not a regular file'
exec 9>>"$lockfile" || fail 'cannot open the lock file'
python3 -I -c 'import fcntl,os,stat,sys
held=os.fstat(9);named=os.lstat(sys.argv[1])
if not stat.S_ISREG(named.st_mode) or (held.st_dev,held.st_ino)!=(named.st_dev,named.st_ino): sys.exit(1)
fcntl.flock(9,fcntl.LOCK_EX|fcntl.LOCK_NB)' "$lockfile" 2>/dev/null || fail 'another writer holds the backup lock'
if [ -s "$lockfile" ]; then
  printf 'WARNING: the previous backup run did not finish (it was killed or the host stopped)\n' >&2
  [ -z "${BACKUP_FAILURE_URL:-}" ] || notify failure 'nook-backup: the previous run did not finish' \
    || printf 'WARNING: the failure notification could not be sent\n' >&2
fi
printf 'running %s\n' "$$" > "$lockfile" || fail 'cannot write the lock file'
locked=1
leftover=0
for d in "$BACKUP_DIR"/daily/.pending.* "$BACKUP_DIR"/weekly/.pending.* "$BACKUP_DIR"/monthly/.pending.*; do
  [ ! -e "$d" ] || leftover=$((leftover + 1))
done
[ "$leftover" = 0 ] || printf 'WARNING: %s unfinished staging directories remain; they are not recovery points\n' "$leftover" >&2
work="$(mktemp -d "${BACKUP_TMPDIR:-/tmp}/nook-backup.XXXXXX")"
printf '%s\n' "$DB_CA_PEM" > "$work/ca.pem"
# Do not inherit libpq redirects, service files, passfiles, startup options or unrelated credentials.
pg() (
  local _safe_path="$PATH" _safe_home="$work" _host="$BACKUP_DB_HOST" _port="${BACKUP_DB_PORT:-5432}" _db="$BACKUP_DB_NAME" _password="$BACKUP_DB_PASSWORD" key
  local _options="-c default_transaction_read_only=on -c search_path=pg_catalog -c statement_timeout=${BACKUP_STATEMENT_SECONDS}s -c lock_timeout=${BACKUP_LOCK_WAIT_SECONDS}s"
  export -n _safe_path _safe_home _host _port _db _password _options
  while IFS= read -r key; do unset "$key" 2>/dev/null || exit 1; done < <(compgen -e)
  export PATH="$_safe_path" HOME="$_safe_home" LC_ALL=C
  export PGHOST="$_host" PGPORT="$_port" PGDATABASE="$_db" PGUSER=nook_backup PGPASSWORD="$_password"
  export PGSSLMODE=verify-ca PGSSLROOTCERT="$_safe_home/ca.pem" PGPASSFILE=/dev/null PGCONNECT_TIMEOUT=10
  export PGOPTIONS="$_options"
  exec "$@"
)
# Database messages can quote data or settings, so only a fixed category of one is ever reported.
category() {
  local text; text="$(head -c 4000 "$1" 2>/dev/null)"
  case "$text" in
    *'password authentication failed'*|*'no password supplied'*|*'pg_hba.conf'*) echo 'authentication rejected';;
    *'terminating connection'*|*'closed unexpectedly'*|*'server closed the connection'*) echo 'connection ended by the server';;
    # pg_dump enforces --lock-wait-timeout with a statement timeout on its LOCK TABLE.
    *'lock timeout'*|*'could not obtain lock'*|*'statement timeout'*'LOCK TABLE'*) echo 'lock wait timed out';;
    *'statement timeout'*) echo 'statement timed out';;
    *certificate*|*'SSL error'*|*'does not support SSL'*) echo 'TLS verification or negotiation failed';;
    *'timeout expired'*) echo 'connection timed out';;
    *'Connection refused'*|*'could not connect'*|*'connection to server'*'failed'*|*'could not translate host'*) echo 'connection failed';;
    *'permission denied'*) echo 'permission denied';;
    *) echo 'unclassified database error';;
  esac
}
query() { local what="$1"; shift; pg psql -X -qAt -v ON_ERROR_STOP=1 "$@" 2>"$work/pg.err" || fail "$what ($(category "$work/pg.err"))"; }
sql() { query 'database preflight query failed' -c "$1"; }
stage preflight
server="$(sql 'SHOW server_version_num')"
[[ "$server" =~ ^17[0-9]{4}$ ]] || fail 'unexpected server major version'
for rel in _prisma_migrations audit_events payments resident_deposits deposit_transactions vacating_notices; do
  [ "$(sql "SELECT to_regclass('public.$rel') IS NOT NULL")" = t ] || fail 'database schema is not initialized'
done
# Explicit delimiter, independent of a user's psql configuration (-X).
ledger="$(query 'cannot read migration ledger' -F '|' -c "SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL), count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) FROM public._prisma_migrations")"
[[ "$ledger" =~ ^[1-9][0-9]*\|0$ ]] || fail 'empty or unfinished migration ledger'
migrations="${ledger%%|*}"
actual="$(sql 'SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name COLLATE "C"' | python3 -c 'import sys,hashlib; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())')" || fail 'cannot fingerprint migration ledger'
[ "$actual" = "$BACKUP_EXPECTED_MIGRATIONS_SHA256" ] || fail 'migration ledger does not match the approved release'
violations="$(query 'approved privilege verification failed' -f "$VERIFY_SQL")"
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
stage dump
if ! pg pg_dump --format=custom --serializable-deferrable --no-owner --no-acl --lock-wait-timeout="$((BACKUP_LOCK_WAIT_SECONDS * 1000))" 2>"$work/dump.err" \
  | env -i PATH="$PATH" LC_ALL=C HOME="$work" age "${recipients[@]}" 2>/dev/null \
  | python3 -I -c "$STREAM_DIGEST" "$pending/$artifact" > "$work/digest" 2>/dev/null; then
  detail="$(category "$work/dump.err")"
  [ -s "$work/dump.err" ] && [ "$detail" != 'unclassified database error' ] || detail='see platform logs'
  fail "dump, encryption or digest failed ($detail)"
fi
stream_sha="$(cat "$work/digest")"
[[ "$stream_sha" =~ ^[0-9a-f]{64}$ ]] || fail 'artifact digest generation failed'
[ -s "$pending/$artifact" ] || fail 'encrypted artifact is empty'
# Final directories are immutable recovery points. Rename a complete pair on the same filesystem.
# All cooperating writers hold the volume lock; rename cannot replace a nonempty successful directory.
stage publication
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
    note artifact "$name"; note size "$size"; note sha256 "$stream_sha"; note encryption ENCRYPTED
  fi
done
stage retention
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
note integrity VERIFIED
stage heartbeat
if [ -n "${HEARTBEAT_URL:-}" ]; then
  notify heartbeat "nook-backup succeeded: $name" || fail 'heartbeat failed'
fi
