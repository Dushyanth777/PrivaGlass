import type { ChatMessage } from '../types';

export type SearchScope = 'messages' | 'senders';

// Compare the text as it reads without changing the exported message or filename.
function normalize(text: string): string {
  return text.normalize('NFC').toLowerCase()
    .replace(/[\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim();
}

function senderKey(name: string): string {
  const value = normalize(name);
  // MessageBubble displays phone numbers without separators.
  return /^[+\d() -]+$/.test(value) && /\d/.test(value) ? value.replace(/\D/g, '') : value;
}

/** Prepare one searchable string per message, once per archive, date range and scope. */
export function createSearch(messages: ChatMessage[], scope: SearchScope) {
  const keys = messages.map(message => {
    if (scope === 'senders') return senderKey(message.sender);
    const text = normalize(message.text);
    // Normalized queries cannot span this boundary between caption and filename.
    return message.attachmentName ? text + '\n' + normalize(message.attachmentName) : text;
  });

  return (query: string) => {
    const key = scope === 'senders' ? senderKey(query) : normalize(query);
    return key ? messages.filter((_, i) => keys[i].includes(key)) : messages;
  };
}
