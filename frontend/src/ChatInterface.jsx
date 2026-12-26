import { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Send, Bot, User, Sparkles, FileText, Plus, MessageSquare, Trash2, Loader2 } from 'lucide-react';
import Markdown from 'react-markdown';
import { apiJson, authFetch, errorMessage } from './api';

const StreamCursor = () => (
  <motion.span className="inline-block w-[2px] h-[1em] bg-terracotta-500 align-middle ml-0.5"
    animate={{ opacity: [1, 0, 1] }} transition={{ duration: 0.7, repeat: Infinity, ease: 'linear' }} />
);

const TypingDots = () => (
  <div className="flex items-center gap-1 px-4 py-3">
    {[0, 1, 2].map(i => (
      <motion.span key={i} className="w-2 h-2 rounded-full bg-terracotta-300"
        animate={{ opacity: [0.3, 1, 0.3], scale: [0.8, 1.1, 0.8] }}
        transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }} />
    ))}
  </div>
);

const MessageBubble = ({ msg, isStreaming }) => {
  const isUser = msg.role === 'user';
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}
      className={`flex gap-3 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
      <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 border ${
        isUser
          ? 'bg-terracotta-600 text-white border-terracotta-500'
          : 'bg-white/70 text-terracotta-600 border-terracotta-100'
      }`}>
        {isUser ? <User className="w-3.5 h-3.5" /> : <Bot className="w-3.5 h-3.5" />}
      </div>
      <div className={`flex flex-col max-w-[78%] gap-1.5 ${isUser ? 'items-end' : 'items-start'}`}>
        <div className={`px-4 py-2.5 rounded-2xl text-sm leading-relaxed font-medium max-w-full ${
          isUser
            ? 'bg-terracotta-600 text-white shadow-md shadow-terracotta-200 whitespace-pre-wrap break-words'
            : `glass ${msg.isError ? 'text-red-700' : 'text-terracotta-950'}`
        }`}>
          {isUser || msg.isError ? msg.content : <div className="markdown"><Markdown>{msg.content}</Markdown></div>}
          {isStreaming && !isUser && <StreamCursor />}
        </div>
        {msg.sources?.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {msg.sources.map((src, i) => (
              <span key={i} className="flex items-center gap-1 text-[10px] bg-white/70 border border-terracotta-200 text-terracotta-700 px-2 py-0.5 rounded-full font-semibold">
                <FileText className="w-2.5 h-2.5" /> {src}
              </span>
            ))}
          </div>
        )}
      </div>
    </motion.div>
  );
};

const SessionRow = ({ session, isActive, onClick, onDelete }) => (
  <motion.div layout initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -8 }}
    className={`group relative flex items-center gap-2.5 px-3 py-2.5 rounded-xl cursor-pointer transition-all border-l-2 ${
      isActive
        ? 'bg-white/70 border-terracotta-500 text-terracotta-900'
        : 'border-transparent hover:bg-white/50 text-terracotta-700 hover:text-terracotta-950'
    }`}
    onClick={onClick}>
    <MessageSquare className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-terracotta-500' : 'text-terracotta-400'}`} />
    <span className="text-xs truncate flex-1 font-semibold">{session.title ?? `Session #${session.id}`}</span>
    {isActive && (
      <button aria-label="Delete chat" onClick={e => { e.stopPropagation(); onDelete(); }}
        className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100 p-1 hover:text-red-600 text-terracotta-400 transition-all rounded-lg hover:bg-red-50">
        <Trash2 className="w-3 h-3" />
      </button>
    )}
  </motion.div>
);

