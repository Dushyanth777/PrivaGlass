
import React, { useState, useRef, useMemo, useEffect } from 'react';
import { ChatState, ChatMessage, LocalStats } from './types';
import { parseWhatsAppStringChunk, extractChatAndMediaFromZip } from './services/parser';
import { getChatFromCache, saveChatToCache } from './services/db';
import MessageBubble from './components/MessageBubble';
import Attachment from './components/Attachment';
import { archiveCacheKey, restoreAttachments } from './services/cache';
import { inferDateOrder, parseChatTimestamp } from './services/dates';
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

  const resetResults = () => {
    setDisplayLimit(BATCH_SIZE);
    scrollContainerRef.current?.scrollTo(0, 0);
  };

  const closeSearch = () => {
    setIsSearchOpen(false);
    setSearchQuery('');
    setSearchScope('messages');
    resetResults();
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
    return state.messages.filter(m => {
      const date = parseChatTimestamp(m.timestamp, dateOrder)?.key;
      return date && (!dateRange.from || date >= dateRange.from) &&
        (!dateRange.to || date <= dateRange.to);
    });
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
    return filteredMessages.slice(0, displayLimit).map(msg => ({
      ...msg,
      isMe: meSender ? msg.sender === meSender : false
    }));
  }, [filteredMessages, displayLimit, meSender]);

  const groupedMessages = useMemo(() => {
    const groups: { key: string; label: string; messages: { msg: ChatMessage; date: ReturnType<typeof parseChatTimestamp> }[] }[] = [];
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
                    {isBackgroundLoading ? 'Syncing assets...' : `${state.messages.length.toLocaleString()} messages`}
                    {(dateRange.from || dateRange.to) && <span className="ml-2 text-[#00a884] font-bold">• Filtered</span>}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1 text-[#667781]">
                 {state.messages.length > 0 && (
                   <label className="cursor-pointer rounded-full px-2 py-2 text-xs font-semibold hover:bg-black/5">
                     Open archive
                     <input type="file" accept=".txt,.zip" onChange={handleFileUpload} className="sr-only" />
                   </label>
                 )}
                {state.messages.length > 0 && (
                  <>
                    <div className="relative">
                      <button 
                        onClick={() => setIsDateFilterOpen(!isDateFilterOpen)} 
                        className={`p-2.5 rounded-full transition-all active:scale-90 ${(dateRange.from || dateRange.to) ? 'text-[#00a884] bg-[#00a884]/10' : 'hover:bg-black/5'}`}
                        title="Date Filter"
                      >
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM7 10h5v5H7v-5z"></path></svg>
                      </button>
                      
                      {isDateFilterOpen && (
                        <div className="absolute right-0 top-12 w-64 glass-panel shadow-2xl rounded-2xl p-5 z-50 border border-[#d1d7db]/40 animate-in">
                          <h3 className="text-[13px] font-bold text-[#111b21] mb-4 uppercase tracking-wider opacity-60">Filter Archive</h3>
                          <div className="space-y-4">
                             <label className="block text-[10px] font-bold tracking-wider text-[#667781]">
                               EXPORT DATE FORMAT
                               <select value={dateOrderOverride} onChange={e => {
                                 setDateOrderOverride(e.target.value as DateOrder | '');
                                 resetResults();
                               }} className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-white px-3 py-2 text-sm">
                                 <option value="">{inferredDateOrder ? 'Detected: ' + inferredDateOrder : 'Default: day / month / year'}</option>
                                 <option value="DMY">Day / month / year</option>
                                 <option value="MDY">Month / day / year</option>
                                 <option value="YMD">Year / month / day</option>
                               </select>
                             </label>
                             {!inferredDateOrder && !dateOrderOverride && (
                               <p className="text-xs text-[#667781]">This export’s date order is ambiguous. Choose the format if dates look wrong.</p>
                             )}
                            <div>
                              <label className="block text-[10px] font-bold text-[#667781] mb-1">START DATE</label>
                              <input 
                                type="date" 
                                className="w-full bg-white/50 border border-[#d1d7db] rounded-xl px-3 py-2 text-[14px] outline-none focus:border-[#00a884] transition-all"
                                value={dateRange.from}
                                onChange={(e) => { setDateRange(prev => ({ ...prev, from: e.target.value })); resetResults(); }}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-[#667781] mb-1">END DATE</label>
                              <input 
                                type="date" 
                                className="w-full bg-white/50 border border-[#d1d7db] rounded-xl px-3 py-2 text-[14px] outline-none focus:border-[#00a884] transition-all"
                                value={dateRange.to}
                                onChange={(e) => { setDateRange(prev => ({ ...prev, to: e.target.value })); resetResults(); }}
                              />
                            </div>
                            <div className="flex gap-2 pt-2">
                              <button 
                                className="flex-1 py-2 text-[12px] font-bold text-[#667781] hover:bg-black/5 rounded-xl transition-colors"
                                onClick={() => { setDateRange({ from: '', to: '' }); resetResults(); }}
                              >
                                Clear
                              </button>
                              <button 
                                className="flex-1 py-2 text-[12px] font-bold bg-[#00a884] text-white rounded-xl hover:bg-[#008f72] shadow-lg shadow-[#00a884]/20 transition-all active:scale-95"
                                onClick={() => { setIsDateFilterOpen(false); resetResults(); }}
                              >
                                Apply
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    <button aria-label="Search chat" onClick={() => { setIsDateFilterOpen(false); setIsSearchOpen(true); }} className="p-2.5 hover:bg-black/5 rounded-full transition-all active:scale-90">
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

        <main ref={scrollContainerRef} onScroll={handleScroll} className="flex-grow overflow-y-auto z-10 px-3 md:px-12 lg:px-48 xl:px-[24rem]">
          {state.loading ? (
             <div className="flex flex-col items-center justify-center h-full">
               <div className="w-12 h-12 border-[3px] border-[#00a884] border-t-transparent rounded-full animate-spin"></div>
               <p className="mt-5 text-[#667781] text-[12px] font-bold uppercase tracking-widest animate-pulse">Scanning Data...</p>
             </div>
          ) : state.messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full p-6 text-center">
              <div className="glass-panel p-12 rounded-[2.5rem] shadow-[0_20px_60px_-15px_rgba(0,0,0,0.1)] max-w-sm animate-in relative overflow-hidden group">
                <div className="mb-8 flex justify-center text-[#00a884]">
                  <svg viewBox="0 0 24 24" width="72" height="72" fill="currentColor"><path d="M12.072 1.761C6.462 1.761 1.875 6.348 1.875 11.958c0 1.792.463 3.535 1.341 5.068L1.875 22.239l5.347-1.341c1.47.8 3.12 1.22 4.85 1.22 5.61 0 10.197-4.587 10.197-10.197 0-5.61-4.587-10.197-10.197-10.197zm0 18.654c-1.577 0-3.116-.421-4.46-1.22l-.318-.188-3.321.831.846-3.238-.208-.332a8.423 8.423 0 01-1.293-4.321c0-4.665 3.796-8.461 8.461-8.461 4.665 0 8.461 3.796 8.461 8.461 0 4.665-3.796 8.461-8.461 8.461z"></path></svg>
                </div>
                <h2 className="text-2xl font-bold text-[#111b21] mb-2 tracking-tight">PrivaGlass</h2>
                <p className="text-[#667781] text-[14px] mb-12 leading-relaxed">A high-fidelity WhatsApp chat reader for your exported memories. 100% private and <b>runs locally</b> in your browser.</p>
                <label className="block w-full cursor-pointer bg-[#00a884] hover:bg-[#008f72] text-white py-4 rounded-2xl font-bold shadow-[0_10px_25px_rgba(0,168,132,0.4)] transition-all active:scale-95 mb-4 pulse-button text-[15px]">
                  Choose Archive
                  <input type="file" accept=".txt,.zip" onChange={handleFileUpload} className="hidden" />
                </label>
                <div className="pt-8 border-t border-black/5">
                  <p className="text-[10px] text-[#667781] uppercase tracking-[0.2em] font-bold">Privacy Focused • Client-Side Only</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="py-6 space-y-1">
              {groupedMessages.length > 0 ? (
                groupedMessages.map((group, groupIndex) => (
                  <div key={group.key + '-' + groupIndex}>
                    <div className="sticky top-6 flex justify-center z-20 my-8">
                      <span className="glass-panel text-[#54656f] text-[11px] px-4 py-2 rounded-xl shadow-sm uppercase font-bold tracking-wider border border-white/50">
                        {group.label}
                      </span>
                    </div>
                    {group.messages.map(({ msg, date }, idx) => (
                      <div key={idx} className="animate-msg">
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

        <footer className="h-[40px] px-6 flex items-center justify-between z-30 shrink-0 bg-[#f0f2f5] border-t border-[#d1d7db] text-[11px] text-[#667781] font-medium overflow-hidden">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-[#00a884]"></span>
              Local Only
            </span>
            <span className="opacity-40">|</span>
            <span>MIT License</span>
          </div>
          <div className="flex items-center gap-2">
            <span>© 2025 PrivaGlass Contributors</span>
            <span className="opacity-40">•</span>
            <a href="https://github.com/Dushyanth777/PrivaGlass" target="_blank" rel="noreferrer" className="hover:text-[#00a884] transition-colors">GitHub</a>
          </div>
        </footer>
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
