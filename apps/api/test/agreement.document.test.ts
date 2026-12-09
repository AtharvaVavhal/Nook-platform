import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { renderAgreementPdf } from '../src/agreement/agreement.pdf.js';
import { agreementKey, sha256Hex, type AgreementTerms } from '../src/agreement/agreement.rules.js';
import {
  agreementsAreClean,
  compareAgreements,
  compareSnapshot,
  createSnapshot,
  packSnapshot,
  unpackSnapshot,
} from '../src/resident-self/photo.backup.js';
import { MemoryPhotoStorage, contentTypeForKey } from '../src/resident-self/photo.storage.js';
import { PHOTO_PREFIX, findOrphans } from '../src/resident-self/photo.sweep.js';

const terms: AgreementTerms = {
  hostelName: 'Nalanda Girls PG',
  residentName: 'Asha Patil',
  propertyName: 'Nalanda Girls PG',
  roomLabel: '204',
  bedLabel: 'B2',
  startDate: '2026-12-01',
  endDate: null,
  monthlyRent: '8500.00',
  rentFromMonth: '2026-12',
  upcomingRent: [{ effectiveMonth: '2027-03', amount: '9000.00' }],
  securityDeposit: '17000.00',
  noticePeriodDays: 30,
};
const base = {
  title: 'Hostel stay agreement',
  clauses: ['You must be 18 or older.', 'Tell the hostel in advance before you leave.'],
  terms,
  agreementNo: 1,
  templateVersion: 2,
  issuedAt: new Date('2026-12-09T05:00:00Z'),
};
/** Page content is deflated; standard-font text inside it is written as hex strings. */
function pageText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  let out = '';
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      out += inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
    } catch {
      // not a deflated stream
    }
  }
  return out;
}
const has = (pdf: Buffer, text: string) =>
  pageText(pdf).includes(Buffer.from(text, 'latin1').toString('hex').toUpperCase());

test('the PDF is a real document that carries the filled-in details and the clauses', async () => {
  const pdf = await renderAgreementPdf(base);
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  const loaded = await PDFDocument.load(pdf);
  assert.equal(loaded.getPageCount(), 1);
  assert.equal(loaded.getTitle(), 'Hostel stay agreement');
  for (const text of [
    'Asha Patil',
    'Rs. 8,500.00',
    'Rs. 17,000.00',
    'Rs. 9,000.00 from March 2027',
    '30 days',
    'You must be 18 or older.',
  ])
    assert.equal(has(pdf, text), true, `PDF should contain "${text}"`);
  assert.equal(has(pdf, 'Aadhaar'), true);
});

test('the same input gives the same bytes, so the recorded fingerprint is meaningful', async () => {
  const a = await renderAgreementPdf(base);
  const b = await renderAgreementPdf({ ...base, clauses: [...base.clauses] });
  assert.equal(sha256Hex(a), sha256Hex(b));
  assert.notEqual(sha256Hex(a), sha256Hex(await renderAgreementPdf({ ...base, agreementNo: 2 })));
});

test('long wording flows onto more pages and a very long word cannot run off the page', async () => {
  const clauses = Array.from({ length: 40 }, (_, i) =>
    `${i + 1}. ${'Residents must follow the hostel rules. '.repeat(30)}`.trim().slice(0, 1500),
  );
  const pdf = await renderAgreementPdf({ ...base, clauses: [...clauses, `x${'W'.repeat(400)}`] });
  const loaded = await PDFDocument.load(pdf);
  assert.ok(loaded.getPageCount() > 3);
  assert.equal(has(pdf, `Page ${loaded.getPageCount()} of ${loaded.getPageCount()}`), true);
});

test('documents are stored as application/pdf and photographs keep their JPEG type', async () => {
  const storage = new MemoryPhotoStorage();
  const key = agreementKey(
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
  );
  await storage.put(key, Buffer.from('%PDF-x'), 'application/pdf');
  await storage.put('residents/o/r/p.jpg', Buffer.from('jpg'));
  assert.equal(storage.types.get(key), 'application/pdf');
  assert.equal(storage.types.get('residents/o/r/p.jpg'), 'image/jpeg');
  assert.equal(contentTypeForKey(key), 'application/pdf');
  assert.equal(contentTypeForKey('residents/o/r/p.jpg'), 'image/jpeg');
});

test('photograph cleanup can never see or delete an agreement document', async () => {
  const storage = new MemoryPhotoStorage();
  const doc = agreementKey('o', 'a');
  await storage.put(doc, Buffer.from('%PDF'), 'application/pdf');
  await storage.put('residents/o/r/orphan.jpg', Buffer.from('jpg'));
  const later = new Date(Date.now() + 86_400_000 * 30);
  const orphans = await findOrphans(storage, new Set(), later);
  assert.deepEqual(orphans, ['residents/o/r/orphan.jpg']);
  assert.equal(PHOTO_PREFIX, 'residents/');
  assert.equal(doc.startsWith(PHOTO_PREFIX), false);
});

test('backups include agreement documents and recovery verifies every recorded hash', async () => {
  const source = new MemoryPhotoStorage();
  const destination = new MemoryPhotoStorage();
  const pdf = await renderAgreementPdf(base);
  const old = await renderAgreementPdf({ ...base, agreementNo: 0 + 3 });
  const key1 = agreementKey('o', 'a1');
  const key2 = agreementKey('o', 'a2');
  await source.put(key1, pdf, 'application/pdf');
  await source.put(key2, old, 'application/pdf');
  await source.put('residents/o/r/p.jpg', Buffer.from('jpg'));
  const encrypt = async (b: Buffer) => Buffer.from(b).reverse();
  const result = await createSnapshot(
    source,
    destination,
    encrypt,
    new Date('2026-12-09T00:00:00Z'),
  );
  assert.equal(result.objects, 3);
  const sealed = (await destination.get(result.snapshotKey))!;
  const entries = unpackSnapshot(Buffer.from(sealed).reverse());
  const rows = [
    { document_key: key1, document_sha256: sha256Hex(pdf) },
    { document_key: key2, document_sha256: sha256Hex(old) },
  ];
  const clean = compareAgreements(entries, rows);
  assert.deepEqual(clean, { matching: 2, missing: [], mismatched: [] });
  assert.equal(agreementsAreClean(clean), true);
  // A superseded agreement is still recorded, so its document must still be there.
  assert.equal(
    agreementsAreClean(
      compareAgreements(
        entries.filter((e) => e.key !== key2),
        rows,
      ),
    ),
    false,
  );
  const damaged = entries.map((e) =>
    e.key === key1 ? { ...e, bytes: Buffer.concat([e.bytes, Buffer.from('x')]) } : e,
  );
  assert.deepEqual(compareAgreements(damaged, rows).mismatched, [key1]);
  // Agreement documents are not "leftover photographs".
  const photo = compareSnapshot(entries, []);
  assert.deepEqual(photo.unreferenced, ['residents/o/r/p.jpg']);
});

test('a snapshot round-trips agreement bytes exactly', async () => {
  const pdf = await renderAgreementPdf(base);
  const packed = packSnapshot([{ key: agreementKey('o', 'a'), bytes: pdf }]);
  assert.equal(sha256Hex(unpackSnapshot(packed)[0]!.bytes), sha256Hex(pdf));
});
