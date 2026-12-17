import type { ChatMessage } from '../types';

export async function archiveCacheKey(file: Blob): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return `wa-v4-${hex}`;
  } catch {
    // The viewer still works where Web Crypto is not available.
    return null;
  }
}

export function cacheableMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.map(({ mediaUrl: _sessionUrl, ...message }) => message);
}

export function restoreAttachments(messages: readonly ChatMessage[], assets: ReadonlyMap<string, string>): ChatMessage[] {
  return cacheableMessages(messages).map(message => {
    const name = message.attachmentName;
    if (!name) return message;
    const mediaUrl = assets.get(name) ?? assets.get(name.toLowerCase());
    return mediaUrl ? { ...message, mediaUrl } : message;
  });
}
