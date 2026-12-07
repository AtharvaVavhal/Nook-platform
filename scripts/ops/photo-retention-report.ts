/**
 * Lists resident photographs that are past the hostel's retention period (default 30 days after checkout), for staff to remove.
 *
 *   DATABASE_URL=... node --import tsx scripts/ops/photo-retention-report.ts [--days N]
 *
 * Read-only: it changes nothing and needs only SELECT. Removal is done by staff with "Remove photograph" on the resident's
 * profile in the owner portal, which deletes the stored image and is recorded in the audit trail. Prints opaque ids and dates
 * only (no names or phone numbers).
 */
import pg from 'pg';
import { RETENTION_DAYS, RETENTION_DUE_SQL } from '../../apps/api/src/resident-self/photo.sweep.ts';

const at = process.argv.indexOf('--days');
const days = at >= 0 ? Number(process.argv[at + 1]) : RETENTION_DAYS;
if (!Number.isInteger(days) || days < 0) throw new Error('--days must be a whole number');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const due = (await client.query(RETENTION_DUE_SQL, [days])).rows as {
    organization_id: string;
    resident_id: string;
    last_check_out: Date;
  }[];
  console.log(JSON.stringify({ retentionDays: days, due: due.length }));
  for (const row of due)
    console.log(
      `${row.last_check_out.toISOString().slice(0, 10)}  #residents/${row.resident_id}/profile  (organization ${row.organization_id})`,
    );
} finally {
  await client.end();
}
