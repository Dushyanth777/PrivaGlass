import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archiveCacheKey, cacheableMessages, restoreAttachments } from '../services/cache';

test('same-named, same-size archives do not collide; the same bytes reuse cache', async () => {
  const a = new File(['archive a'], 'chat.txt');
  const b = new File(['archive b'], 'chat.txt');
  const copied = new File(['archive a'], 'copy.txt');
  assert.equal(a.size, b.size);
  const key = await archiveCacheKey(a);
  assert.match(key ?? '', /^wa-v4-[a-f0-9]{64}$/);
  assert.notEqual(key, await archiveCacheKey(b));
  assert.equal(key, await archiveCacheKey(copied));
});

test('cache reload uses attachment name, not message text or old Blob URLs', () => {
  const message = { timestamp: '06/15/24, 11:00', sender: 'Alex', text: 'Our trip',
    attachmentName: 'Trip.MP4', mediaUrl: 'blob:old' };
  const cached = cacheableMessages([message]);
  assert.equal(cached[0].mediaUrl, undefined);
  assert.equal(restoreAttachments(cached, new Map([['trip.mp4', 'blob:new']]))[0].mediaUrl, 'blob:new');
  assert.equal(restoreAttachments([message], new Map())[0].mediaUrl, undefined);
});
