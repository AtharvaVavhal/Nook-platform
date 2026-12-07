/**
 * Preflight for the Cloudflare R2 TEST bucket. Run it before the real-storage integration suite.
 *
 *   set -a; . ~/.config/nook/r2-test.env; set +a
 *   node --import tsx scripts/qa/r2-smoke.ts
 *
 * Checks the bucket name and endpoint shape, a put/get/list/delete round trip with a synthetic object, that the bucket is
 * not publicly readable, and that this credential cannot reach the production bucket (separate, bucket-scoped
 * credentials). Prints only pass/fail lines. It never prints the key, the secret, the endpoint or an object URL.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const TEST_BUCKET = 'nook-photos-test';
const PRODUCTION_BUCKET = 'nook-photos-production';
let failures = 0;
const report = (ok: boolean, message: string) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${message}`);
};
const status = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;

const bucket = process.env.PHOTO_STORAGE_BUCKET?.trim() ?? '';
const accessKeyId = process.env.PHOTO_STORAGE_ACCESS_KEY_ID?.trim() ?? '';
const secretAccessKey = process.env.PHOTO_STORAGE_SECRET_ACCESS_KEY?.trim() ?? '';
const endpoint = process.env.PHOTO_STORAGE_ENDPOINT?.trim() ?? '';

for (const [name, value] of [
  ['PHOTO_STORAGE_BUCKET', bucket],
  ['PHOTO_STORAGE_ACCESS_KEY_ID', accessKeyId],
  ['PHOTO_STORAGE_SECRET_ACCESS_KEY', secretAccessKey],
  ['PHOTO_STORAGE_ENDPOINT', endpoint],
] as const)
  report(value.length > 0, `${name} is set`);
if (failures) {
  console.log(
    'Fill in ~/.config/nook/r2-test.env first (see docs/resident-portal/ONBOARDING_V2.md, "R2 test setup").',
  );
  process.exit(1);
}

report(
  bucket === TEST_BUCKET,
  `bucket is exactly "${TEST_BUCKET}" (the test bucket, never production)`,
);
report(
  /^https:\/\/[0-9a-f]{32}(\.eu|\.fedramp)?\.r2\.cloudflarestorage\.com$/.test(endpoint),
  'endpoint has the R2 account form https://<account-id>.r2.cloudflarestorage.com',
);
if (failures) process.exit(1);

const client = new S3Client({
  region: 'auto',
  endpoint,
  forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
  maxAttempts: 2,
});
const key = `smoke/${Date.now()}-${Math.random().toString(16).slice(2)}.txt`;
const body = Buffer.from('synthetic nook storage smoke test');

try {
  await client.send(
    new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'text/plain' }),
  );
  report(true, 'put');
  const got = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  report(
    Buffer.from(await got.Body!.transformToByteArray()).equals(body),
    'get returns the same bytes',
  );
  const listed = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'smoke/' }));
  report(
    (listed.Contents ?? []).some((o) => o.Key === key),
    'list sees the object',
  );

  // The bucket must not be readable without credentials (no r2.dev public URL, no custom domain, no public ACL).
  const anonymous = await fetch(`${endpoint}/${bucket}/${key}`);
  report(
    anonymous.status >= 400 && anonymous.status < 500, // R2 answers an unsigned request with 400; anything but a 2xx is a refusal
    `unauthenticated read is refused (status ${anonymous.status})`,
  );
} catch (error) {
  report(
    false,
    `storage round trip failed (${(error as { name?: string }).name ?? 'error'}, status ${status(error) ?? 'n/a'})`,
  );
} finally {
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(() => undefined);
}
try {
  const after = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key }));
  report((after.Contents ?? []).length === 0, 'delete removed the object');
} catch {
  report(false, 'delete could not be confirmed');
}

// Separate credentials per bucket: this one must NOT be able to reach the production bucket. HeadBucket never writes.
try {
  await client.send(new HeadBucketCommand({ Bucket: PRODUCTION_BUCKET }));
  report(
    false,
    `this credential can reach "${PRODUCTION_BUCKET}": it is not scoped to the test bucket only`,
  );
} catch (error) {
  const code = status(error);
  report(
    code === 403 || code === 404,
    code === 404
      ? `"${PRODUCTION_BUCKET}" does not exist yet (nothing to reach)`
      : `this credential is refused on "${PRODUCTION_BUCKET}" (bucket-scoped)`,
  );
}

console.log(
  failures
    ? `\n${failures} check(s) failed.`
    : '\nR2 test bucket is ready for the integration suite.',
);
process.exit(failures ? 1 : 0);
