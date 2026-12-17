import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferDateOrder, parseChatTimestamp } from '../services/dates';

const messages = (...timestamps: string[]) => timestamps.map(timestamp => ({ timestamp }));

test('one unambiguous US record determines the date order of the archive', () => {
  const archive = messages('06/05/24, 10:15', '06/15/24, 11:00');
  assert.equal(inferDateOrder(archive), 'MDY');
  assert.deepEqual(parseChatTimestamp(archive[0].timestamp, 'MDY'), {
    key: '2024-06-05', label: '5 June 2024', time: '10:15',
  });
});

test('detect day-first and ISO formats and allow explicit override', () => {
  assert.equal(inferDateOrder(messages('15/06/24 11:00')), 'DMY');
  assert.equal(inferDateOrder(messages('2024-06-05 10:15')), 'YMD');
  assert.equal(inferDateOrder(messages('06/05/24')), null);
  assert.equal(parseChatTimestamp('06/05/24', 'DMY')?.key, '2024-05-06');
  assert.equal(parseChatTimestamp('2024-06-05 10:15', 'YMD')?.key, '2024-06-05');
});

test('normalize iOS marks, validate leap dates and retain a time without a comma', () => {
  assert.equal(parseChatTimestamp('[\u200e15/06/24,\u202f11:00 AM]', 'DMY')?.key, '2024-06-15');
  assert.equal(parseChatTimestamp('31/02/24', 'DMY'), null);
  assert.equal(parseChatTimestamp('29/02/1900', 'DMY'), null);
  assert.equal(parseChatTimestamp('29/02/2024 06:15', 'DMY')?.time, '06:15');
});
