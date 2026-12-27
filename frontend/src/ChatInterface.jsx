import { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowUp, Plus, Trash2 } from 'lucide-react';
import Markdown from 'react-markdown';
import { apiJson, authFetch, describe, errorMessage } from './api';
import { EASE_OUT, isReady, plural } from './lib';
import { Confirm, InkBead, Problem } from './ui';
import { Swatch } from './Notebook';

const STARTERS = [
  'Explain the main ideas in simple words',
  'List the key terms and what each one means',
  'What questions could an exam ask about this?',
];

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

/** Rehype plugin: each word in its own span, so only newly arrived words play the soak animation. */
const soakWords = () => (tree) => {
  const walk = (node) => {
    if (!node.children || node.tagName === 'code') return;
    node.children = node.children.flatMap(child => {
      if (child.type !== 'text') { walk(child); return [child]; }
      return child.value.split(/(\s+)/).filter(Boolean).map(part => /^\s/.test(part)
        ? { type: 'text', value: part }
        : { type: 'element', tagName: 'span', properties: { className: ['soak'] }, children: [{ type: 'text', value: part }] });
    });
  };
  walk(tree);
};
const WHILE_STREAMING = [soakWords];

/* A PDF can carry hidden instructions that make the AI write a link or a picture whose address
   sends the conversation to a stranger. Pictures load by themselves, so neither is allowed. */
const UNSAFE = ['a', 'img'];

const Question = ({ text, fresh }) => (
  <motion.h2 initial={fresh ? { opacity: 0, y: 32 } : false} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE_OUT }}
    className={`max-w-[34ch] whitespace-pre-wrap text-pretty text-tone-deep [overflow-wrap:anywhere] ${text.length > 180 ? '!max-w-[60ch] text-lg' : 'text-[1.625rem]'}`}>
    {text}
  </motion.h2>
);

const Answer = ({ msg, isStreaming }) => {
  if (msg.isError) return <Problem>{msg.content}</Problem>;
  if (!msg.content) return (
    <p className="flex items-center gap-4 text-ink-soft"><InkBead className="h-11 w-11" palette="carmine" /> Looking through your documents</p>
  );
  return (
    <>
      <div className="prose-answer"><Markdown disallowedElements={UNSAFE} unwrapDisallowed rehypePlugins={isStreaming ? WHILE_STREAMING : undefined}>{msg.content}</Markdown></div>
      {msg.sources?.length > 0 && (
        <motion.ul initial={isStreaming ? { opacity: 0, y: 8 } : false} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE_OUT }}
          aria-label="Taken from" className="mt-5 flex flex-wrap gap-x-5 gap-y-2.5">
          {msg.sources.map((src, i) => (
            <li key={i} className="flex min-w-0 items-center gap-2.5 text-sm font-semibold text-ink-soft"><Swatch name={src} /><span className="truncate">{src}</span></li>
          ))}
        </motion.ul>
      )}
    </>
  );
};

