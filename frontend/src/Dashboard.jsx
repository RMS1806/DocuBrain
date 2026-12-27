import { useState, useEffect, useCallback, useRef } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { LibraryBig, MessagesSquare, GraduationCap, ChartNoAxesColumn, Medal, Activity, LogOut, Bell, X } from 'lucide-react';
import { apiJson, describe, getUserEmail, logout } from './api';
import useNotifications from './useNotifications';
import { EASE_OUT, usePile } from './lib';
import Marble from './Marble';
import { Swatch } from './Notebook';
import DocumentList  from './DocumentList';
import ChatInterface from './ChatInterface';
import Analytics     from './Analytics';
import Progress      from './Progress';
import Quizzes       from './Quizzes';
import AiOps         from './AiOps';

const SECTIONS = [
  { id: 'documents', label: 'Documents', icon: LibraryBig,        palette: 'cobalt'   },
  { id: 'chat',      label: 'Chat',      icon: MessagesSquare,    palette: 'carmine'  },
  { id: 'quizzes',   label: 'Quizzes',   icon: GraduationCap,     palette: 'marigold' },
  { id: 'analytics', label: 'Analytics', icon: ChartNoAxesColumn, palette: 'sea'      },
  { id: 'progress',  label: 'Progress',  icon: Medal,             palette: 'sky'      },
];
const OPS = { id: 'ops', label: 'AI Ops', icon: Activity, palette: 'indigo' };
const ORDER = [...SECTIONS, OPS].map(s => s.id);

/* A page turns on the spine: forwards the old one lifts away, backwards the new one comes down on top. */
const TURN = { duration: 0.75, ease: [0.45, 0.05, 0.15, 1] };
const LIFTED = -96;

const Leaf = ({ leaf: { value: tab, z, left, away, arrives }, children }) => (
  <motion.main id={left ? undefined : 'page'} tabIndex={-1} inert={left ? '' : undefined} initial={arrives ? { rotateY: LIFTED } : false} animate={{ rotateY: away ? LIFTED : 0 }} transition={TURN}
    style={{ zIndex: z, transformOrigin: 'left center', backfaceVisibility: 'hidden' }}
    className={`tone-${tab} absolute inset-0 bg-white outline-none ${left ? 'pointer-events-none' : ''}`}>
    <div className="gutter scroll-thin h-full overflow-y-auto overflow-x-hidden">{children}</div>
    <motion.div initial={{ opacity: arrives ? 0.5 : 0 }} animate={{ opacity: away ? 0.5 : left ? 0.25 : 0 }} transition={TURN}
      aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-r from-ink via-ink/40 to-ink/70" />
  </motion.main>
);

const Note = ({ note, onDismiss }) => (
  <>
    {note.name && <Swatch name={note.name} className="h-9 w-7" />}
    <p className="min-w-0 flex-1 text-[0.9375rem] leading-snug [overflow-wrap:anywhere]">{note.message}</p>
    <button type="button" aria-label="Dismiss" onClick={() => onDismiss(note.id)} className="btn btn-quiet btn-icon -my-2.5 -mr-3 shrink-0">
      <X className="h-4 w-4" />
    </button>
  </>
);

