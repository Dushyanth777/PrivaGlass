import assert from 'node:assert/strict';
import test from 'node:test';
import { cacheableMessages, restoreAttachments } from '../services/cache';
import { parseWhatsAppStringChunk } from '../services/parser';
import { createSearch } from '../services/search';

const timestamp = '20/12/24, 15:02';

test('message search excludes hidden sender matches and sender search accepts displayed numbers', () => {
  const messages = [
    { timestamp, sender: 'Shiv', text: 'See you' },
    { timestamp, sender: '+91 98765-43210', text: 'Hi!' },
  ];
  const text = createSearch(messages, 'messages');
  const sender = createSearch(messages, 'senders');
  assert.deepEqual(text(' hi '), [messages[1]]);
  assert.deepEqual(sender('HI'), [messages[0]]);
  assert.deepEqual(sender('+919876543210'), [messages[1]]);
  assert.deepEqual(sender('unknown'), []);
  assert.equal(text('  '), messages);
});

test('matches captions and iOS and Android filenames before and after cache restore', () => {
  const assets = new Map([['annual budget.pdf', 'blob:a'], ['notes.docx', 'blob:b']]);
  const input = '[20/12/24, 15:02] Rae: <attached: Annual Budget.pdf> Accounts\n' +
    '20/12/24, 15:03 - Rae: Notes.docx (file attached)';
  const { messages } = parseWhatsAppStringChunk(input, 0, 10, assets, { current: null });
  for (const chat of [messages, restoreAttachments(cacheableMessages(messages), assets)]) {
    const search = createSearch(chat, 'messages');
    assert.deepEqual(search('budget.PDF'), [chat[0]]);
    assert.deepEqual(search('accounts'), [chat[0]]);
    assert.deepEqual(search('NOTES.docx'), [chat[1]]);
    assert.deepEqual(search('accounts annual'), []);
    assert.deepEqual(search('blob:'), []);
  }
});

test('matches across line breaks, export marks and Unicode variants without rewriting text', () => {
  const text = 'Cafe\u0301\u200e\n   delivery\u00a0tomorrow 👩‍💻 [a.b]';
  const chat = [{ timestamp, sender: 'Rae', text }];
  const search = createSearch(chat, 'messages');
  assert.deepEqual(search(' CAFÉ delivery  tomorrow '), chat);
  assert.deepEqual(search('👩‍💻 [a.b]'), chat);
  assert.deepEqual(search('a.b'), chat);
  assert.deepEqual(search('a.*b'), []);
  assert.equal(chat[0].text, text);
});

test('matches beyond the first display batch and respects the supplied date subset', () => {
  const chat = Array.from({ length: 2500 }, (_, i) => ({
    timestamp: i < 1100 ? timestamp : '21/12/24, 15:02',
    sender: 'Rae',
    text: i === 2367 ? 'late-needle' : 'other',
  }));
  const search = createSearch(chat, 'messages');
  assert.deepEqual(search('late-needle'), [chat[2367]]);
  assert.equal(search('other').length, 2499);
  assert.deepEqual(createSearch(chat.slice(0, 1100), 'messages')('late-needle'), []);
});
