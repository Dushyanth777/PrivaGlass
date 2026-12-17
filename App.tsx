
import React, { useState, useRef, useMemo, useEffect } from 'react';
import { ChatState, ChatMessage, LocalStats } from './types';
import { parseWhatsAppStringChunk, extractChatAndMediaFromZip } from './services/parser';
import { getChatFromCache, saveChatToCache } from './services/db';
import MessageBubble from './components/MessageBubble';
import Attachment from './components/Attachment';
import { archiveCacheKey, restoreAttachments } from './services/cache';
import { inDateRange, inferDateOrder, parseChatTimestamp } from './services/dates';
import type { DateOrder } from './services/dates';
import { createSearch, type SearchScope } from './services/search';

const BATCH_SIZE = 500;
const releaseMedia = (assets: ReadonlyMap<string, string>) => {
  for (const url of new Set(assets.values())) URL.revokeObjectURL(url);
};
const localInitials = (title: string) => title.trim().split(/\s+/).slice(0, 2)
  .map(word => Array.from(word)[0] ?? '').join('').toUpperCase() || '?';

const App: React.FC = () => {
  const [state, setState] = useState<ChatState>({
    rawText: '',
    messages: [],
    loading: false,
    error: null,
    stats: null,
  });

  const [displayLimit, setDisplayLimit] = useState(BATCH_SIZE);
  const [isBackgroundLoading, setIsBackgroundLoading] = useState(false);
  const [meSender, setMeSender] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<SearchScope>('messages');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [showMediaGallery, setShowMediaGallery] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  
  const [dateRange, setDateRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [isDateFilterOpen, setIsDateFilterOpen] = useState(false);
  
  const [dateOrderOverride, setDateOrderOverride] = useState<DateOrder | ''>('');
  const mediaRef = useRef<ReadonlyMap<string, string>>(new Map());
  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  const chatTitle = useMemo(() => {
    if (!state.stats) return "PrivaGlass";
    const names = Object.keys(state.stats.participants).filter(n => n !== meSender);
    if (names.length === 0) return "My Private Chat";
    if (names.length === 1) return names[0];
    return names[0];
  }, [state.stats, meSender]);

  const galleryMedia = useMemo(() => {
    return state.messages.filter(m => m.mediaUrl && m.attachmentName && !m.isViewOnce);
  }, [state.messages]);

  useEffect(() => () => {
    abortControllerRef.current?.abort();
    releaseMedia(mediaRef.current);
  }, []);

  const [draft, setDraft] = useState(dateRange);
  const [format, setFormat] = useState(dateOrderOverride);
  const [singleDay, setSingleDay] = useState(true);
  const invalid = !singleDay && Boolean(draft.from && draft.to && draft.from > draft.to);
  const [offset, setOffset] = useState(0);
  const [jump, setJump] = useState<{
    index: number; query: string; scope: SearchScope; range: typeof dateRange;
    top: number; limit: number;
  } | null>(null);
  const restoreTop = useRef<number | null>(null);
  const target = useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    if (jump) target.current?.scrollIntoView({ block: 'center' });
    else if (restoreTop.current !== null) {
      scrollContainerRef.current?.scrollTo(0, restoreTop.current);
      restoreTop.current = null;
    }
  }, [jump]);

  const resetResults = () => {
    setJump(null);
    setOffset(0);
    setDisplayLimit(BATCH_SIZE);
    scrollContainerRef.current?.scrollTo(0, 0);
  };

  const closeSearch = () => {
    setIsSearchOpen(false);
    setSearchQuery('');
    setSearchScope('messages');
    resetResults();
  };

  const openResult = (index: number) => {
    const start = Math.max(0, index - 50);
    const top = scrollContainerRef.current?.scrollTop ?? 0;
    setIsSearchOpen(false);
    setSearchQuery('');
    setDateRange({ from: '', to: '' });
    setOffset(start);
    setDisplayLimit(start + BATCH_SIZE);
    setJump({ index, query: searchQuery, scope: searchScope, range: dateRange, top, limit: displayLimit });
  };

  const returnToResults = () => {
    if (!jump) return;
    restoreTop.current = jump.top;
    setSearchQuery(jump.query);
    setSearchScope(jump.scope);
    setIsSearchOpen(true);
    setDateRange(jump.range);
    setDisplayLimit(jump.limit);
    setOffset(0);
    setJump(null);
  };

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop;
    if (top > 10 && !scrolled) setScrolled(true);
    else if (top <= 10 && scrolled) setScrolled(false);
  };

  const computeStats = (messages: ChatMessage[]): LocalStats => {
    const participants: Record<string, number> = Object.create(null);
    let mediaCount = 0;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      participants[m.sender] = (participants[m.sender] || 0) + 1;
      if (m.mediaUrl) mediaCount++;
    }
    return { totalMessages: messages.length, participants, mediaCount, wordCount: 0, topWords: [] };
  };

  const detectMeSender = (messages: ChatMessage[]) => {
    if (messages.length === 0) return;
    const counts: Record<string, number> = Object.create(null);
    messages.slice(0, 300).forEach(m => {
      counts[m.sender] = (counts[m.sender] || 0) + 1;
    });
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (sorted.length > 0) setMeSender(sorted[0][0]);
  };

  const inferredDateOrder = useMemo(() => inferDateOrder(state.messages), [state.messages]);
  const dateOrder = dateOrderOverride || inferredDateOrder || 'DMY';

  const dateFiltered = useMemo(() => {
    if (!dateRange.from && !dateRange.to) return state.messages;
    return state.messages.filter(m => inDateRange(m.timestamp, dateOrder, dateRange));
  }, [state.messages, dateRange, dateOrder]);

  const searching = isSearchOpen && !!searchQuery.trim();
  const search = useMemo(() => searching ? createSearch(dateFiltered, searchScope) : null,
    [dateFiltered, searchScope, searching]);
  const filteredMessages = useMemo(() => search ? search(searchQuery) : dateFiltered,
    [search, searchQuery, dateFiltered]);

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || displayLimit >= filteredMessages.length) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setDisplayLimit(limit => limit + BATCH_SIZE);
      },
      { root: scrollContainerRef.current, threshold: 0.1 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [filteredMessages, displayLimit]);

  const visibleMessages = useMemo(() => {
    return filteredMessages.slice(offset, displayLimit).map((msg, i) => ({
      position: offset + i,
      ...msg,
      isMe: meSender ? msg.sender === meSender : false
    }));
  }, [filteredMessages, displayLimit, meSender, offset]);

  const groupedMessages = useMemo(() => {
    const groups: { key: string; label: string; messages: { msg: ChatMessage & { position: number }; date: ReturnType<typeof parseChatTimestamp> }[] }[] = [];
    visibleMessages.forEach(msg => {
      const date = parseChatTimestamp(msg.timestamp, dateOrder);
      const key = date?.key ?? msg.timestamp.split(',')[0].trim();
      let group = groups[groups.length - 1];
      if (group?.key !== key) {
        group = { key, label: date?.label ?? key, messages: [] };
        groups.push(group);
      }
      group.messages.push({ msg, date });
    });
    return groups;
  }, [visibleMessages, dateOrder]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const { signal } = controller;

    releaseMedia(mediaRef.current);
    mediaRef.current = new Map();
    setLightboxImage(null);
    setShowMediaGallery(false);
    setIsBackgroundLoading(false);
    setState(prev => ({ ...prev, loading: true, error: null, messages: [], stats: null }));
    setMeSender(null);
    closeSearch();
    setIsDateFilterOpen(false);
    setDateRange({ from: '', to: '' });
    setDateOrderOverride('');

    try {
      const cacheId = await archiveCacheKey(file);
      if (signal.aborted) return;
      let text: string;
      let mediaMap = new Map<string, string>();
      if (file.name.toLowerCase().endsWith('.zip')) {
        const result = await extractChatAndMediaFromZip(file);
        if (signal.aborted) {
          releaseMedia(result.mediaMap);
          return;
        }
        text = result.text;
        mediaMap = result.mediaMap;
        mediaRef.current = mediaMap;
      } else {
        text = await file.text();
      }

      const cached = cacheId ? await getChatFromCache(cacheId) : null;
      if (signal.aborted) return;
      if (cached) {
        const revived = restoreAttachments(cached, mediaMap);
        detectMeSender(revived);
        setState(prev => ({
          ...prev, messages: revived, loading: false, stats: computeStats(revived),
          error: revived.length ? null : 'No WhatsApp messages found in this archive.',
        }));
        return;
      }

      const tracker: { current: ChatMessage | null } = { current: null };
      let cursor = 0;
      const messages: ChatMessage[] = [];
      const parseBatch = (limit: number) => {
        const batch = parseWhatsAppStringChunk(text, cursor, limit, mediaMap, tracker);
        cursor = batch.nextCharIndex;
        messages.push(...batch.messages);
      };
      const publishMessages = (done: boolean) => {
        const snapshot = messages.map(message => ({ ...message }));
        setState(prev => ({
          ...prev, messages: snapshot, loading: false, stats: computeStats(snapshot),
          error: done && !snapshot.length ? 'No WhatsApp messages found in this archive.' : null,
        }));
      };
      const finish = () => {
        detectMeSender(messages);
        publishMessages(true);
        setIsBackgroundLoading(false);
        if (cacheId && messages.length) void saveChatToCache(cacheId, messages);
      };

      parseBatch(1000);
      if (cursor >= text.length) {
        finish();
      } else {
        detectMeSender(messages);
        publishMessages(false);
        setIsBackgroundLoading(true);
        const next = () => {
          if (signal.aborted) return;
          parseBatch(15000);
          if (cursor >= text.length) finish();
          else requestAnimationFrame(next);
        };
        requestAnimationFrame(next);
      }
    } catch (err) {
      if (signal.aborted) return;
      releaseMedia(mediaRef.current);
      mediaRef.current = new Map();
      setState(prev => ({
        ...prev, loading: false,
        error: err instanceof Error ? err.message : 'Unable to open this archive.',
      }));
    }
  };

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden text-[#111b21] bg-[#f0f2f5]">
      {lightboxImage && (
        <div className="fixed inset-0 z-[110] bg-black/95 flex items-center justify-center p-4 cursor-zoom-out" onClick={() => setLightboxImage(null)}>
          <img src={lightboxImage} alt="Preview" className="max-w-full max-h-full object-contain shadow-2xl animate-in" />
        </div>
      )}

      <div className="flex flex-col flex-grow relative chat-container">
        <div className="whatsapp-bg"></div>
        
        <header className={`${isSearchOpen ? 'h-[80px]' : 'h-[60px]'} px-4 flex items-center justify-between z-30 shrink-0 transition-all duration-300 ${scrolled ? 'glass-panel shadow-md' : 'bg-[#f0f2f5] border-b border-[#d1d7db]'}`}>
          {!isSearchOpen ? (
            <>
              <div className="flex items-center min-w-0">
                <div className="w-10 h-10 rounded-full bg-[#dfe5e7] flex items-center justify-center shrink-0 mr-3 border border-white shadow-sm overflow-hidden transform transition-transform hover:scale-110">
                   <span aria-hidden="true" className="text-sm font-bold text-[#4b635d]">{localInitials(chatTitle)}</span>
                </div>
                <div className="truncate">
                  <h1 className="font-semibold text-[16px] leading-tight text-[#111b21] truncate pr-4">{chatTitle}</h1>
                  <p className="text-[12px] text-[#667781] mt-0.5">
                    {isBackgroundLoading ? 'Syncing assets...' : `${dateFiltered.length.toLocaleString()} messages`}
                    {(dateRange.from || dateRange.to) && <span className="ml-2 text-[#00a884] font-bold">• {dateRange.from === dateRange.to ? dateRange.from : [dateRange.from || "Start", dateRange.to || "End"].join(" – ")}</span>}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1 text-[#667781]">
                 {state.messages.length > 0 && (
                   <label className="cursor-pointer rounded-full px-2 py-2 text-xs font-semibold hover:bg-black/5">
                     <span className="hidden sm:inline">Open archive</span><span className="sm:hidden text-xl" aria-label="Open archive">＋</span>
                     <input type="file" accept=".txt,.zip" onChange={handleFileUpload} className="sr-only" />
                   </label>
                 )}
                {state.messages.length > 0 && (
                  <>
                    <div className="relative">
                      <button 
                        onClick={() => { setSingleDay(dateRange.from === dateRange.to); setDraft(dateRange); setFormat(dateOrderOverride); setIsDateFilterOpen(!isDateFilterOpen); }}
                        className={`p-2.5 rounded-full transition-all active:scale-90 ${(dateRange.from || dateRange.to) ? 'text-[#00a884] bg-[#00a884]/10' : 'hover:bg-black/5'}`}
                        title="Date Filter"
                      >
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM7 10h5v5H7v-5z"></path></svg>
                      </button>
                      
                      {isDateFilterOpen && (
                        <div className="filter-layer" onClick={() => setIsDateFilterOpen(false)}
                          onKeyDown={e => { if (e.key === 'Escape') setIsDateFilterOpen(false); }}>
                          <form className="filter-card" aria-label="Filter Archive" onClick={e => e.stopPropagation()}
                            onSubmit={e => {
                              e.preventDefault();
                              if (invalid) return;
                              setDateRange(singleDay ? { from: draft.from, to: draft.from } : draft);
                              setDateOrderOverride(format);
                              resetResults();
                              setIsDateFilterOpen(false);
                            }}>
                            <div className="flex items-center justify-between">
                              <h2 className="text-lg font-semibold">Filter archive</h2>
                              <button type="button" aria-label="Close filter" className="text-xl px-2" onClick={() => setIsDateFilterOpen(false)}>×</button>
                            </div>
                            <label>Export date format
                              <select value={format} onChange={e => setFormat(e.target.value as DateOrder | '')}>
                                <option value="">Auto ({inferredDateOrder || 'DMY'})</option>
                                <option value="DMY">Day / month / year</option>
                                <option value="MDY">Month / day / year</option>
                                <option value="YMD">Year / month / day</option>
                              </select>
                            </label>
                            {!inferredDateOrder && !format && <p className="text-xs">Dates are ambiguous. Check the export format above.</p>}
                            <div className="flex rounded-xl bg-[#f0f2f5] p-1 text-sm" role="group" aria-label="Filter mode">
                              {[true, false].map(exact => (
                                <button key={String(exact)} type="button" aria-pressed={singleDay === exact}
                                  className="flex-1 rounded-lg py-2 aria-pressed:bg-white aria-pressed:shadow-sm aria-pressed:text-emerald-800"
                                  onClick={() => {
                                    if (exact === singleDay) return;
                                    setSingleDay(exact);
                                    setDraft({ from: draft.from || draft.to, to: '' });
                                  }}>
                                  {exact ? 'Exact date' : 'Date range'}
                                </button>
                              ))}
                            </div>
                            <label>{singleDay ? 'Exact date' : 'Start date'}
                              <input autoFocus type="date" value={draft.from}
                                onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
                            {!singleDay && <label>End date<input type="date" value={draft.to}
                              onChange={e => setDraft({ ...draft, to: e.target.value })} /></label>}
                            {invalid && <p role="alert" className="text-sm text-red-700">End date must be on or after start date.</p>}
                            <div className="flex justify-end gap-3">
                              <button type="button" className="px-4 text-emerald-800" onClick={() => {
                                const empty = { from: '', to: '' };
                                setDraft(empty); setDateRange(empty); resetResults();
                              }}>Clear</button>
                              <button disabled={invalid} className="rounded-full bg-emerald-700 text-white px-6 py-2 disabled:opacity-40">Apply</button>
                            </div>
                          </form>
                        </div>
                      )}
                    </div>

                    <button aria-label="Search chat" onClick={() => { setIsDateFilterOpen(false); if (jump) resetResults(); setIsSearchOpen(true); }} className="p-2.5 hover:bg-black/5 rounded-full transition-all active:scale-90">
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M15.9 14.3H15l-.3-.3c1-1.1 1.6-2.7 1.6-4.3 0-3.7-3-6.7-6.7-6.7S3 6 3 9.7s3 6.7 6.7 6.7c1.6 0 3.2-.6 4.3-1.6l.3.3v.9l5.1 5.1 1.5-1.5-5-5.3zm-6.2 0c-2.6 0-4.6-2.1-4.6-4.6s2.1-4.6 4.6-4.6 4.6 2.1 4.6 4.6-2 4.6-4.6 4.6z"></path></svg>
                    </button>
                    <button onClick={() => setShowMediaGallery(true)} className="p-2.5 hover:bg-black/5 rounded-full transition-all active:scale-90" title="Gallery">
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14zm-5.04-6.71l-2.75 3.54-1.96-2.36L6.5 17h11l-3.54-4.71z"></path></svg>
                    </button>
                  </>
                )}
              </div>
            </>
          ) : (
            <div className="w-full min-w-0">
              <div className="flex items-center gap-2">
                <button aria-label="Close search" onClick={closeSearch} className="p-1 text-[#00a884] hover:bg-[#00a884]/10 rounded-full">
                  <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"></path></svg>
                </button>
                <select aria-label="Search in" value={searchScope}
                  onChange={e => { setSearchScope(e.target.value as SearchScope); resetResults(); }}
                  className="rounded-lg bg-white border border-[#d1d7db] px-1 py-2 text-sm">
                  <option value="messages">Messages</option>
                  <option value="senders">Senders</option>
                </select>
                <input
                  autoFocus
                  type="search"
                  aria-label={searchScope === 'messages' ? 'Search messages and filenames' : 'Search senders'}
                  placeholder={searchScope === 'messages' ? 'Text or filename' : 'Name or number'}
                  value={searchQuery}
                  onChange={e => { setSearchQuery(e.target.value); resetResults(); }}
                  onKeyDown={e => { if (e.key === 'Escape') closeSearch(); }}
                  className="min-w-0 flex-1 bg-white rounded-full px-3 py-2 text-sm border border-[#d1d7db]"
                />
              </div>
              <div className="mt-1 flex items-center gap-3 pl-1 text-xs text-[#54656f]">
                <span role="status">
                  {isBackgroundLoading ? 'Loading messages…' :
                    `${filteredMessages.length.toLocaleString()} ${filteredMessages.length === 1 ? 'message' : 'messages'}`}
                </span>
                {(dateRange.from || dateRange.to) && (
                  <button className="font-semibold text-[#087f6a] hover:underline"
                    onClick={() => { setDateRange({ from: '', to: '' }); resetResults(); }}>
                    Clear date filter
                  </button>
                )}
              </div>
            </div>
          )}
        </header>

        {jump && <button className="return-link" onClick={returnToResults}>← Back to search results</button>}
        <main ref={scrollContainerRef} onScroll={handleScroll} className="chat-feed flex-grow overflow-y-auto z-10">
          {state.loading ? (
             <div className="flex flex-col items-center justify-center h-full">
               <div className="w-12 h-12 border-[3px] border-[#00a884] border-t-transparent rounded-full animate-spin"></div>
               <p className="mt-5 text-[#667781] text-[12px] font-bold uppercase tracking-widest animate-pulse">Scanning Data...</p>
             </div>
          ) : state.messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center min-h-full py-5 text-center">
              {state.error && <p role="alert" className="bg-white rounded-xl p-3 mb-3 text-red-700">{state.error}</p>}
              <div className="glass-panel p-12 rounded-[2.5rem] shadow-[0_20px_60px_-15px_rgba(0,0,0,0.1)] max-w-sm animate-in relative overflow-hidden group">
                <div className="mb-8 flex justify-center text-[#00a884]">
                  <svg viewBox="0 0 24 24" width="72" height="72" fill="currentColor"><path d="M12.072 1.761C6.462 1.761 1.875 6.348 1.875 11.958c0 1.792.463 3.535 1.341 5.068L1.875 22.239l5.347-1.341c1.47.8 3.12 1.22 4.85 1.22 5.61 0 10.197-4.587 10.197-10.197 0-5.61-4.587-10.197-10.197-10.197zm0 18.654c-1.577 0-3.116-.421-4.46-1.22l-.318-.188-3.321.831.846-3.238-.208-.332a8.423 8.423 0 01-1.293-4.321c0-4.665 3.796-8.461 8.461-8.461 4.665 0 8.461 3.796 8.461 8.461 0 4.665-3.796 8.461-8.461 8.461z"></path></svg>
                </div>
                <h2 className="text-2xl font-bold text-[#111b21] mb-2 tracking-tight">Your chat archive</h2>
                <p className="text-[#667781] text-[14px] mb-6 leading-relaxed">Open a WhatsApp chat export to browse messages, search by date and view shared media.</p>
                <label className="block w-full cursor-pointer bg-[#00a884] hover:bg-[#008f72] text-white py-4 rounded-2xl font-bold shadow-[0_10px_25px_rgba(0,168,132,0.4)] transition-all active:scale-95 mb-4  text-[15px]">
                  Open chat
                  <input type="file" accept=".txt,.zip" onChange={handleFileUpload} className="hidden" />
                </label>
                <div className="pt-4 border-t border-black/5">
                  <p className="text-[10px] text-[#667781] uppercase tracking-[0.2em] font-bold">TXT or ZIP · Opens locally</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="py-3">
              {offset > 0 && <button className="date-chip block mx-auto" onClick={() => {
                const el = scrollContainerRef.current!;
                const height = el.scrollHeight;
                setOffset(Math.max(0, offset - BATCH_SIZE));
                requestAnimationFrame(() => { el.scrollTop = el.scrollHeight - height; });
              }}>Load earlier messages</button>}
              {groupedMessages.length > 0 ? (
                groupedMessages.map((group, groupIndex) => (
                  <div key={group.key + '-' + groupIndex}>
                    <div className="flex justify-center py-3">
                      {isSearchOpen ? (
                        <button className="date-chip" title="View in full chat" onClick={() => {
                          const first = group.messages[0].msg;
                          const index = state.messages.indexOf(filteredMessages[first.position]);
                          if (index >= 0) openResult(index);
                        }}>{group.label} ↗</button>
                      ) : <span className="date-chip">{group.label}</span>}
                    </div>
                    {group.messages.map(({ msg, date }) => (
                      <div key={msg.position} ref={jump?.index === msg.position ? target : undefined}
                        className={jump?.index === msg.position ? 'animate-msg selected-row' : 'animate-msg'}>
                        <MessageBubble message={msg} parsedTimestamp={date} onImageClick={setLightboxImage}
                          showSender={searching && searchScope === 'senders'} />
                      </div>
                    ))}
                  </div>
                ))
              ) : isBackgroundLoading ? (
                <p className="py-24 text-center text-[#667781]">Loading messages…</p>
              ) : (
                <div className="flex flex-col items-center justify-center py-24 text-[#667781] animate-in">
                   <div className="w-16 h-16 bg-[#dfe5e7] rounded-full flex items-center justify-center mb-4">
                     <svg viewBox="0 0 24 24" width="32" height="32" fill="currentColor"><path d="M11 15h2v2h-2zm0-8h2v6h-2z"></path></svg>
                   </div>
                   <p className="text-[15px] font-medium">No records found matching filters.</p>
                   <button 
                    onClick={() => { setDateRange({ from: '', to: '' }); setSearchQuery(''); resetResults(); }}
                    className="mt-4 text-[#00a884] font-bold text-[13px] uppercase hover:underline"
                   >
                     Reset Filters
                   </button>
                </div>
              )}
              <div ref={loadMoreRef} className="h-10" />
            </div>
          )}
        </main>

      </div>

      {showMediaGallery && (
        <div 
          className="fixed inset-0 z-[100] bg-black/40 backdrop-blur-sm flex justify-end animate-in" 
          onClick={() => setShowMediaGallery(false)}
        >
          <div 
            className="w-full max-w-md bg-[#f0f2f5] h-full shadow-2xl flex flex-col animate-slide-left overflow-hidden border-l border-white/20"
            onClick={e => e.stopPropagation()}
          >
            <header className="h-[64px] glass-panel px-4 flex items-center shrink-0">
              <button onClick={() => setShowMediaGallery(false)} className="p-2 hover:bg-black/5 rounded-full mr-4 text-[#667781] transition-transform active:scale-90">
                <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41z"></path></svg>
              </button>
              <h2 className="font-bold text-[17px] tracking-tight">Gallery</h2>
            </header>
            
            <div className="flex-grow overflow-y-auto bg-white/80">
              <div className="grid grid-cols-1 gap-2 p-2 sm:grid-cols-2">
                {galleryMedia.length > 0 ? (
                  galleryMedia.map((m, i) => m.mediaUrl && m.attachmentName && (
                     <div key={i} className="overflow-hidden rounded bg-[#f0f2f5]">
                       <Attachment name={m.attachmentName} url={m.mediaUrl} onImageClick={setLightboxImage} />
                     </div>
                   ))
                ) : (
                  <div className="col-span-full py-32 text-center text-[#667781] text-[13px] font-medium opacity-60">
                    No media found.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <style>{`
        @keyframes slideLeft {
          from { transform: translateX(100%); }
          to { transform: translateX(0); }
        }
        .animate-slide-left { animation: slideLeft 0.3s cubic-bezier(0.1, 0.9, 0.2, 1) forwards; }
      `}</style>
    </div>
  );
};

export default App;
