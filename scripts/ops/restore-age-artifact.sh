#!/usr/bin/env bash
# Restore an age artifact into an explicitly identified disposable LOCAL cluster only.
# No remote-host override exists. The cluster must expose its operator-created UUID through
# the startup setting nook.disposable_cluster_id, and use a private Unix socket directory named
# nook-disposable-<UUID>. Also require its independently recorded pg_control_system identifier.
# Provision the three approved roles with provision.sql before this script. Admin and owner URLs
# are separate environment variables. The archive, grants and verification authenticate DIRECTLY
# as nook_migrator, never through an administrator's SET ROLE session.
# No raw tool errors are retained: reports contain fixed stages/counts/hashes only.
#
# Filesystem trust model (audit AUD-01/02/04). Every security-relevant file operation lives in ONE
# embedded Python helper (PYHELPER) so that it can use descriptors instead of re-resolvable paths:
#  * Artifact: opened once with O_NOFOLLOW, copied into an UNLINKED private file (no pathname, so no
#    other uid can reach it). That descriptor is hashed, compared with the manifest/trusted digest,
#    then handed to `age` as stdin and re-hashed afterwards. The bytes hashed are the bytes decrypted.
#    The source is also fstat-compared before/after the copy and its path identity is re-checked.
#  * Output directory: ancestors are validated, the directory is created with mkdirat relative to a
#    verified parent descriptor, files are written O_EXCL|O_NOFOLLOW relative to the directory
#    descriptor, and the directory's device:inode is re-verified on every access.
#  * Trust anchor (E-1): --expected-sha256 is mandatory for plan and run. The snapshot digest must equal it
#    AND the manifest before anything is decrypted; the manifest alone is never accepted.
#  * Identity key (E-2): absolute path without '.'/'..'; the leaf is opened relative to the verified parent
#    descriptor, then checked (owner, 0600, single link, size) and read through that descriptor. `check` and
#    `decrypt` are separate processes: each does this once, and a content hash binds them. age receives the
#    bytes through an inherited pipe (/dev/fd/N); no key bytes appear in argv, environment or files.
#  * The identity may not lie under THIS script's repository tree (compared by device:inode, so path
#    spelling does not matter). Other checkouts or worktrees of the repository are not detected.
#  * ACLs: on macOS, validated directories may not carry an ACL that ALLOWS a write-class right, and the
#    identity may not carry any ALLOW entry. Elsewhere only mode bits are checked (Linux POSIX ACL grants
#    surface in the group bits; other ACL models are not inspected).
#  * Credentials move from the URL parser as NUL-delimited records (never line-oriented eval).
# Residual trust boundary: the same Unix user (or root) can always tamper with this process.
set -Eeuo pipefail
umask 077
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$HERE/../.." && pwd -P)"
KIT="$ROOT/docs/production/deploy-kit"
die() { printf 'STOP: %s\n' "$1" >&2; exit 2; }
usage() {
  cat >&2 <<'HELP'
usage: restore-age-artifact.sh <plan|run|cleanup> [options]
 --admin-env VAR          isolated provisioner URL variable (default DRILL_ADMIN_URL)
 --restore-env VAR        direct nook_migrator URL variable (default DRILL_RESTORE_URL)
 --cluster-id DIGITS      independently recorded pg_control_system system identifier
 --disposable-id UUID     operator-created nook.disposable_cluster_id startup value
 --target-db NAME         new nook_restore_drill_[a-z0-9_]{1,40} database
 --confirm-target S:P/DB  exact private socket directory:port/database
 --out-dir DIR            new restricted report directory (absolute, no '..'); existing receipt directory for cleanup
 --artifact FILE --manifest FILE --identity-file FILE   required for plan/run
 --expected-sha256 HEX    REQUIRED for plan/run, once: SHA-256 (64 hex digits) from the operator's independent
                          record of the backup job's NOOK-ARTIFACT-DIGEST line (BACKUP_RESTORE.md 6.5).
                          Never copy it from the manifest or compute it from the stored artifact.
 --yes-create-database    required for run
URLs must use host=/absolute/private/socket in their query; TCP and service options are forbidden.
cleanup requires the matching external receipt, database OID, cluster identity and database marker.
Environment: NOOK_RESTORE_TMPDIR (else TMPDIR, else /tmp) holds the unlinked ciphertext snapshot;
it needs room for one copy of the artifact and must not be writable by other users.
HELP
  exit 2
}
cmd="${1:-}"; [ -n "$cmd" ] || usage; shift
ADMIN_ENV=DRILL_ADMIN_URL; OWNER_ENV=DRILL_RESTORE_URL; CLUSTER_ID=''; DISPOSABLE_ID=''
TARGET=''; CONFIRM=''; OUT=''; ARTIFACT=''; MANIFEST=''; IDENTITY=''; EXPECTED=''; YES=0; STARTED=''; EXPECTED_SEEN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --admin-env) ADMIN_ENV="${2:?}"; shift 2;;
    --restore-env) OWNER_ENV="${2:?}"; shift 2;;
    --cluster-id) CLUSTER_ID="${2:?}"; shift 2;;
    --disposable-id) DISPOSABLE_ID="${2:?}"; shift 2;;
    --target-db) TARGET="${2:?}"; shift 2;;
    --confirm-target) CONFIRM="${2:?}"; shift 2;;
    --out-dir) OUT="${2:?}"; shift 2;;
    --artifact) ARTIFACT="${2:?}"; shift 2;;
    --manifest) MANIFEST="${2:?}"; shift 2;;
    --identity-file) IDENTITY="${2:?}"; shift 2;;
    --expected-sha256)
      [ $# -ge 2 ] || die 'a trusted external --expected-sha256 (exactly 64 hex digits) is required'
      [ "$EXPECTED_SEEN" = 0 ] || die '--expected-sha256 may be given only once'
      EXPECTED_SEEN=1; EXPECTED="$2"; shift 2;;
    --yes-create-database) YES=1; shift;;
    *) usage;;
  esac