export default function ChatInterface({ documents }) {
  const [sessions, setSessions]               = useState(null);   // null until loaded
  const [activeSessionId, setActiveSessionId] = useState(null);   // null: a new chat, saved with its first question
  const [messages, setMessages]               = useState([]);
  const [input, setInput]                     = useState('');
  const [streamingMsgId, setStreamingMsgId]   = useState(null);
  const [loadingSession, setLoadingSession]   = useState(false);
  const [error, setError]                     = useState('');
  const [toDelete, setToDelete]               = useState(null);
  const scrollRef = useRef(null);
  const followRef = useRef(true);  // keep to the newest words, unless the reader scrolled up
  const inputRef  = useRef(null);
  const abortRef  = useRef(null);
  const wantedRef = useRef(null);  // the chat the user is looking at, readable from async code

  const isBusy = streamingMsgId !== null;
  const ready = documents.filter(isReady);

  useEffect(() => {
    if (followRef.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const fetchSessions = useCallback(async () => {
    try { setSessions(await apiJson('/chat/sessions')); } catch (err) { setSessions([]); setError(describe(err)); }
  }, []);
  useEffect(() => { fetchSessions(); }, [fetchSessions]);

  const show = (id) => {
    abortRef.current?.abort();
    wantedRef.current = id;
    followRef.current = true;
    setActiveSessionId(id);
    setMessages([]);
    setError('');
    setLoadingSession(id !== null);
  };

  const newChat = () => { show(null); inputRef.current?.focus(); };

  const openSession = async (id) => {
    show(id);
    try {
      const loaded = await apiJson(`/chat/sessions/${id}`);
      // Ignore a slow reply for a chat the user has already clicked away from.
      if (wantedRef.current === id) setMessages(loaded);
    } catch (err) {
      if (wantedRef.current === id) setError(describe(err));
    } finally {
      if (wantedRef.current === id) setLoadingSession(false);
    }
  };

  const deleteSession = async (id) => {
    setError('');
    try {
      await apiJson(`/chat/sessions/${id}`, { method: 'DELETE' });
      setSessions(p => p.filter(s => s.id !== id));
      if (wantedRef.current === id) show(null);
    } catch (err) { setError(describe(err)); }
  };

  const ask = async (question) => {
    const content = question.trim();
    if (!content || isBusy || loadingSession) return;
    setInput('');
    setError('');
    followRef.current = true;

    const askedAt = Date.now();
    const asstMsgId = `asst-${askedAt}`;
    setStreamingMsgId(asstMsgId);
    setMessages(p => [...p,
      { id: `user-${askedAt}`, role: 'user', content, sources: [], fresh: true },
      { id: asstMsgId, role: 'assistant', content: '', sources: [] }]);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const patchAnswer = (change) =>
      setMessages(p => p.map(m => m.id === asstMsgId ? { ...m, ...change(m) } : m));

    try {
      let sessionId = activeSessionId;
      if (sessionId === null) {
        const session = await apiJson('/chat/sessions', { method: 'POST' });
        sessionId = session.id;
        setSessions(p => [session, ...(p ?? [])]);
        if (ctrl.signal.aborted) return;  // the user has opened another chat meanwhile
        wantedRef.current = sessionId;
        setActiveSessionId(sessionId);
      }

      const res = await authFetch(`/chat/sessions/${sessionId}/stream`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) throw new Error(errorMessage(await res.json().catch(() => ({})), `Request failed (${res.status})`));

      // The server names a chat after its first question.
      setSessions(p => p.map(s => s.id === sessionId && s.title === 'New Chat' ? { ...s, title: content.slice(0, 60).trim() } : s));

      let finished = false;
      for await (const ev of readEvents(res)) {
        if (ev.type === 'token')        patchAnswer(m => ({ content: m.content + ev.value }));
        else if (ev.type === 'sources') patchAnswer(() => ({ sources: ev.value }));
        else if (ev.type === 'error')   throw new Error(ev.value);
        else if (ev.type === 'done')  { finished = true; break; }
      }
      if (!finished) throw new Error('The connection was lost before the answer was complete. Ask again.');
    } catch (err) {
      if (err.name !== 'AbortError') patchAnswer(() => ({ content: describe(err), isError: true }));
    } finally {
      // A newer question may already own this flag if this one was aborted.
      if (abortRef.current === ctrl) {
        setStreamingMsgId(null);
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
      }
    }
  };

  return (
    <div className="flex h-full flex-col md:flex-row">
      <section aria-label="Your chats" className="flex shrink-0 flex-col border-b border-line px-5 pt-5 md:w-[17.5rem] md:border-b-0 md:pl-10 md:pr-4 md:pt-8">
        <div className="flex items-center gap-4 pr-14 md:block md:pr-0">
          <h1 className="text-[2.5rem] md:text-[3.25rem]">Chat</h1>
          <button type="button" onClick={newChat} className="btn btn-tone md:mt-7 md:w-full"><Plus className="h-5 w-5" /> New chat</button>
        </div>
        <ul className="scroll-thin -mx-2 mt-3 flex gap-1 overflow-x-auto px-2 pb-3 md:mt-5 md:block md:flex-1 md:space-y-1 md:overflow-y-auto md:overflow-x-hidden md:pb-8">
          {sessions === null && [0, 1, 2].map(i => <li key={i} className="skeleton h-11 w-40 shrink-0 md:w-full" />)}
          <AnimatePresence initial={false} mode="popLayout">
            {sessions?.map(s => (
              <motion.li key={s.id} layout="position" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.28, ease: EASE_OUT }}
                className={`group flex max-w-[15rem] shrink-0 items-center rounded-lg transition-colors duration-150 md:max-w-none ${s.id === activeSessionId ? 'bg-tone-wash text-tone-deep' : 'text-ink-soft hover:bg-wash hover:text-ink'}`}>
                <button type="button" onClick={() => openSession(s.id)} aria-current={s.id === activeSessionId || undefined} title={s.title} className="min-h-[44px] min-w-0 flex-1 truncate rounded-lg pl-3 pr-2 text-left font-semibold">
                  {s.title}
                </button>
                <button type="button" aria-label={`Delete chat: ${s.title}`} onClick={() => setToDelete(s)}
                  className={`btn btn-quiet btn-icon shrink-0 focus-visible:opacity-100 group-hover:opacity-100 ${s.id === activeSessionId ? '' : 'opacity-0 max-md:hidden'}`}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      </section>

      <section aria-label="Conversation" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div ref={scrollRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 md:px-10"
          onScroll={(e) => { const el = e.currentTarget; followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
          <div className="mx-auto flex min-h-full max-w-[46rem] flex-col">
            {loadingSession ? (
              <div className="space-y-4 pt-12 md:pt-24" aria-label="Loading chat">
                <div className="skeleton h-8 w-3/5" /><div className="skeleton h-4 w-full" /><div className="skeleton h-4 w-11/12" /><div className="skeleton h-4 w-2/3" />
              </div>
            ) : messages.length === 0 ? (
              <div className="my-auto py-10">
                <h2 className="text-[2rem] md:text-[2.5rem]">{ready.length ? 'What do you want to know?' : 'Add a document first'}</h2>
                {ready.length ? (
                  <>
                    <p className="mt-3 max-w-[52ch] text-lg text-ink-soft">Answers come from the {plural(ready.length, 'document')} on your shelf, and each one names the file it used.</p>
                    <ul className="mt-7 space-y-2.5">
                      {STARTERS.map(q => (
                        <li key={q}><button type="button" disabled={isBusy} onClick={() => ask(q)} className="btn justify-start !bg-tone-wash text-left !text-tone-deep">{q}</button></li>
                      ))}
                    </ul>
                  </>
                ) : <p className="mt-3 max-w-[52ch] text-lg text-ink-soft">Chat answers from your own PDFs. Once one has been read, you can ask about it here.</p>}
              </div>
            ) : (
              <ol className="space-y-9 pb-12 pt-8 md:pt-24" aria-live="polite" aria-busy={isBusy}>
                {messages.map((m, i) => (
                  <li key={m.id ?? i} className={m.role === 'user' ? 'pt-4 first:pt-0' : '!mt-5'}>
                    {m.role === 'user' ? <Question text={m.content} fresh={m.fresh} /> : <Answer msg={m} isStreaming={m.id === streamingMsgId} />}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>

        <div className="px-5 pb-4 md:px-10 md:pb-7">
          <div className="mx-auto max-w-[46rem]">
            <Problem className="mb-3">{error}</Problem>
            <form onSubmit={e => { e.preventDefault(); ask(input); }} className="flex items-end gap-2 rounded-2xl bg-wash p-2 transition-shadow duration-200 focus-within:shadow-[inset_0_0_0_2.5px_var(--tone-deep)]">
              <textarea ref={inputRef} rows={1} maxLength={4000} aria-label="Your question" value={input} onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(input); } }}
                placeholder="Ask about your documents"
                className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-3 py-2.5 text-ink outline-none [field-sizing:content] placeholder:text-ink-soft" />
              <button type="submit" aria-label="Ask" disabled={!input.trim() || isBusy || loadingSession} className="btn btn-tone btn-icon rounded-xl disabled:!bg-line disabled:!text-ink-soft"><ArrowUp className="h-5 w-5" /></button>
            </form>
          </div>
        </div>
      </section>

      {toDelete && <Confirm title="Delete this chat?" body={`"${toDelete.title}" and its answers will be gone for good.`} action="Delete chat"
        onYes={() => deleteSession(toDelete.id)} onClose={() => setToDelete(null)} />}
    </div>
  );
}
