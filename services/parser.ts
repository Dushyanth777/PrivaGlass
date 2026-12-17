import type { ChatMessage } from '../types';
import JSZip from 'jszip';
import { getAttachmentMimeType } from './attachments';

/** iOS bracketed and Android hyphen-separated export headers. */
const MESSAGE_REGEXP = /^\[?(\d{1,4}[\/.-]\d{1,4}[\/.-]\d{1,4},?\s\d{1,2}:\d{2}(?::\d{2})?\s?(?:AM|PM)?)\]?[\s-]*([^:]+):[ \t]?(.*)$/i;
const FORMAT_MARKS = /^[\u200e\u200f\ufeff]+/u;
const IOS_ATTACHMENT = /^[\u200e\u200f\ufeff \t]*<attached:\s*([^>\n]+)>[ \t]*(.*)$/iu;
const ANDROID_ATTACHMENT = /^[\u200e\u200f\ufeff \t]*(.+?)[ \t]+\((?:file attached|attached file)\)[\u200e\u200f \t]*$/iu;

const getAttachment = (text: string, assets: Map<string, string>) => {
  const ios = text.match(IOS_ATTACHMENT);
  const android = ios ? null : text.match(ANDROID_ATTACHMENT);
  const attachmentName = (ios?.[1] ?? android?.[1])?.trim();
  if (!attachmentName) return null;

  const mediaUrl = assets.get(attachmentName) ?? assets.get(attachmentName.toLowerCase());
  return mediaUrl ? { attachmentName, mediaUrl, caption: ios?.[2] ?? '' } : null;
};

/** Parse a bounded number of lines, sharing the last message across chunks. */
export const parseWhatsAppStringChunk = (
  content: string,
  offset: number,
  limit: number,
  assetMap: Map<string, string>,
  stateTracker: { current: ChatMessage | null }
): { nextCharIndex: number; messages: ChatMessage[] } => {
  const messages: ChatMessage[] = [];
  let linesProcessed = 0;
  let currentPointer = offset;
  while (currentPointer < content.length && linesProcessed < limit) {
    let nextLineBreak = content.indexOf('\n', currentPointer);
    if (nextLineBreak === -1) nextLineBreak = content.length;
    const line = content.substring(currentPointer, nextLineBreak).replace(/\r$/, '');
    currentPointer = Math.min(nextLineBreak + 1, content.length);
    linesProcessed++;

    const headMatch = line.replace(FORMAT_MARKS, '').match(MESSAGE_REGEXP);
    if (headMatch) {
      const [, timestamp, author, body] = headMatch;
      const attachment = getAttachment(body, assetMap);
      const message: ChatMessage = {
        timestamp: timestamp.trim(),
        sender: author.trim(),
        text: attachment?.caption ?? body,
        isViewOnce: body.toLowerCase().includes('view once'),
      };
      if (attachment) {
        message.attachmentName = attachment.attachmentName;
        message.mediaUrl = attachment.mediaUrl;
      }
      messages.push(message);
      stateTracker.current = message;
    } else if (stateTracker.current) {
      const message = stateTracker.current;
      const attachment = message.attachmentName ? null : getAttachment(line, assetMap);
      if (attachment) {
        message.attachmentName = attachment.attachmentName;
        message.mediaUrl = attachment.mediaUrl;
        if (attachment.caption) message.text += (message.text ? '\n' : '') + attachment.caption;
      } else {
        message.text += (message.attachmentName && !message.text ? '' : '\n') + line;
      }
    }
  }
  return { nextCharIndex: currentPointer, messages };
};

/** Extract the chat log and local object URLs for the archive's supported assets. */
export const extractChatAndMediaFromZip = async (
  zipFile: File
): Promise<{ text: string; mediaMap: Map<string, string> }> => {
  const zip = await new JSZip().loadAsync(await zipFile.arrayBuffer());
  const mediaMap = new Map<string, string>();
  const entries = Object.values(zip.files);
  const textEntries = entries.filter(f => /\.txt$/i.test(f.name) && !f.dir);
  const chatFile = zip.file('_chat.txt')
    ?? textEntries.find(f => f.name.toLowerCase().includes('chat'))
    ?? textEntries.sort((a, b) => b.name.length - a.name.length)[0];
  if (!chatFile) throw new Error('No chat logs found in archive.');
  const text = await chatFile.async('string');

  const mediaEntries = entries.filter(
    f => f !== chatFile && !f.dir && /\.(jpg|jpeg|png|webp|gif|heic|mp4|opus|m4a|wav|pdf|sticker|doc|docx|xls|xlsx|txt)$/i.test(f.name)
  );
  try {
    for (const entry of mediaEntries) {
      const baseName = entry.name.split(/[\\/]/).pop() || entry.name;
      const lookup = baseName.toLowerCase();
      if (mediaMap.has(lookup)) continue;
      try {
        const blob = await entry.async('blob');
        const typed = blob.slice(0, blob.size, getAttachmentMimeType(baseName));
        const url = URL.createObjectURL(typed);
        mediaMap.set(baseName, url);
        mediaMap.set(lookup, url);
      } catch (error) {
        console.error('Could not extract an attachment:', error);
      }
    }

    return { text, mediaMap };
  } catch (error) {
    for (const url of new Set(mediaMap.values())) URL.revokeObjectURL(url);
    throw error;
  }
};