done
case "$cmd" in plan|run|cleanup) ;; *) usage;; esac
if [ "$cmd" != cleanup ]; then
  # E-1: every path that reads an artifact (plan, run) needs an externally supplied digest. No fallback.
  [[ "$EXPECTED" =~ ^[0-9a-fA-F]{64}$ ]] || die 'a trusted external --expected-sha256 (exactly 64 hex digits) is required'
  EXPECTED="$(printf '%s' "$EXPECTED" | tr 'A-F' 'a-f')"
fi
[[ "$TARGET" =~ ^nook_restore_drill_[a-z0-9_]{1,40}$ ]] || die 'invalid disposable database name'
[[ "$CLUSTER_ID" =~ ^[1-9][0-9]{9,19}$ ]] || die 'explicit cluster identity required'
[[ "$DISPOSABLE_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || die 'explicit disposable UUID required'
for v in "$ADMIN_ENV" "$OWNER_ENV"; do [[ "$v" =~ ^[A-Z][A-Z0-9_]*$ ]] || die 'invalid URL variable name'; done
[ -n "$OUT" ] || die 'report directory required'
IFS= read -r -d '' PYHELPER <<'PY' || true
import datetime,errno,hashlib,json,os,pathlib,re,secrets,stat,subprocess,sys,unicodedata
from urllib.parse import urlsplit,parse_qs,unquote
UID=os.getuid()
CL=getattr(os,'O_CLOEXEC',0)
DIRF=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|CL
FILEF=os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|CL
CHUNK=1<<20
class Stop(Exception): pass
def stop(): raise Stop()
def emit(*pairs):
 # Structured transfer: NUL-terminated key, NUL-terminated value, closing END record.
 out=sys.stdout.buffer
 for k,v in pairs: out.write(k.encode('ascii')+b'\0'+v.encode('utf-8')+b'\0')
 out.write(b'END\0\0');out.flush()
def ctl(c): return unicodedata.category(c) in ('Cc','Cs','Zl','Zp')
# ---- credentials -------------------------------------------------------------------------------
def cred(v):
 # Exactly one percent-decoding pass; every '%' must introduce two hex digits; strict UTF-8;
 # control and line/paragraph separator characters are unsupported (rejected, never transformed).
 if not re.fullmatch(r'(?:[^%]|%[0-9A-Fa-f]{2})*',v): stop()
 d=unquote(v,errors='strict')
 if any(ctl(c) for c in d): stop()
 return d
def url():
 raw=os.environ['URL'];disposable=os.environ['DISPOSABLE_ID']
 # urlsplit silently deletes TAB/CR/LF, so raw control characters must be refused BEFORE parsing.
 if any(ord(c)<32 or ord(c)==127 or 0x80<=ord(c)<=0x9f for c in raw): stop()
 u=urlsplit(raw);q=parse_qs(u.query,strict_parsing=True)
 if u.scheme not in ('postgres','postgresql') or u.hostname is not None or u.fragment or u.path!='/postgres': stop()
 if set(q)!={'host','port'} or any(len(v)!=1 for v in q.values()): stop()
 user=cred(u.username or '');password=cred(u.password or '')
 if not re.fullmatch(r'[a-z_][a-z0-9_]{0,62}',user) or not password: stop()
 port=q['port'][0]
 if not re.fullmatch(r'[0-9]{1,5}',port) or not 1<=int(port)<=65535: stop()
 p=pathlib.Path(q['host'][0]);st=p.lstat()
 if not p.is_absolute() or p.is_symlink() or not stat.S_ISDIR(st.st_mode) or st.st_uid!=UID or stat.S_IMODE(st.st_mode)!=0o700: stop()
 if p.name!='nook-disposable-'+disposable: stop()
 # Reject replaceable ancestors; a root-owned sticky temporary directory is acceptable.
 for parent in p.resolve().parents:
  st=parent.stat()
  if st.st_uid not in (0,UID) or (st.st_mode&0o022 and not (st.st_uid==0 and st.st_mode&stat.S_ISVTX)): stop()
 os.close(chain(str(p.resolve())))
 emit(('HOST',str(p.resolve())),('PORT',str(int(port))),('USER',user),('PASS',password))
# ---- descriptor-anchored directories --------------------------------------------------------------
ACL_WRITE={'write','append','delete','delete_child','writeattr','writeextattr','writesecurity','chown'}
def check_acl(fd,private=False):
 # macOS only: an ACL can grant what the mode bits deny. Deny entries are harmless (home folders carry
 # them). `private` refuses every allow entry. Anything unreadable or unrecognized fails closed.
 if sys.platform!='darwin': return
 import ctypes
 lib=ctypes.CDLL(None,use_errno=True)
 lib.acl_get_fd_np.restype=ctypes.c_void_p;lib.acl_get_fd_np.argtypes=[ctypes.c_int,ctypes.c_int]
 lib.acl_to_text.restype=ctypes.c_void_p;lib.acl_to_text.argtypes=[ctypes.c_void_p,ctypes.c_void_p]
 lib.acl_free.argtypes=[ctypes.c_void_p]
 acl=lib.acl_get_fd_np(fd,0x100)  # ACL_TYPE_EXTENDED
 if not acl:
  if ctypes.get_errno()==errno.ENOENT: return  # no ACL
  stop()
 text=lib.acl_to_text(acl,None)
 if not text: stop()
 lines=ctypes.string_at(text).decode('utf-8').splitlines()
 lib.acl_free(text);lib.acl_free(acl)
 for line in lines:
  if not line or line.startswith('!#'): continue
  fields=line.split(':')
  kind=fields[-2].split(',')[0]
  if kind=='deny': continue
  if kind!='allow' or private or ACL_WRITE&set(fields[-1].split(',')): stop()
def safe_dir(fd):
 st=os.fstat(fd)
 if not stat.S_ISDIR(st.st_mode) or st.st_uid not in (0,UID): stop()
 if st.st_mode&0o022 and not (st.st_uid==0 and st.st_mode&stat.S_ISVTX): stop()
 check_acl(fd)
 return st
def split_abs(p):
 if not p.startswith('/') or '\0' in p: stop()
 parts=p.split('/')[1:]
 if not parts or any(c in ('','.','..') for c in parts): stop()
 return parts
def chain(path,seen=None):
 # Every existing lexical component may be a symlink only if root owns it (e.g. macOS /tmp).
 cur=''
 for c in path.split('/')[1:]:
  cur+='/'+c;st=os.lstat(cur)
  if stat.S_ISLNK(st.st_mode) and st.st_uid!=0: stop()
 # Walk the RESOLVED path component by component with O_NOFOLLOW, validating each ancestor.
 fd=os.open('/',DIRF)
 try:
  ids=[idof(safe_dir(fd))]
  real=os.path.realpath(path)
  for c in ([] if real=='/' else real.split('/')[1:]):
   nfd=os.open(c,DIRF,dir_fd=fd);os.close(fd);fd=nfd;ids.append(idof(safe_dir(fd)))
  if seen is not None: seen.extend(ids)
  return fd
 except BaseException:
  os.close(fd);raise
def split_leaf(path):
 parts=split_abs(path)
 if len(parts)<2: stop()
 return '/'+'/'.join(parts[:-1]),parts[-1]
def idof(st): return '%d:%d'%(st.st_dev,st.st_ino)
def open_out(out,create=False,ident=None):
 parent,leaf=split_leaf(out);pfd=chain(parent)
 try:
  if create: os.mkdir(leaf,0o700,dir_fd=pfd)  # EEXIST for anything, including a symlink
  dfd=os.open(leaf,DIRF,dir_fd=pfd)
 finally: os.close(pfd)
 try:
  st=os.fstat(dfd)
  if not stat.S_ISDIR(st.st_mode) or st.st_uid!=UID or stat.S_IMODE(st.st_mode)!=0o700: stop()
  if ident is not None and idof(st)!=ident: stop()
  check_acl(dfd)
  return dfd,st
 except BaseException:
  os.close(dfd);raise
def outcheck(out):
 parent,leaf=split_leaf(out);pfd=chain(parent)
 try:
  try: os.lstat(leaf,dir_fd=pfd)
  except FileNotFoundError: return
  stop()
 finally: os.close(pfd)
def mkout(out):
 dfd,st=open_out(out,create=True)
 try: os.fsync(dfd)
 finally: os.close(dfd)
 emit(('ID',idof(st)))
def put(out,ident,name,data):
 if name not in ('receipt.json','report.txt'): stop()
 dfd,_=open_out(out,ident=ident)
 try:
  fd=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|CL,0o600,dir_fd=dfd)
  with os.fdopen(fd,'wb') as f:
   f.write(data);f.flush();os.fsync(f.fileno())
  os.fsync(dfd)
 finally: os.close(dfd)
 # Re-verify the directory is still the one that was anchored when the file was created.
 dfd,_=open_out(out,ident=ident);os.close(dfd)
def put_report(out,ident,text): put(out,ident,'report.txt',text.encode('utf-8'))
def put_receipt(out,ident,*values):
 put(out,ident,'receipt.json',json.dumps(dict(zip(('target','cluster','uuid','host','port','oid','run','started'),values))).encode('utf-8'))
def receipt(out,target,cluster,uuid,host,port):
 dfd,_=open_out(out)
 try:
  fd=os.open('receipt.json',FILEF,dir_fd=dfd)
  try:
   s=os.fstat(fd)
   if not stat.S_ISREG(s.st_mode) or s.st_uid!=UID or stat.S_IMODE(s.st_mode)!=0o600 or s.st_nlink!=1 or s.st_size>65536: stop()
   data=b''
   while True:
    b=os.read(fd,65537-len(data))
    if not b: break
    data+=b
  finally: os.close(fd)
 finally: os.close(dfd)
 d=json.loads(data.decode('utf-8'))
 if [d['target'],d['cluster'],d['uuid'],d['host'],d['port']]!=[target,cluster,uuid,host,port]: stop()
 if type(d['oid']) is not str or not d['oid'].isdigit() or not re.fullmatch('[0-9a-f]{32}',d['run']): stop()
 if type(d['started']) is not str or not d['started']: stop()
 emit(('OID',d['oid']),('RUN',d['run']),('STARTED',d['started']))
# ---- artifact snapshot ------------------------------------------------------------------------------
def key_of(st): return (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
def hash_fd(fd):
 # pread: independent of (and not disturbing) the descriptor's file offset.
 h=hashlib.sha256();off=0
 while True:
  b=os.pread(fd,CHUNK,off)
  if not b: return h.hexdigest(),off
  h.update(b);off+=len(b)
def private_tmpfile():
 # Unlinked file in a freshly created 0700 directory below a validated temporary directory.
 base=(os.environ.get('NOOK_RESTORE_TMPDIR') or os.environ.get('TMPDIR') or '/tmp').rstrip('/') or '/'
 if base=='/': stop()
 split_abs(base);tfd=chain(base);name='.nook-restore-'+secrets.token_hex(16)
 try:
  os.mkdir(name,0o700,dir_fd=tfd)
  try:
   sfd=os.open(name,DIRF,dir_fd=tfd)
   try:
    fd=os.open('snapshot',os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|CL,0o600,dir_fd=sfd)
    os.unlink('snapshot',dir_fd=sfd)
   finally: os.close(sfd)
  finally: os.rmdir(name,dir_fd=tfd)
 finally: os.close(tfd)
 return fd
def snapshot(artifact,limit):
 src=os.open(artifact,FILEF)  # a symlink in the final component fails closed (ELOOP)
 snap=None
 try:
  st0=os.fstat(src)
  if not stat.S_ISREG(st0.st_mode) or st0.st_size!=limit: stop()
  snap=private_tmpfile();total=0
  while True:
   b=os.read(src,CHUNK)
   if not b: break
   total+=len(b)
   if total>limit: stop()
   view=memoryview(b)
   while view: view=view[os.write(snap,view):]
  st1=os.fstat(src)
  if key_of(st0)!=key_of(st1) or total!=limit: stop()  # modified while being copied
  path=os.lstat(artifact)
  if (path.st_dev,path.st_ino)!=(st0.st_dev,st0.st_ino): stop()  # pathname now names another object
  digest,size=hash_fd(snap)  # hash of the exact bytes that will be consumed
  if size!=total: stop()
  return snap,digest,st0
 except BaseException:
  if snap is not None: os.close(snap)
  raise
 finally: os.close(src)
def still_same(artifact,st0):
 p=os.lstat(artifact)
 if (p.st_dev,p.st_ino)!=(st0.st_dev,st0.st_ino): stop()
def read_small(path,limit=65536):
 fd=os.open(path,FILEF)
 try:
  st=os.fstat(fd)
  if not stat.S_ISREG(st.st_mode) or st.st_size>limit: stop()
  data=b''
  while True:
   b=os.read(fd,limit+1-len(data))
   if not b: break
   data+=b
  if len(data)>limit: stop()
  return data
 finally: os.close(fd)
KEYMAX=8192
def open_key(path,root):
 # No textual normalization: relative paths and '.', '..' or empty components are refused, every parent is
 # walked by descriptor, and the leaf is opened relative to that verified descriptor.
 parent,leaf=split_leaf(path)
 seen=[];pfd=chain(parent,seen)
 try:
  if idof(os.stat(root)) in seen: stop()  # inside the repository, however the path was spelled
  fd=os.open(leaf,FILEF,dir_fd=pfd)
 finally: os.close(pfd)
 try:
  st=os.fstat(fd)
  if not stat.S_ISREG(st.st_mode): stop()
  if st.st_uid!=UID: stop()
  if stat.S_IMODE(st.st_mode)!=0o600 or not st.st_size or st.st_nlink!=1: stop()
  check_acl(fd,private=True)
  return fd,st
 except BaseException:
  os.close(fd);raise
def read_key(path,root):
 # Read the identity once, through the object that was validated; later use never reopens the path.
 fd,st=open_key(path,root)
 try:
  if st.st_size>KEYMAX: stop()
  data=b''
  while True:
   b=os.read(fd,KEYMAX+1-len(data))
   if not b: break
   data+=b
  if len(data)!=st.st_size or key_of(os.fstat(fd))!=key_of(st): stop()
  return data
 finally: os.close(fd)
def unique(pairs):
 d={}
 for key,value in pairs:
  if key in d: stop()
  d[key]=value
 return d
def check(a,m,k,root,expected):
 keysha=hashlib.sha256(read_key(k,root)).hexdigest()
 if not re.fullmatch('[0-9a-f]{64}',expected or ''): stop()  # E-1: no external digest, no restore
 a=pathlib.Path(a)
 info=json.loads(read_small(m).decode('utf-8'),object_pairs_hook=unique)
 if type(info) is not dict or set(info)!={'object','bytes','sha256','server_version','migrations','taken_at'}: stop()
 if type(info['bytes']) is not int or not 1<=info['bytes']<=2**63-1: stop()
 if type(info['migrations']) is not int or not 1<=info['migrations']<=2**31-1: stop()
 for key in ('object','sha256','server_version','taken_at'):
  if type(info[key]) is not str: stop()
 if not re.fullmatch('[0-9a-f]{64}',info['sha256']) or info['server_version']!='17': stop()
 if not re.fullmatch(r'\d{8}T\d{6}Z',info['taken_at']): stop()
 datetime.datetime.strptime(info['taken_at'],'%Y%m%dT%H%M%SZ')
 obj=pathlib.PurePosixPath(info['object'])
 if obj.is_absolute() or '..' in obj.parts or obj.name!=a.name or obj.parts[0] not in ('daily','weekly','monthly') or info['object']!=obj.as_posix(): stop()
 if len(obj.parts) not in (2,3) or (len(obj.parts)==3 and obj.parts[1]!=a.name.removesuffix('.dump.age')): stop()
 if not re.fullmatch(r'nook-\d{8}T\d{6}Z(?:-[0-9a-f]{32})?\.dump\.age',a.name): stop()
 if not a.name.startswith('nook-'+info['taken_at']): stop()
 snap,digest,_=snapshot(str(a),info['bytes']);os.close(snap)
 if digest!=info['sha256']: stop()
 if expected!=digest: stop()  # external digest vs the bytes actually snapshotted
 emit(('MIGRATIONS',str(info['migrations'])),('SHA',digest),('BYTES',str(info['bytes'])),('KEYSHA',keysha))
def decrypt(a,sha,nbytes,key,root,keysha):
 # Authoritative consumption path. `sha` is the EXTERNALLY supplied digest (E-1), never a manifest value:
 # it is re-established over the bytes actually consumed. A replaced/changed artifact never reaches age.
 if not re.fullmatch('[0-9a-f]{64}',sha) or not re.fullmatch('[0-9a-f]{64}',keysha) or not re.fullmatch('[1-9][0-9]*',nbytes): stop()
 keydata=read_key(key,root)
 if hashlib.sha256(keydata).hexdigest()!=keysha: stop()  # identity changed since validation (E-2)
 snap,digest,st0=snapshot(a,int(nbytes))
 rfd=None
 try:
  if digest!=sha: stop()
  still_same(a,st0)
  # Identity goes to age through a pipe (kernel memory only): nothing on disk, in argv or in the environment.
  # age is started BEFORE the key is written, so it drains the pipe while we fill it: no pipe capacity is
  # assumed. Our read end is closed first, so a child that exits early gives EPIPE instead of a hang.
  rfd,wfd=os.pipe()
  child=None
  try:
   keyarg='/dev/fd/%d'%rfd
   if not os.path.exists(keyarg): stop()
   os.lseek(snap,0,os.SEEK_SET)
   env={'PATH':os.environ['PATH'],'HOME':'/nonexistent','LC_ALL':'C'}
   sys.stdout.flush()
   child=subprocess.Popen(['age','-d','-i',keyarg],stdin=snap,stdout=1,stderr=subprocess.DEVNULL,env=env,close_fds=True,pass_fds=(rfd,))
   os.close(rfd);rfd=None
   view=memoryview(keydata)
   while view: view=view[os.write(wfd,view):]  # BrokenPipeError fails closed
   os.close(wfd);wfd=None
   rc=child.wait()
  finally:
   if wfd is not None: os.close(wfd)
   if child is not None and child.poll() is None:
    child.kill();child.wait()
 finally:
  if rfd is not None: os.close(rfd)
 again,size=hash_fd(snap)
 if rc!=0 or again!=sha or size!=int(nbytes): stop()
 still_same(a,st0)
def main():
 try:
  cmd,*args=sys.argv[1:]
  {'url':url,'check':check,'decrypt':decrypt,'outcheck':outcheck,'mkout':mkout,'put-report':put_report,
   'put-receipt':put_receipt,'receipt':receipt}[cmd](*args)
 except BaseException:
  sys.exit(2)
main()
PY
helper() { python3 -I -c "$PYHELPER" "$@" 2>/dev/null; }
# Structured record transfer: NUL-delimited key/value pairs closed by an END record. Values are
# assigned with printf -v (never eval) and may hold any byte except NUL. A missing END means the
# helper failed part-way, so nothing it printed is trusted.
read_records() {
  local prefix="$1" allowed=" $2 " key value finished=0
  while IFS= read -r -d '' key && IFS= read -r -d '' value; do
    if [ "$key" = END ]; then finished=1; break; fi
    case "$allowed" in *" $key "*) ;; *) return 1;; esac
    printf -v "${prefix}${key}" '%s' "$value"
  done
  [ "$finished" = 1 ]
}
# The URL travels in the environment only; every failure maps to the same sanitized message.
parse_url() {
  local prefix="$1" var="$2"
  read_records "${prefix}_" 'HOST PORT USER PASS' < <(URL="${!var:-}" DISPOSABLE_ID="$DISPOSABLE_ID" python3 -I -c "$PYHELPER" url 2>/dev/null) || die 'invalid isolated connection configuration'
  local u="${prefix}_USER" p="${prefix}_PASS" h="${prefix}_HOST" o="${prefix}_PORT"
  [ -n "${!u:-}" ] && [ -n "${!p:-}" ] && [ -n "${!h:-}" ] && [ -n "${!o:-}" ] || die 'invalid isolated connection configuration'
}
parse_url ADM "$ADMIN_ENV"
parse_url OWN "$OWNER_ENV"
[ "$OWN_USER" = nook_migrator ] || die 'restore URL must authenticate directly as nook_migrator'
case "$ADM_USER" in nook_migrator|nook_app|nook_backup) die 'provisioning identity must be separate';; esac
[ "$ADM_HOST:$ADM_PORT" = "$OWN_HOST:$OWN_PORT" ] || die 'provisioning and restore endpoints differ'
[ "$CONFIRM" = "$ADM_HOST:$ADM_PORT/$TARGET" ] || die 'target confirmation mismatch'
for f in provision.sql grants.sql verify_privileges.sql; do [ -f "$KIT/$f" ] || die 'approved SQL file missing'; done
PEER="$(id -un)"
# Clear ALL exported variables, not just known PG names. Password export uses a shell builtin,
# so credentials are never arguments to env or another external launcher.
client() (
  local who="$1" db="$2" _safe_path="$PATH" _safe_home=/nonexistent _socket="$ADM_HOST" _port="$ADM_PORT" _peer="$PEER" _user _password key
  shift 2
  if [ "$who" = admin ]; then _user="$ADM_USER"; _password="$ADM_PASS"; else _user="$OWN_USER"; _password="$OWN_PASS"; fi
  export -n _safe_path _safe_home _socket _port _peer _user _password
  while IFS= read -r key; do unset "$key" 2>/dev/null || exit 2; done < <(compgen -e)
  export PATH="$_safe_path" HOME="$_safe_home" LC_ALL=C
  export PGHOST="$_socket" PGPORT="$_port" PGUSER="$_user" PGPASSWORD="$_password" PGDATABASE="$db"
  export PGSSLMODE=disable PGREQUIREPEER="$_peer" PGPASSFILE=/dev/null PGCONNECT_TIMEOUT=10
  export PGOPTIONS='-c search_path=pg_catalog'
  exec "$@"
)
query() { client "$1" "$2" psql -X -qAt -F '|' -v ON_ERROR_STOP=1 -h "$ADM_HOST" -p "$ADM_PORT" -U "$( [ "$1" = admin ] && printf %s "$ADM_USER" || printf %s "$OWN_USER" )" -d "$2" -c "$3" 2>/dev/null; }
assert_admin() {
  local answer start
  answer="$(query admin postgres "SELECT current_setting('nook.disposable_cluster_id',true),system_identifier::text,pg_postmaster_start_time()::text,(inet_server_addr() IS NULL AND current_setting('listen_addresses')=''),session_user,current_database() FROM pg_control_system()")" || die 'cluster identity verification failed'
  IFS='|' read -r uuid sys start local_socket user db <<< "$answer"
  [ "$uuid" = "$DISPOSABLE_ID" ] && [ "$sys" = "$CLUSTER_ID" ] && [ "$local_socket" = t ] && [ "$user" = "$ADM_USER" ] && [ "$db" = postgres ] || die 'cluster identity mismatch'
  [ -n "$start" ] || die 'missing cluster start identity'
  if [ -z "$STARTED" ]; then STARTED="$start"; else [ "$STARTED" = "$start" ] || die 'cluster process changed'; fi
}
assert_owner() {
  local db="$1" answer
  answer="$(query owner "$db" "SELECT current_setting('nook.disposable_cluster_id',true),pg_postmaster_start_time()::text,(inet_server_addr() IS NULL AND current_setting('listen_addresses')=''),session_user,current_database(),EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) UNION ALL SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user))")" || die 'restricted restore identity verification failed'
  [ "$answer" = "$DISPOSABLE_ID|$STARTED|t|nook_migrator|$db|f" ] || die 'restricted restore identity mismatch or elevated capabilities'
}
admin_sql() { assert_admin; query admin "$1" "$2" >/dev/null || die 'guarded provisioning operation failed'; }
owner_file() { assert_owner "$TARGET"; client owner "$TARGET" psql -X -qAt -v ON_ERROR_STOP=1 -h "$ADM_HOST" -p "$ADM_PORT" -U nook_migrator -d "$TARGET" -f "$1" 2>/dev/null; }
# Strictly validate once: required keys, no duplicates, exact types, valid timestamp/object, and a
# snapshot hash equal to the manifest. The authoritative check is repeated by `decrypt` on the bytes
# actually consumed, against the digest fixed here.
check_artifact() {
  [ -n "$ARTIFACT" ] && [ -n "$MANIFEST" ] && [ -n "$IDENTITY" ] || die 'artifact, manifest and identity file required'
  read_records META_ 'MIGRATIONS SHA BYTES KEYSHA' < <(python3 -I -c "$PYHELPER" check "$ARTIFACT" "$MANIFEST" "$IDENTITY" "$ROOT" "$EXPECTED" 2>/dev/null) || die 'artifact, manifest or identity validation failed'
  MIGRATIONS="${META_MIGRATIONS:-}"; SHA="${META_SHA:-}"; BYTES="${META_BYTES:-}"; KEYSHA="${META_KEYSHA:-}"
  [ -n "$MIGRATIONS" ] && [ -n "$SHA" ] && [ -n "$BYTES" ] && [ -n "$KEYSHA" ] && [ "$SHA" = "$EXPECTED" ] || die 'artifact, manifest or identity validation failed'
}
if [ "$cmd" != cleanup ]; then
  check_artifact
  helper outcheck "$OUT" || die 'report directory unavailable or unsafe'
  if [ "$cmd" = plan ]; then
    printf 'Local disposable restore plan; no database contacted.\nRestricted archive login: nook_migrator\nManifest integrity and migration count validated.\nNo raw tool diagnostics will be retained.\n'
    exit 0
  fi
  [ "$YES" = 1 ] || die 'run requires --yes-create-database'
  OUT_ID=''
  read_records OUT_ 'ID' < <(python3 -I -c "$PYHELPER" mkout "$OUT" 2>/dev/null) || die 'cannot create report directory'
  OUT_ID="${OUT_ID:-}"; [ -n "$OUT_ID" ] || die 'cannot create report directory'
