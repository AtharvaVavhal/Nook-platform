#!/usr/bin/env node
// Read-only before/after check that a release changed no existing record.
//
//   DATABASE_URL=... node scripts/ops/data-fingerprint.mjs > before.json          (before the migration)
//   DATABASE_URL=... node scripts/ops/data-fingerprint.mjs --compare before.json   (after it; exit 1 if anything else changed)
//
// For every table it prints the row count and an MD5 of the rows, never the rows themselves. Needs only SELECT (the nook_backup
// role is enough). The two changes the Onboarding V2 migrations make by design are ignored: organizations.resident_photo_policy
// (a new defaulted column) and resident_onboardings.step (completed rows move from step 5 to 7, unfinished rows resume earlier).
// Reaching a production database needs the same authenticated-TLS path as the migration job; this script adds no connection logic.
import { readFileSync } from 'node:fs';
import pg from 'pg';

const IGNORED_COLUMNS = {
  organizations: ['resident_photo_policy'],
  resident_onboardings: ['step'],
};
const compareAt = process.argv.indexOf('--compare');
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(64);
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const tables = (
    await client.query(
      "select tablename from pg_tables where schemaname='public' and tablename <> '_prisma_migrations' order by 1",
    )
  ).rows.map((r) => r.tablename);
  const now = {};
  for (const t of tables) {
    const r = await client.query(
      `select count(*)::int n, md5(coalesce(string_agg(j, '|' order by j), '')) h
       from (select (to_jsonb(x) - $1::text[])::text j from "${t}" x) s`,
      [IGNORED_COLUMNS[t] ?? []],
    );
    now[t] = `${r.rows[0].n}:${r.rows[0].h}`;
  }
  if (compareAt < 0) {
    console.log(JSON.stringify(now, null, 1));
  } else {
    const before = JSON.parse(readFileSync(process.argv[compareAt + 1], 'utf8'));
    const changed = Object.keys(before).filter((t) => now[t] !== before[t]);
    const added = Object.keys(now).filter((t) => !(t in before));
    const missing = Object.keys(before).filter((t) => !(t in now));
    const residents = (before.residents ?? '').split(':')[0];
    console.log(
      JSON.stringify({
        tablesBefore: Object.keys(before).length,
        identical: Object.keys(before).length - changed.length - missing.length,
        changed,
        missing,
        newTables: added,
        residentsBefore: Number(residents),
        residentsAfter: Number((now.residents ?? '').split(':')[0]),
      }),
    );
    process.exitCode = changed.length || missing.length ? 1 : 0;
  }
} finally {
  await client.end();
}
