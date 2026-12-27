import { useState, useRef, useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { FileUp } from 'lucide-react';
import { apiJson, describe } from './api';
import { bookTitle, plural, shortDate } from './lib';
import { Confirm, PageHead, Problem } from './ui';
import Marble from './Marble';
import { Notebook } from './Notebook';
import Reader from './Reader';
import { loadPdfJs } from './pdf';

const MAX_BYTES = 20 * 1024 * 1024;

const CLOSING_MS = 660;  // the flight back to the shelf, see .open-book

const STATUS = { pending: 'Waiting to be read', processing: 'Being read', failed: "Couldn't be read" };

let poured = false;  // made in front of the visitor once per visit, not on every return to this page

/** The bath a new PDF is dropped into. */
const Tray = ({ uploading, onFile }) => {
  const [over, setOver] = useState(false);
  const input = useRef(null);
  const bath = useRef(null);
  const [fresh] = useState(!poured);
  useEffect(() => { poured = true; }, []);

  useEffect(() => {
    if (!uploading) return;
    const stir = () => {
      bath.current?.swirl({ r: 0.75, turn: 2.6, time: 2.2 });
      bath.current?.drip([0.15 + Math.random() * 0.7, 0.2 + Math.random() * 0.6], undefined, 0.1);
    };
    stir();
    const timer = setInterval(stir, 1500);
    return () => clearInterval(timer);
  }, [uploading]);

  const drop = (e) => {
    e.preventDefault();
    setOver(false);
    if (uploading) return;
    const box = e.currentTarget.getBoundingClientRect();
    const at = [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    [0.16, 0.12, 0.08, 0.045].forEach((r, i) => setTimeout(() => bath.current?.drip(at, 1 + i, r), i * 130));
    onFile(e.dataTransfer.files?.[0]);
  };

  return (
    <section aria-label="Upload" onDragOver={e => { e.preventDefault(); setOver(true); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }} onDrop={drop}
      className="relative isolate flex min-h-[250px] items-center justify-center overflow-hidden rounded-xl p-6">
      <Marble ref={bath} seed="tray" palette="cobalt" pattern="curl" state={fresh ? 'pour' : 'still'} drops={44} drift={1} play className="absolute inset-0 -z-10 h-full w-full" />
      <input ref={input} type="file" accept=".pdf" className="hidden" id="pdf"
        // Cleared so picking the same file again (after an error) still fires a change.
        onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
      <div data-dry className={`label px-9 py-7 text-center transition-transform duration-300 ease-out ${over ? 'scale-[1.06]' : ''}`}>
        <p className="font-display text-xl font-semibold" aria-live="polite">
          {uploading ? <>Uploading {bookTitle(uploading)}</> : over ? 'Let go to add it' : 'Drop a PDF in the ink'}
        </p>
        <p className="mt-1 text-ink-soft">PDF only, up to 20 MB</p>
        <button type="button" disabled={!!uploading} onClick={() => input.current.click()} className="btn relative z-10 mt-4"><FileUp className="h-5 w-5" /> Choose a file</button>
      </div>
    </section>
  );
};

export default function DocumentList({ documents, openId, onOpen, isLoading, loadError, onChange, onAsk, onQuiz }) {
  const [uploading, setUploading] = useState('');   // the file's name
  const [error, setError]         = useState('');
  const [reading, setReading]     = useState(null); // { doc, key, closing }: stays until the book is back on the shelf
  const [toDelete, setToDelete]   = useState(null);
  const [deleting, setDeleting]   = useState(null);

  const uploadFile = async (file) => {
    if (!file) return;
    // Windows sometimes reports no type for a PDF, so go by the extension as well.
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) { setError(`${file.name} isn't a PDF. Save it as a PDF and try again.`); return; }
    if (file.size > MAX_BYTES) { setError(`${file.name} is over the 20 MB limit.`); return; }
    setError('');
    setUploading(file.name);
    try {
      const body = new FormData();
      body.append('file', file);
      await apiJson('/upload/', { method: 'POST', body });
      onChange();
    } catch (err) {
      setError(describe(err));
    } finally {
      setUploading('');
    }
  };

  const remove = async (doc) => {
    setError('');
    setDeleting(doc.id);
    try {
      await apiJson(`/documents/${doc.id}`, { method: 'DELETE' });
      await onChange();
    } catch (err) {
      setError(describe(err));
    } finally { setDeleting(null); }
  };

  const openDoc = documents.find(d => d.id === openId);
  if (openDoc && (reading?.closing || reading?.doc !== openDoc)) {
    // A new key each time it is opened: it may be opened again while still flying back.
    const same = reading && !reading.closing && reading.doc.id === openDoc.id;
    setReading({ doc: openDoc, key: same ? reading.key : (reading?.key ?? 0) + 1, closing: false });
  } else if (!openDoc && reading && !reading.closing) setReading({ ...reading, closing: true });

  useEffect(() => {
    if (!reading?.closing) return;
    const timer = setTimeout(() => setReading(null), CLOSING_MS);
    return () => clearTimeout(timer);
  }, [reading]);

  // An address of a document that isn't there (any more) leads to the shelf.
  const gone = openId && !isLoading && !loadError && !openDoc;
  useEffect(() => { if (gone) onOpen(null); }, [gone, onOpen]);

  return (
    <div className="mx-auto max-w-6xl px-5 pb-16 pt-6 md:px-12 md:pt-8">
      <PageHead title="Documents" />
      <Tray uploading={uploading} onFile={uploadFile} />
      <Problem className="mt-4">{error}</Problem>
      <Problem className="mt-4" onRetry={onChange}>{loadError}</Problem>

      {isLoading ? (
        <div className="mt-10 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-8 gap-y-10 md:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]" aria-label="Loading documents">
          {[0, 1, 2, 3].map(i => <div key={i} className="skeleton aspect-[3/4]" />)}
        </div>
      ) : documents.length === 0 ? !loadError && (
        <p className="mt-10 max-w-[52ch] text-lg text-ink-soft">
          Your shelf is empty. Add lecture notes, a chapter or a paper, and it gets a notebook here with a marbled cover of its own.
        </p>
      ) : (
        <>
          <h2 className="mt-12 text-2xl">{plural(documents.length, 'notebook')}</h2>
          <ul className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-8 gap-y-10 md:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]">
            <AnimatePresence initial={false} mode="popLayout">
              {documents.map(doc => (
                <motion.li key={doc.id} layout="position" initial={{ opacity: 0, y: -36, rotate: -3 }} animate={{ opacity: deleting === doc.id ? 0.4 : 1, y: 0, rotate: 0 }}
                  exit={{ opacity: 0, scale: 0.9 }} transition={{ type: 'spring', duration: 0.6, bounce: 0.18 }}>
                  <button type="button" disabled={deleting === doc.id} title={doc.filename} aria-label={`Open ${doc.filename}`}
                    onClick={() => onOpen(doc.id)} onPointerEnter={() => { loadPdfJs().catch(() => {}); }} data-book={doc.id}
                    className="book-lift block w-full rounded-l-[4px] rounded-r-xl text-left">
                    <Notebook name={doc.filename} status={doc.status} className={reading?.doc.id === doc.id ? 'invisible' : ''} />
                  </button>
                  <p className={`mt-3 text-sm ${doc.status === 'failed' ? 'font-semibold text-bad' : 'text-ink-soft'}`}>
                    {STATUS[doc.status] ?? `Added ${shortDate(doc.upload_date)}`}
                  </p>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        </>
      )}

      {reading && <Reader key={reading.key} doc={reading.doc} closing={reading.closing} onClose={() => onOpen(null)}
        onAsk={onAsk} onQuiz={() => onQuiz(reading.doc.id)} onDelete={() => { onOpen(null); setToDelete(reading.doc); }} />}
      {toDelete && <Confirm title={`Delete ${bookTitle(toDelete.filename)}?`} body="Its quizzes and scores are deleted too. This can't be undone."
        action="Delete document" onYes={() => remove(toDelete)} onClose={() => setToDelete(null)} />}
    </div>
  );
}