/** Yields each JSON event of a Server-Sent Events response as it arrives. */
async function* readEvents(res) {
  const reader  = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop();  // the last piece may be incomplete
      for (const part of parts) {
        if (part.startsWith('data: ')) yield JSON.parse(part.slice(6));
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

const describe = (err) => err instanceof TypeError ? "Can't reach the server." : err.message;

export default function ChatInterface() {
  const [sessions, setSessions]               = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [messages, setMessages]               = useState([]);
  const [input, setInput]                     = useState('');
  const [isTyping, setIsTyping]               = useState(false);
  const [streamingMsgId, setStreamingMsgId]   = useState(null);
  const [loadingSession, setLoadingSession]   = useState(false);
  const [error, setError]                     = useState('');
  const messagesEndRef = useRef(null);
  const inputRef       = useRef(null);
  const abortRef       = useRef(null);
  const wantedRef      = useRef(null);  // the chat the user is looking at, readable from async code

  useEffect(() => { messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, isTyping]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const fetchSessions = useCallback(async () => {
    try { setSessions(await apiJson('/chat/sessions')); } catch (err) { setError(describe(err)); }
  }, []);
  useEffect(() => { fetchSessions(); }, [fetchSessions]);

  const openSession = useCallback(async (id) => {
    abortRef.current?.abort();
    wantedRef.current = id;
    setLoadingSession(true);
    setActiveSessionId(id);
    setMessages([]);
    setError('');
    try {
      const loaded = await apiJson(`/chat/sessions/${id}`);
      // Ignore a slow reply for a chat the user has already clicked away from.
      if (wantedRef.current === id) setMessages(loaded);
    } catch (err) {
      if (wantedRef.current === id) setError(describe(err));
    } finally {
      if (wantedRef.current === id) {
        setLoadingSession(false);
        setTimeout(() => inputRef.current?.focus(), 100);
      }
    }
  }, []);

  const createSession = useCallback(async () => {
    setError('');
    try {
      const s = await apiJson('/chat/sessions', { method: 'POST' });
      abortRef.current?.abort();
      wantedRef.current = s.id;
      setSessions(p => [s, ...p]);
      setMessages([]);
      setLoadingSession(false);
      setActiveSessionId(s.id);
      setTimeout(() => inputRef.current?.focus(), 100);
    } catch (err) { setError(describe(err)); }
  }, []);

  const deleteSession = useCallback(async (id) => {
    if (!window.confirm('Delete this chat?')) return;
    if (wantedRef.current === id) abortRef.current?.abort();
    setError('');
    try {
      await apiJson(`/chat/sessions/${id}`, { method: 'DELETE' });
      setSessions(p => p.filter(s => s.id !== id));
      if (wantedRef.current === id) { wantedRef.current = null; setActiveSessionId(null); setMessages([]); }
    } catch (err) { setError(describe(err)); }
  }, []);

  const handleSend = async (e) => {
    e.preventDefault();
    if (!input.trim() || !activeSessionId || isTyping) return;
    const userContent = input.trim();
    setInput('');
    setIsTyping(true);

    const userMsgId = `user-${Date.now()}`;
    setMessages(p => [...p, { id: userMsgId, role: 'user', content: userContent, sources: [] }]);
    const asstMsgId = `asst-${Date.now()}`;
    setStreamingMsgId(asstMsgId);
    setMessages(p => [...p, { id: asstMsgId, role: 'assistant', content: '', sources: [] }]);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const sessionId = activeSessionId;
    const patchAnswer = (change) =>
      setMessages(p => p.map(m => m.id === asstMsgId ? { ...m, ...change(m) } : m));

    try {
      const res = await authFetch(`/chat/sessions/${sessionId}/stream`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ content: userContent }),
      });
      if (!res.ok) throw new Error(errorMessage(await res.json().catch(() => ({})), `Request failed (${res.status})`));

      // The server names a chat after its first question.
      setSessions(p => p.map(s => s.id === sessionId && s.title === 'New Chat' ? { ...s, title: userContent.slice(0, 60).trim() } : s));

      let finished = false;
      for await (const ev of readEvents(res)) {
        if (ev.type === 'token')        patchAnswer(m => ({ content: m.content + ev.value }));
        else if (ev.type === 'sources') patchAnswer(() => ({ sources: ev.value }));
        else if (ev.type === 'error')   throw new Error(ev.value);
        else if (ev.type === 'done')  { finished = true; break; }
      }
      if (!finished) throw new Error('The connection was lost before the answer was complete.');
    } catch (err) {
      if (err.name !== 'AbortError') patchAnswer(() => ({ content: describe(err), isError: true }));
    } finally {
      // A newer question may already own these flags if this one was aborted.
      if (abortRef.current === ctrl) {
        setStreamingMsgId(null);
        setIsTyping(false);
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      }
    }
  };

  const activeSession = sessions.find(s => s.id === activeSessionId);

  return (
    <div className="space-y-4 max-w-5xl">
      <div>
        <h2 className="text-xl font-black text-terracotta-950">Neural Chat</h2>
        <p className="text-terracotta-700 text-sm mt-0.5 font-medium">AI answers with citations from your documents</p>
      </div>

      <div className="flex flex-col md:flex-row h-[calc(100dvh-10rem)] min-h-[420px] md:h-[620px] rounded-2xl overflow-hidden"
        style={{
          background: 'rgba(255,252,248,0.40)',
          backdropFilter: 'blur(24px)',
          WebkitBackdropFilter: 'blur(24px)',
          border: '1px solid rgba(255,248,240,0.88)',
          boxShadow: '0 8px 32px rgba(181,71,54,0.10), inset 0 1px 0 rgba(255,255,255,0.92)',
        }}>

        {/* Session sidebar */}
        <div className="w-full max-h-36 md:max-h-none md:w-56 shrink-0 flex flex-col"
          style={{ background: 'rgba(253,245,242,0.72)', borderRight: '1px solid rgba(255,248,240,0.85)' }}>
          <div className="p-3" style={{ borderBottom: '1px solid rgba(255,248,240,0.85)' }}>
            <button onClick={createSession}
              className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl bg-terracotta-600 hover:bg-terracotta-700 text-white text-xs font-bold transition-all shadow-sm shadow-terracotta-200">
              <Plus className="w-3.5 h-3.5" /> New Chat
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
            {sessions.length === 0
              ? <p className="text-terracotta-600 text-xs text-center mt-4 px-2 font-semibold">No sessions yet</p>
              : <AnimatePresence>
                  {sessions.map(s => (
                    <SessionRow key={s.id} session={s} isActive={s.id === activeSessionId}
                      onClick={() => openSession(s.id)} onDelete={() => deleteSession(s.id)} />
                  ))}
                </AnimatePresence>
            }
          </div>
        </div>

        {/* Main area */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col" style={{ background: 'rgba(255,252,248,0.50)' }}>
          <div className="px-4 py-3 flex items-center gap-2.5" style={{ borderBottom: '1px solid rgba(255,248,240,0.85)' }}>
            <div className={`w-2 h-2 rounded-full transition-all ${
              streamingMsgId ? 'bg-terracotta-500 animate-pulse' : activeSessionId ? 'bg-olive-500' : 'bg-terracotta-200'
            }`} />
            <span className="text-xs font-semibold text-terracotta-700 truncate flex-1">
              {streamingMsgId ? 'Generating response…' : activeSession?.title ?? 'Select or create a session'}
            </span>
          </div>

          {!activeSessionId ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-4 text-center px-8">
              <div className="w-14 h-14 rounded-2xl glass flex items-center justify-center">
                <Sparkles className="w-7 h-7 text-terracotta-500" />
              </div>
              <div>
                <h3 className="text-terracotta-900 font-bold">Start a conversation</h3>
                <p className="text-terracotta-600 text-xs mt-1 leading-relaxed font-medium">Create a session and ask anything about your uploaded documents.</p>
              </div>
              <button onClick={createSession}
                className="flex items-center gap-2 px-4 py-2 bg-terracotta-600 hover:bg-terracotta-700 text-white font-bold rounded-xl text-sm transition-all shadow-md shadow-terracotta-200">
                <Plus className="w-4 h-4" /> New Session
              </button>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
              {loadingSession
                ? <div className="flex items-center justify-center h-full gap-2">
                    <Loader2 className="w-5 h-5 text-terracotta-500 animate-spin" />
                  </div>
                : <>
                    {messages.length === 0 && !isTyping && (
                      <div className="flex flex-col items-center justify-center h-full gap-2 text-center">
                        <Bot className="w-8 h-8 text-terracotta-300" />
                        <p className="text-terracotta-600 text-xs font-semibold">Ask a question to begin.</p>
                      </div>
                    )}
                    <AnimatePresence initial={false}>
                      {messages.filter(m => m.content || m.role === 'user').map((msg, i) => (
                        <MessageBubble key={msg.id ?? i} msg={msg} isStreaming={streamingMsgId === msg.id} />
                      ))}
                    </AnimatePresence>
                    {isTyping && streamingMsgId && messages.find(m => m.id === streamingMsgId)?.content === '' && (
                      <div className="flex gap-3 items-start">
                        <div className="w-7 h-7 rounded-full glass border border-terracotta-100 flex items-center justify-center">
                          <Bot className="w-3.5 h-3.5 text-terracotta-500" />
                        </div>
                        <div className="glass rounded-2xl"><TypingDots /></div>
                      </div>
                    )}
                    <div ref={messagesEndRef} />
                  </>
              }
            </div>
          )}

          <div className="p-3" style={{ borderTop: '1px solid rgba(255,248,240,0.85)' }}>
            {error && <p role="alert" className="mb-2 text-red-700 text-xs bg-red-50 border border-red-200 rounded-xl px-3 py-2 font-semibold">{error}</p>}
            <form onSubmit={handleSend}>
              <div className="flex items-center gap-2">
                <input ref={inputRef} type="text" maxLength={4000} aria-label="Message" value={input} onChange={e => setInput(e.target.value)}
                  placeholder={!activeSessionId ? 'Create a session first…' : isTyping ? 'Generating…' : 'Ask about your documents…'}
                  disabled={!activeSessionId || isTyping}
                  className="flex-1 bg-white/80 border border-terracotta-200 rounded-xl py-2.5 px-4 text-sm text-terracotta-950 placeholder:text-terracotta-400 font-medium
                    focus:outline-none focus:border-terracotta-500 focus:ring-2 focus:ring-terracotta-100
                    disabled:opacity-40 disabled:cursor-not-allowed transition-all" />
                <button type="submit" aria-label="Send" disabled={!input.trim() || !activeSessionId || isTyping}
                  className="p-2.5 bg-terracotta-600 hover:bg-terracotta-700 disabled:bg-terracotta-200 text-white rounded-xl
                    transition-all shadow-md shadow-terracotta-200 disabled:shadow-none disabled:cursor-not-allowed">
                  {isTyping ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
