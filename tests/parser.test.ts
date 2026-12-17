import assert from 'node:assert/strict';
import test from 'node:test';
import { parseWhatsAppStringChunk } from '../services/parser';
import type { ChatMessage } from '../types';

const assets = new Map([
  ['family photo.jpg', 'blob:photo'],
  ['clip.mp4', 'blob:clip'],
  ['notes.pdf', 'blob:notes'],
]);

const parse = (input: string) =>
  parseWhatsAppStringChunk(input, 0, 100, assets, {current: null}).messages;

test('ordinary text retains filenames, indentation, and whitespace', () => {
  const [message] = parse('25/12/24, 10:03 - Alex:   Please read notes.pdf  \r\n\r\n  and reply. ');
  assert.equal(message.text, '  Please read notes.pdf  \n\n  and reply. ');
  assert.equal(message.mediaUrl, undefined);
  assert.equal(message.attachmentName, undefined);
});

test('iOS and Android markers preserve attachment names separately', () => {
  const [ios, android] = parse(
    '\u200e[25/12/24, 10:03:54] Alex: <attached: FAMILY PHOTO.JPG> Christmas\n' +
    '25/12/24, 10:05 - Alex: clip.mp4 (file attached)'
  );
  assert.equal(ios.text, 'Christmas');
  assert.equal(ios.attachmentName, 'FAMILY PHOTO.JPG');
  assert.equal(ios.mediaUrl, 'blob:photo');
  assert.equal(android.text, '');
  assert.equal(android.attachmentName, 'clip.mp4');
  assert.equal(android.mediaUrl, 'blob:clip');
});

test('unresolved markers retain their original text', () => {
  const [message] = parse('25/12/24, 10:03 - Alex: missing.jpg (file attached)');
  assert.equal(message.text, 'missing.jpg (file attached)');
  assert.equal(message.mediaUrl, undefined);
});

test('multiline text and a resolved marker continue across chunk boundaries', () => {
  const content = '25/12/24, 10:03 - Alex: See video\nclip.mp4 (file attached)\nat the end';
  const tracker: {current: ChatMessage | null} = {current: null};
  const first = parseWhatsAppStringChunk(content, 0, 1, assets, tracker);
  const rest = parseWhatsAppStringChunk(content, first.nextCharIndex, 2, assets, tracker);
  assert.equal(rest.nextCharIndex, content.length);
  assert.deepEqual(rest.messages, []);
  assert.equal(first.messages[0].text, 'See video\nat the end');
  assert.equal(first.messages[0].attachmentName, 'clip.mp4');
});

test('a real synthetic ZIP resolves an attachment and keeps the chat log out of the asset map', async () => {
  const { default: JSZip } = await import('jszip');
  const { extractChatAndMediaFromZip } = await import('../services/parser');
  const zip = new JSZip();
  zip.file('_chat.txt', '[06/15/24, 11:00] Alex: <attached: Clip.mp4>');
  zip.file('media/Clip.mp4', new Uint8Array([0, 1, 2]));
  const bytes = await zip.generateAsync({ type: 'arraybuffer' });
  const result = await extractChatAndMediaFromZip(new File([bytes], 'chat.zip'));
  try {
    assert.ok(result.text.includes('Clip.mp4'));
    assert.equal(result.mediaMap.has('_chat.txt'), false);
    const url = result.mediaMap.get('clip.mp4');
    assert.ok(url);
    const blob = await (await fetch(url)).blob();
    assert.equal(blob.type, 'video/mp4');
  } finally {
    for (const url of new Set(result.mediaMap.values())) URL.revokeObjectURL(url);
  }
});