fi
tools=psql; [ "$cmd" = cleanup ] || tools="psql pg_restore age"
for tool in $tools; do command -v "$tool" >/dev/null || die "required tool missing: $tool"; done
# Cleanup validates its protected receipt BEFORE any connection. Receipt is not read from the restored database.
if [ "$cmd" = cleanup ]; then
  read_records RCPT_ 'OID RUN STARTED' < <(python3 -I -c "$PYHELPER" receipt "$OUT" "$TARGET" "$CLUSTER_ID" "$DISPOSABLE_ID" "$ADM_HOST" "$ADM_PORT" 2>/dev/null) || die 'cleanup receipt target mismatch or invalid receipt'
  OID="${RCPT_OID:-}"; RUN_ID="${RCPT_RUN:-}"; STARTED="${RCPT_STARTED:-}"
  [ -n "$OID" ] && [ -n "$RUN_ID" ] && [ -n "$STARTED" ] || die 'cleanup receipt target mismatch or invalid receipt'
  assert_admin
  marker="nook-disposable:$DISPOSABLE_ID:$CLUSTER_ID:$RUN_ID"
  actual="$(query admin postgres "SELECT oid::text,shobj_description(oid,'pg_database'),pg_get_userbyid(datdba) FROM pg_database WHERE datname='$TARGET'")" || die 'cleanup identity verification failed'
  [ "$actual" = "$OID|$marker|nook_migrator" ] || die 'cleanup database identity mismatch'
  admin_sql postgres "DROP DATABASE \"$TARGET\""
  printf 'Guarded disposable database cleanup completed. Receipt retained.\n'
  exit 0
