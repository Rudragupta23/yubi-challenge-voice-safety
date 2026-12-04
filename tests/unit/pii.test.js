'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const pii = require('../../src/core/pii');

test('Luhn accepts valid and rejects invalid card numbers', () => {
  assert.equal(pii.luhnValid('4111111111111111'), true);
  assert.equal(pii.luhnValid('4111111111111112'), false);
});

test('Verhoeff check digit round-trips', () => {
  for (const base of ['23456789012', '98765432101', '50000000000']) {
    const full = base + pii.verhoeffCheckDigit(base);
    assert.equal(pii.verhoeffValid(full), true, full);
    const wrong = base + String((Number(full[11]) + 1) % 10);
    assert.equal(pii.verhoeffValid(wrong), false, wrong);
  }
});

test('findCards needs issuer prefix AND Luhn', () => {
  assert.deepEqual(pii.findCards('card 4111111111111111 ok'), ['4111111111111111']);
  assert.deepEqual(pii.findCards('ref 9111111111111119'), []); // bad prefix
  assert.deepEqual(pii.findCards('4111111111111112'), []); // bad checksum
});

test('findAadhaar needs first digit 2-9 and Verhoeff', () => {
  assert.deepEqual(pii.findAadhaar('id 234567890124'), ['234567890124']);
  assert.deepEqual(pii.findAadhaar('id 134567890124'), []);
});

test('findPan matches holder-type letter', () => {
  assert.deepEqual(pii.findPan('pan abcpe1234f'), ['abcpe1234f']);
  assert.deepEqual(pii.findPan('code abcze1234f'), []);
});

test('mask keeps last 4 of long numbers, leaves amounts, hides PAN', () => {
  assert.equal(pii.mask('card 4111 1111 1111 1111'), 'card XXXXXXXXXXXX1111');
  assert.equal(pii.mask('pay rs 45000 today'), 'pay rs 45000 today');
  assert.equal(pii.mask('pan ABCPE1234F'), 'pan [PAN]');
  assert.equal(pii.mask('phone 98968 00458'), 'phone XXXXXX0458');
});
