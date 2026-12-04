// Read-only: lists security deposits, across all hostels, whose stored totals differ from their history.
// It changes nothing and prints ids and amounts only (no resident data). Exit 0 = consistent, 1 = mismatches, 2 = error.
//
//   RECONCILE_DATABASE_URL=… node --import tsx scripts/ops/deposit-reconcile.ts
import { readFileSync } from 'node:fs';
import pg from 'pg';

const MISMATCH_SQL = readFileSync(new URL('./deposit-reconcile.sql', import.meta.url), 'utf8');

async function findMismatches(connectionString: string) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const checked = await client.query('SELECT count(*)::int AS n FROM resident_deposits');
    const rows = (await client.query(MISMATCH_SQL)).rows as Record<string, string>[];
    await client.query('ROLLBACK');
    return { checked: checked.rows[0].n as number, mismatches: rows };
  } finally {
    await client.end();
  }
}

const url = process.env.RECONCILE_DATABASE_URL;
if (!url) {
  console.error('Set RECONCILE_DATABASE_URL to a database connection with SELECT access.');
  process.exit(2);
}
findMismatches(url)
  .then(({ checked, mismatches }) => {
    for (const row of mismatches) console.log(JSON.stringify(row));
    console.log(`deposits checked: ${checked}; mismatches: ${mismatches.length}`);
    process.exitCode = mismatches.length ? 1 : 0;
  })
  .catch((error: unknown) => {
    console.error(`reconciliation failed: ${(error as { code?: string }).code ?? 'unknown error'}`);
    process.exitCode = 2;
  });