fi
version="$(pg_restore --version 2>/dev/null)" || die 'cannot inspect restore client'
[[ "$version" =~ ^pg_restore\ \(PostgreSQL\)\ 17\. ]] || die 'PostgreSQL 17 restore client required'
assert_admin
server="$(query admin postgres 'SHOW server_version_num')" || die 'server inspection failed'
[[ "$server" =~ ^17[0-9]{4}$ ]] || die 'PostgreSQL 17 target required'
assert_owner postgres
[ "$(query admin postgres "SELECT count(*) FROM pg_database WHERE datname='$TARGET'")" = 0 ] || die 'target database already exists'
RUN_ID="$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
marker="nook-disposable:$DISPOSABLE_ID:$CLUSTER_ID:$RUN_ID"
admin_sql postgres "CREATE DATABASE \"$TARGET\" TEMPLATE template0 ENCODING 'UTF8' OWNER nook_migrator"
admin_sql postgres "COMMENT ON DATABASE \"$TARGET\" IS '$marker'"
# Database/schema access follows provision.sql; no table-level privilege matrix here.
admin_sql postgres "REVOKE ALL ON DATABASE \"$TARGET\" FROM PUBLIC"
admin_sql postgres "GRANT CONNECT ON DATABASE \"$TARGET\" TO nook_app,nook_backup"
assert_owner "$TARGET"
query owner "$TARGET" 'REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO nook_app,nook_backup' >/dev/null || die 'schema provisioning failed'
OID="$(query admin postgres "SELECT oid::text FROM pg_database WHERE datname='$TARGET'")" || die 'cannot record database identity'
[[ "$OID" =~ ^[0-9]+$ ]] || die 'invalid database identity'
helper put-receipt "$OUT" "$OUT_ID" "$TARGET" "$CLUSTER_ID" "$DISPOSABLE_ID" "$ADM_HOST" "$ADM_PORT" "$OID" "$RUN_ID" "$STARTED" || die 'receipt publication failed; retain disposable cluster for manual review'
# Reports are created exclusively relative to the verified output directory descriptor.
put_report() { helper put-report "$OUT" "$OUT_ID" "$1" || die 'report publication failed; retain disposable database and receipt for guarded cleanup'; }
# `helper decrypt` snapshots the ciphertext, verifies it against the EXTERNAL digest and the identity against
# its validated hash, and only then runs age on that very descriptor with the key on an inherited pipe. It never receives database credentials.
assert_owner "$TARGET"
if ! helper decrypt "$ARTIFACT" "$EXPECTED" "$BYTES" "$IDENTITY" "$ROOT" "$KEYSHA" | client owner "$TARGET" pg_restore --host="$ADM_HOST" --port="$ADM_PORT" --username=nook_migrator --dbname="$TARGET" --no-owner --no-acl --exit-on-error --single-transaction --no-password 2>/dev/null; then
  put_report "$(printf 'FAIL stage=decrypt_restore; no raw diagnostics retained.\n')"
  die 'decrypt/restore failed; retain the disposable database and matching receipt for guarded cleanup'
fi
owner_file "$KIT/grants.sql" >/dev/null || die 'approved grants application failed'
violations="$(owner_file "$KIT/verify_privileges.sql")" || die 'approved privilege verification failed'
[ -z "$violations" ] || die 'approved privilege verification found violations'
assert_owner "$TARGET"
ledger="$(query owner "$TARGET" "SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) FROM public._prisma_migrations")" || die 'restored ledger verification failed'
[ "$ledger" = "$MIGRATIONS|0" ] || die 'restored migration count mismatch'
put_report "$(printf 'PASS\nsha256=%s\nbytes=%s\nmigrations=%s\nprivilege_violations=0\nNo raw diagnostics retained. Row correctness and application behavior require separate verification.\n' "$SHA" "$BYTES" "$MIGRATIONS")"
printf 'RESULT: PASS; restricted local restore and approved privilege checks completed.\n'
