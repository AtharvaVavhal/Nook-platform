import assert from 'node:assert/strict';
import test from 'node:test';
import { hostelIdFromSearch } from './hostelLink.js';

test('a QR link names a hostel only with a well-formed public id', () => {
  assert.equal(hostelIdFromSearch('?hostel=0123456789ab'), '0123456789ab');
  assert.equal(hostelIdFromSearch('?utm=x&hostel=0123456789ab'), '0123456789ab');
  for (const bad of [
    '',
    '?hostel=',
    '?hostel=ABCDEF012345',
    '?hostel=0123456789abc',
    '?hostel=../me',
    '?x=1',
  ])
    assert.equal(hostelIdFromSearch(bad), null, bad);
});
