import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientAddress } from '../src/auth/client-address.js';

test('IPv4 addresses are counted exactly as before', () => {
  for (const ip of ['203.0.113.7', '10.0.0.1', '255.255.255.255'])
    assert.equal(clientAddress(ip), ip);
});

test('an IPv4-mapped address is the same client as its IPv4 form', () => {
  assert.equal(clientAddress('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(clientAddress('::FFFF:cb00:7107'), '203.0.113.7');
  assert.equal(clientAddress('0:0:0:0:0:ffff:203.0.113.7'), '203.0.113.7');
});

test('every address in one IPv6 /64 shares a key, however it is written', () => {
  const key = clientAddress('2001:db8:12:34::1');
  assert.equal(key, '2001:db8:12:34::/64');
  for (const ip of [
    '2001:0DB8:0012:0034:ffff:ffff:ffff:ffff',
    '2001:db8:12:34:a1b2:c3d4:e5f6:7',
    '2001:db8:12:34::203.0.113.7',
    '2001:db8:12:34::1%en0',
  ])
    assert.equal(clientAddress(ip), key, ip);
});

test('different /64 networks stay separate', () => {
  assert.notEqual(clientAddress('2001:db8:12:34::1'), clientAddress('2001:db8:12:35::1'));
  assert.equal(clientAddress('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(clientAddress('::1'), '0:0:0:0::/64');
});

test('a missing or unrecognised value is not turned into a network', () => {
  assert.equal(clientAddress(undefined), 'unknown');
  assert.equal(clientAddress(''), 'unknown');
  assert.equal(clientAddress('not-an-address'), 'not-an-address');
});
