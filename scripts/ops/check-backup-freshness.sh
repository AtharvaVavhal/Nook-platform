#!/bin/sh
# Missed-run detection that does not depend on the platform that runs the backups. Run it daily, away from Railway,
# against a CSV export of the external digest record (docs/ops/backup-digest-record-template.csv).
#   sh scripts/ops/check-backup-freshness.sh <record.csv> [max-age-hours, default 26]
# Exit 0: a recent accepted backup is recorded. 1: the newest accepted one is too old. 2: the check could not be made,
# including any malformed row. A backup with a FAILED row never counts. This proves only what the record says: not that
# the file exists or restores.
set -u
[ $# -ge 1 ] || { echo 'usage: check-backup-freshness.sh <record.csv> [max-age-hours]' >&2; exit 2; }
exec python3 -I - "$1" "${2:-26}" <<'PY'
import csv,datetime,io,re,sys
HEADER='backup_filename,backup_timestamp_utc,sha256,size_bytes,backup_execution_id,recorded_by,recorded_at_utc,verification_status,verified_by,notes'.split(',')
ACCEPTED={'RECORDED','DOWNLOAD_MATCHED','RESTORE_PASSED'}
def unknown(message):
    print('UNKNOWN: '+message);sys.exit(2)
def utc(text):
    for shape in ('%Y-%m-%dT%H:%M:%SZ','%Y%m%dT%H%M%SZ'):
        try: return datetime.datetime.strptime(text,shape).replace(tzinfo=datetime.timezone.utc)
        except ValueError: pass
    return None
try:
    limit=float(sys.argv[2])
    if not 0<limit<=24*31: raise ValueError()
    with open(sys.argv[1],encoding='utf-8-sig',errors='strict',newline='') as f: text=f.read(5_000_000)
    rows=list(csv.reader(io.StringIO(text,newline=''),strict=True))
except (OSError,ValueError,UnicodeError,csv.Error):
    unknown('cannot read the record or the age limit is invalid')
if not rows or rows[0]!=HEADER: unknown('the header is not the digest record template')
now=datetime.datetime.now(datetime.timezone.utc);good={};failed=set();identity={}
for number,row in enumerate(rows[1:],2):
    if not any(row): continue
    def bad(field): unknown(f'row {number}: invalid {field}')
    if len(row)!=len(HEADER): bad('number of columns')
    r=dict(zip(HEADER,row))
    name=re.fullmatch(r'nook-([0-9]{8}T[0-9]{6}Z)-([0-9a-f]{32})\.dump\.age',r['backup_filename'])
    if not name: bad('backup_filename')
    taken=utc(name[1])
    if taken is None or utc(r['backup_timestamp_utc'])!=taken: bad('backup_timestamp_utc')
    if taken>now+datetime.timedelta(hours=1): bad('backup_timestamp_utc (in the future)')
    if r['backup_execution_id']!=name[2]: bad('backup_execution_id')
    if not re.fullmatch(r'[0-9a-fA-F]{64}',r['sha256']): bad('sha256')
    if not re.fullmatch(r'[1-9][0-9]{0,14}',r['size_bytes']): bad('size_bytes')
    if not r['recorded_by'].strip(): bad('recorded_by')
    recorded=utc(r['recorded_at_utc'])
    if recorded is None or recorded<taken-datetime.timedelta(hours=1) or recorded>now+datetime.timedelta(hours=1): bad('recorded_at_utc')
    facts=(r['sha256'].lower(),r['size_bytes'])
    if identity.setdefault(r['backup_filename'],facts)!=facts: bad('sha256 or size_bytes (differs from an earlier row)')
    status=r['verification_status']
    if status=='FAILED': failed.add(r['backup_filename'])
    elif status in ACCEPTED: good[r['backup_filename']]=taken
    else: bad('verification_status')
accepted=[t for n,t in good.items() if n not in failed]
if not accepted: unknown('no accepted backup in the record')
age=max((now-max(accepted)).total_seconds()/3600,0)
if age>limit:
    print(f'STALE: newest accepted backup is {age:.1f} hours old (limit {limit:g})');sys.exit(1)
print(f'OK: newest accepted backup is {age:.1f} hours old (limit {limit:g})')
PY
