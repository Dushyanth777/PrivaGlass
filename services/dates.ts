export type DateOrder = 'DMY' | 'MDY' | 'YMD';
export type ParsedChatTimestamp = { key: string; label: string; time: string };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const TIMESTAMP = /^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})(?:\s*,?\s+(.*))?$/;

function splitTimestamp(value: string) {
  const clean = value.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().replace(/^\[|\]$/g, '');
  const match = clean.match(TIMESTAMP);
  return match ? { first: match[1], second: match[2], third: match[3], time: (match[4] || '').trim() } : null;
}

type TimestampParts = NonNullable<ReturnType<typeof splitTimestamp>>;

function calendarParts(values: TimestampParts, order: DateOrder) {
  const { first, second, third } = values;
  const yearText = order === 'YMD' ? first : third;
  const monthText = order === 'MDY' ? first : second;
  const dayText = order === 'DMY' ? first : order === 'MDY' ? second : third;
  if ((yearText.length !== 2 && yearText.length !== 4) || monthText.length > 2 || dayText.length > 2) return null;
  const year = Number(yearText) + (yearText.length === 2 ? 2000 : 0);
  const month = Number(monthText);
  const day = Number(dayText);
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  const februaryDays = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  if (day > [31, februaryDays, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]) return null;
  return { year, month, day };
}

export function inferDateOrder(messages: readonly { timestamp: string }[]): DateOrder | null {
  const counts: Record<DateOrder, number> = { DMY: 0, MDY: 0, YMD: 0 };
  for (const { timestamp } of messages) {
    const parts = splitTimestamp(timestamp);
    if (!parts) continue;
    if (parts.first.length === 4) {
      if (calendarParts(parts, 'YMD')) counts.YMD++;
      continue;
    }
    const dmy = calendarParts(parts, 'DMY');
    const mdy = calendarParts(parts, 'MDY');
    if (dmy && !mdy) counts.DMY++;
    if (mdy && !dmy) counts.MDY++;
  }
  const ranked: DateOrder[] = ['DMY', 'MDY', 'YMD'];
  ranked.sort((a, b) => counts[b] - counts[a]);
  return counts[ranked[0]] > counts[ranked[1]] ? ranked[0] : null;
}

export function parseChatTimestamp(timestamp: string, order: DateOrder): ParsedChatTimestamp | null {
  const raw = splitTimestamp(timestamp);
  if (!raw) return null;
  const date = calendarParts(raw, order);
  if (!date) return null;
  const { year, month, day } = date;
  const key = [String(year).padStart(4, '0'), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
  return { key, label: day + ' ' + MONTHS[month - 1] + ' ' + year, time: raw.time };
}

export function inDateRange(timestamp: string, order: DateOrder, range: { from: string; to: string }) {
  if (!range.from && !range.to) return true;
  const key = parseChatTimestamp(timestamp, order)?.key;
  return !!key && (!range.from || key >= range.from) && (!range.to || key <= range.to);
}
