import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRoute, hrefs, sectionOf } from '../../lib/route.js';
import { nameMatches, normalizeName, openAgreement } from './agreementRules.js';

test('typed name matches ignoring case and spacing only', () => {
  assert.equal(nameMatches('  asha   PATIL ', 'Asha Patil'), true);
  assert.equal(nameMatches('Asha', 'Asha Patil'), false);
  assert.equal(nameMatches('Asha R Patil', 'Asha Patil'), false);
  assert.equal(nameMatches('', ''), false);
  assert.equal(normalizeName('A  b'), 'a b');
});

test('the open agreement is the one waiting for acceptance', () => {
  const base = { title: 't', issuedAt: '2026-12-01', acceptedAt: null, supersededAt: null };
  assert.equal(openAgreement([]), null);
  assert.equal(
    openAgreement([
      { ...base, id: 'a', agreementNo: 1, status: 'ACCEPTED', current: true },
      { ...base, id: 'b', agreementNo: 2, status: 'ISSUED', current: true },
    ])?.id,
    'b',
  );
});

test('agreement routes parse, reject malformed ids and sit under My Stay', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(parseRoute('#/agreement'), { name: 'agreement' });
  assert.deepEqual(parseRoute(`#/agreement/${id}`), { name: 'agreement-detail', id });
  assert.deepEqual(parseRoute('#/agreement/not-an-id'), { name: 'notFound' });
  assert.equal(hrefs.agreementDetail(id), `#/agreement/${id}`);
  assert.equal(sectionOf({ name: 'agreement' }), 'stay');
  assert.equal(sectionOf({ name: 'agreement-detail', id }), 'stay');
});
