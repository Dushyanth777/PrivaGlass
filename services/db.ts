
/**
 * @file db.ts
 * @description Persistent local storage management using IndexedDB for caching parsed messages.
 */

import type { ChatMessage } from '../types';
import { cacheableMessages } from './cache';

const DB_NAME = 'whatsapp_viewer_cache_v3';
const STORE_NAME = 'chat_logs';
const DB_VERSION = 1;

/**
 * Initializes or retrieves the IndexedDB instance.
 */
const getDBInstance = (): Promise<IDBDatabase> => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
};

/**
 * Caches a message array using a unique key.
 * Store attachment names but never persist session-scoped Blob URLs.
 */
export const saveChatToCache = async (cacheKey: string, messages: ChatMessage[]): Promise<void> => {
  try {
    const db = await getDBInstance();
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    store.put(cacheableMessages(messages), cacheKey);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    }).finally(() => db.close());
  } catch (err) {
    console.error('Storage failed:', err);
  }
};

/**
 * Retrieves cached messages from storage.
 */
export const getChatFromCache = async (cacheKey: string): Promise<ChatMessage[] | null> => {
  try {
    const db = await getDBInstance();
    return await new Promise<ChatMessage[] | null>((resolve) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).get(cacheKey);
      request.onsuccess = () => {
        const result = request.result as ChatMessage[] | undefined;
        resolve(result || null);
      };
      request.onerror = () => resolve(null);
      transaction.onabort = () => resolve(null);
    }).finally(() => db.close());
  } catch (err) {
    return null;
  }
};