const Notifications = ({ notes, unread, onOpen, onDismiss }) => {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (e.key === 'Escape' || (e.type === 'pointerdown' && !box.current.contains(e.target))) setOpen(false); };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', away);
    return () => { window.removeEventListener('pointerdown', away); window.removeEventListener('keydown', away); };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button type="button" aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'} aria-expanded={open}
        onClick={() => { setOpen(v => !v); onOpen(); }} className="btn btn-icon btn-quiet bg-white">
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute right-0.5 top-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-tone px-1 text-xs font-bold text-tone-on">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.18, ease: EASE_OUT }} style={{ transformOrigin: 'calc(100% - 22px) -8px' }}
            className="absolute right-0 top-12 w-[min(21rem,calc(100vw-2rem))] rounded-xl bg-white p-2 text-ink shadow-lifted">
            {notes.length === 0
              ? <p className="px-3 py-5 text-ink-soft">Nothing yet. You'll hear here when a document is ready.</p>
              : <ul className="max-h-80 overflow-y-auto">
                  {notes.map(n => <li key={n.id} className="flex items-start gap-3 rounded-lg px-3 py-3"><Note note={n} onDismiss={onDismiss} /></li>)}
                </ul>}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default function Dashboard({ tab, docId }) {
  const navigate = useNavigate();
  const [documents, setDocuments]       = useState([]);
  const [isLoadingDocs, setLoadingDocs] = useState(true);
  const [docsError, setDocsError]       = useState('');
  const [notifications, setNotifs]      = useState([]);  // history, shown under the bell
  const [toasts, setToasts]             = useState([]);  // the same, but gone after 6 s
  const [unread, setUnread]             = useState(0);
  const [canSeeOps, setCanSeeOps]       = useState(null);  // null until the server has said
  const [quizDoc, setQuizDoc]           = useState(null);  // picked with "Make a quiz" on a document
  const endpaper = useRef(null);

  const leaves = usePile(tab, (from) => ORDER.indexOf(tab) > ORDER.indexOf(from), TURN.duration);
  useEffect(() => { endpaper.current?.swirl({ at: [0.5, 0.25 + 0.1 * ORDER.indexOf(tab)], r: 0.55, turn: 1.7 }); }, [tab]);

  const goTo = useCallback((id) => navigate(id === 'documents' ? '/dashboard' : `/dashboard/${id}`), [navigate]);

  const openDocument = useCallback((id) => navigate(id ? `/dashboard/documents/${id}` : '/dashboard'), [navigate]);

  // The skeleton shows only before the first load; later refreshes keep the shelf in place.
  const fetchDocuments = useCallback(async () => {
    try {
      setDocuments(await apiJson('/documents/'));
      setDocsError('');
    } catch (err) {
      setDocsError(describe(err));
    } finally { setLoadingDocs(false); }
  }, []);

  useEffect(() => { fetchDocuments(); }, [fetchDocuments]);

  // Admins only. The server checks this too; here it just decides whether to show the tab.
  useEffect(() => {
    apiJson('/auth/me').then(me => setCanSeeOps(me.permissions.includes('ops:read'))).catch(() => setCanSeeOps(false));
  }, []);
  const sections = canSeeOps ? [...SECTIONS, OPS] : SECTIONS;

  // Backstop for a missed push: keep checking while anything is still being processed.
  const isProcessing = documents.some(d => d.status === 'pending' || d.status === 'processing');
  useEffect(() => {
    if (!isProcessing) return;
    const timer = setInterval(fetchDocuments, 5000);
    return () => clearInterval(timer);
  }, [isProcessing, fetchDocuments]);

  const dismissToast = useCallback((id) => setToasts(p => p.filter(n => n.id !== id)), []);
  const dismissNotif = (id) => setNotifs(p => p.filter(n => n.id !== id));

  const addNotif = useCallback((message, name) => {
    const notif = { id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, message, name };
    setNotifs(p => [notif, ...p].slice(0, 50));
    setToasts(p => [...p, notif]);
    setUnread(u => u + 1);
    setTimeout(() => dismissToast(notif.id), 6000);
  }, [dismissToast]);

  useNotifications(useCallback((data) => {
    if (data.type !== 'document.ready' && data.type !== 'document.failed') return;
    const name = data.filename ?? `Document ${data.document_id}`;
    addNotif(data.type === 'document.failed' ? `${name} couldn't be read. ${data.detail ?? ''}` : `${name} is ready to study.`, data.filename);
    fetchDocuments();
  }, [addNotif, fetchDocuments]));

  const email = getUserEmail();
  const section = [...SECTIONS, OPS].find(s => s.id === tab);
  useEffect(() => { document.title = `${section?.label ?? 'Documents'}, DocuBrain`; }, [section]);
  if (!section || (tab === 'ops' && canSeeOps === false)) return <Navigate to="/dashboard" replace />;

  return (
    <div className={`tone-${tab} fixed inset-0 flex flex-col overflow-hidden bg-white md:flex-row`}>
      <a href="#page" className="btn sr-only !absolute left-4 top-4 z-50 focus:not-sr-only">Skip to the page</a>

      {/* The inside of the cover, with the index tabs */}
      <aside className="relative isolate z-10 flex h-16 shrink-0 items-center justify-between px-3 md:h-full md:w-60 md:flex-col md:items-stretch md:px-0">
        <Marble ref={endpaper} seed="DocuBrain endpaper" palette={section.palette} pattern="gelgit" drops={46} className="absolute inset-0 -z-10 h-full w-full" />
        <div className="label px-6 py-2 md:mx-5 md:mt-6 md:py-5 md:text-center">
          <span className="font-display text-lg font-bold tracking-tight md:text-2xl">DocuBrain</span>
        </div>

        <nav aria-label="Sections" className="z-0 hidden flex-1 flex-col gap-1.5 overflow-hidden pt-10 md:flex">
          {sections.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" onClick={() => goTo(id)} aria-current={tab === id ? 'page' : undefined} className={`tone-${id} index-tab isolate`}>
              <Icon className="h-5 w-5 shrink-0" /><span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="label label-sm flex items-center gap-1 px-2 py-1 md:mx-5 md:mb-6 md:px-3 md:py-2">
          <span title={email} className="hidden min-w-0 flex-1 truncate text-sm font-semibold md:block">{email}</span>
          <button type="button" onClick={logout} aria-label="Sign out" title="Sign out" className="btn btn-quiet btn-icon relative z-10 shrink-0"><LogOut className="h-5 w-5" /></button>
        </div>
      </aside>

      <div className="relative isolate min-h-0 flex-1" style={{ perspective: 2200, perspectiveOrigin: '30% 50%' }}>
        <div className="absolute right-4 top-4 z-[999] md:right-8 md:top-8">
          <Notifications notes={notifications} unread={unread} onOpen={() => setUnread(0)} onDismiss={dismissNotif} />
        </div>

        {leaves.map(leaf => (
          <Leaf key={leaf.id} leaf={leaf}>
            {leaf.value === 'documents' && <DocumentList documents={documents} openId={leaf.left ? null : docId} onOpen={openDocument} isLoading={isLoadingDocs} loadError={docsError} onChange={fetchDocuments}
              onAsk={() => goTo('chat')} onQuiz={(id) => { setQuizDoc(id); goTo('quizzes'); }} />}
            {leaf.value === 'chat'      && <ChatInterface documents={documents} />}
            {leaf.value === 'quizzes'   && <Quizzes documents={documents} startWith={quizDoc} />}
            {leaf.value === 'analytics' && <Analytics />}
            {leaf.value === 'progress'  && <Progress documents={documents} />}
            {leaf.value === 'ops' && canSeeOps && <AiOps />}
          </Leaf>
        ))}
      </div>

      {/* Phones: the index sits along the bottom edge */}
      <nav aria-label="Sections" className="z-10 flex shrink-0 border-t border-line bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        {sections.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" onClick={() => goTo(id)} aria-current={tab === id ? 'page' : undefined}
            className={`tone-${id} group flex min-h-[60px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-semibold text-ink-soft aria-[current]:text-ink`}>
            <span className="grid h-7 w-12 place-items-center rounded-full transition-colors duration-200 group-aria-[current]:bg-tone group-aria-[current]:text-tone-on"><Icon className="h-5 w-5" /></span>
            {label}
          </button>
        ))}
      </nav>

      <ol aria-live="polite" className="pointer-events-none fixed bottom-20 right-4 z-40 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-3 md:bottom-6 md:right-6">
        <AnimatePresence mode="popLayout">
          {toasts.slice(-3).map(n => (
            <motion.li key={n.id} layout="position" initial={{ opacity: 0, x: 60 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 60 }}
              transition={{ type: 'spring', duration: 0.5, bounce: 0.12 }}
              className="pointer-events-auto flex items-start gap-3 rounded-xl bg-white px-4 py-3.5 shadow-lifted">
              <Note note={n} onDismiss={dismissToast} />
            </motion.li>
          ))}
        </AnimatePresence>
      </ol>
    </div>
  );
}
