import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, ChevronLeft, ChevronRight, Download, GraduationCap, MessagesSquare, Minus, Plus, ScrollText, Trash2, X } from 'lucide-react';
import { bookTitle, isReady } from './lib';
import { InkBead, Problem } from './ui';
import Marble from './Marble';
import { Board } from './Notebook';
import PdfPage from './PdfPage';
import { usePdf } from './pdf';

const BAR = 64;
const ZOOMS = [0.6, 0.8, 1, 1.25, 1.5, 2];

const useWindowSize = () => {
  const [size, setSize] = useState(() => [window.innerWidth, window.innerHeight]);
  useEffect(() => {
    const read = () => setSize([window.innerWidth, window.innerHeight]);
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
  return size;
};

/**
 * One leaf of the book: a page on the front and, in a spread, the next page on its back.
 * Depth is real (translateZ), so leaves that turn at the same time pass each other correctly.
 */
const BookLeaf = ({ pdf, front, back, blank, turned, depth, spread, width, height }) => {
  const el = useRef(null);
  const was = useRef(turned);
  useEffect(() => {
    if (was.current === turned) return;
    was.current = turned;
    // A page lifting off the pile falls into its own shadow for a moment.
    for (const shade of el.current.querySelectorAll('.leaf-shade')) shade.animate({ opacity: [0, 0.22, 0] }, { duration: 800, easing: 'ease-in-out' });
  }, [turned]);
  const face = (number) => !blank && number <= pdf.numPages && <PdfPage pdf={pdf} number={number} width={width} height={height} />;
  return (
    <div ref={el} className="book-leaf" inert={turned && !spread ? '' : undefined}
      style={{ transform: `translateZ(${depth}px) rotateY(${turned ? (spread ? -180 : -115) : 0}deg)` }}>
      <div className="leaf-face leaf-front" inert={turned ? '' : undefined}>{face(front)}<i className="leaf-shade" /></div>
      {spread && <div className="leaf-face leaf-back" inert={turned ? undefined : ''}>{face(back)}<i className="leaf-shade" /></div>}
    </div>
  );
};

/** The notebook itself: flies off the shelf, opens on the real pages, and flies back. */
const Book = ({ doc, pdf, ratio = 0.75, phase, page, spread, space, turn, shelf }) => {
  const [vw, vh] = space;
  const across = spread ? 2 : 1;
  const height = Math.round(Math.min(vh - BAR * 2 - 36, (vw - (vw < 700 ? 28 : 120)) / across / ratio));
  const width = Math.round(height * ratio);
  const open = phase === 'open';
  const turned = spread ? Math.floor(page / 2) : page - 1;
  const leaves = pdf ? (spread ? Math.floor(pdf.numPages / 2) + 1 : pdf.numPages) : 0;

  const home = [Math.round((vw - width) / 2 + (open && spread ? width / 2 : 0)), Math.round((vh - height) / 2)];
  const transform = phase === 'shelf'
    ? shelf ? `translate(${shelf.left}px, ${shelf.top}px) scale(${shelf.width / width})` : `translate(${home[0]}px, ${home[1] + 50}px) scale(0.94)`
    : `translate(${home[0]}px, ${home[1]}px) scale(1)`;

  // A tap on a page turns it. Selecting text doesn't, and a swipe goes the way of the finger.
  const from = useRef(null);
  const release = (e) => {
    const start = from.current;
    from.current = null;
    if (!start || !open || !window.getSelection().isCollapsed) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (e.pointerType !== 'mouse' && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) turn(dx < 0 ? 1 : -1);
    else if (Math.hypot(dx, dy) < 6) {
      const box = e.currentTarget.getBoundingClientRect();
      turn(e.clientX > (spread ? box.left : box.left + box.width / 2) ? 1 : -1);
    }
  };

  return (
    <div className={`open-book ${phase}`} style={{ width, height, transform, opacity: phase === 'shelf' && !shelf ? 0 : 1, touchAction: 'pan-y pinch-zoom' }}
      onPointerDown={e => { from.current = { x: e.clientX, y: e.clientY }; }} onPointerUp={release} onPointerCancel={() => { from.current = null; }}>
      {/* The back board, and the front one swinging open */}
      <div className="absolute -inset-y-2 -right-2 left-0 overflow-hidden rounded-r-xl shadow-lifted" style={{ transform: 'translateZ(-6px)' }}><Marble seed={doc.filename} className="h-full w-full" /></div>
      <div className="absolute inset-0 bg-white" style={{ transform: 'translateZ(-5px)' }} />

      {/* Leaves further off are blank paper: they only show for a moment, when pages are flicked through */}
      {pdf && phase !== 'desk' && Array.from({ length: leaves }, (_, i) => i).filter(i => Math.abs(i - turned) <= 7).map(i => (
        <BookLeaf key={i} pdf={pdf} front={spread ? i * 2 + 1 : i + 1} back={i * 2 + 2} blank={Math.abs(i - turned) > 2} turned={open && i < turned} spread={spread} width={width} height={height}
          depth={(open && i < turned ? i - turned + 1 : Math.min(0, turned - i)) * 0.5} />
      ))}

      <div className="front-board" style={{ transform: `translateZ(${open ? -6 : 4}px) rotateY(${open ? (spread ? -180 : -115) : 0}deg)` }}>
        <div className="leaf-face -inset-y-2 -right-2 left-0"><Board name={doc.filename} status={doc.status === 'failed' ? 'failed' : 'ready'} /></div>
        {spread && <div className="leaf-face leaf-back -inset-y-2 -right-2 left-0 overflow-hidden rounded-l-xl shadow-lifted"><Marble seed={doc.filename} className="h-full w-full" /></div>}
      </div>
    </div>
  );
};

/** Every page in one long column, drawn as it comes near. */
const Scroll = ({ pdf, ratio, page, onPage, zoom, space }) => {
  const box = useRef(null);
  const width = Math.round(Math.min(space[0] - 50, 900) * zoom);
  const height = Math.round(width / ratio);
  const step = height + 20;
  const [near, setNear] = useState(page);
  const shown = useRef(null);
  const lastStep = useRef(step);

  // Zooming keeps the line you were on. A page chosen outside (arrows, page number) is brought to the top.
  useLayoutEffect(() => {
    const el = box.current;
    if (step !== lastStep.current) el.scrollTop *= step / lastStep.current;
    lastStep.current = step;
    if (page === shown.current) return;
    shown.current = page;
    el.scrollTop = (page - 1) * step;
    setNear(page);
  }, [page, step]);

  const onScroll = () => {
    const now = Math.min(pdf.numPages, Math.floor((box.current.scrollTop + step / 2) / step) + 1);
    if (now === shown.current) return;
    shown.current = now;
    setNear(now);
    onPage(now);
  };

  return (
    <div ref={box} onScroll={onScroll} tabIndex={0} aria-label="Pages" className="reader-scroll scroll-thin">
      <div className="relative mx-auto" style={{ width, height: pdf.numPages * step }}>
        {Array.from({ length: 5 }, (_, i) => near - 2 + i).filter(n => n >= 1 && n <= pdf.numPages).map(n => (
          <div key={n} className="absolute inset-x-0 bg-white shadow-paper" style={{ top: (n - 1) * step, height }}><PdfPage pdf={pdf} number={n} width={width} height={height} /></div>
        ))}
      </div>
    </div>
  );
};

const Tool = ({ label, icon: Icon, children, className = '', ...rest }) => (
  <button type="button" aria-label={label} title={label} className={`btn btn-dark ${children ? '' : 'btn-icon'} ${className}`} {...rest}><Icon className="h-5 w-5" />{children}</button>
);

export default function Reader({ doc, closing, onClose, onAsk, onQuiz, onDelete }) {
  const dialog = useRef(null);
  const { pdf, ratio, file, error, retry } = usePdf(doc.id);
  const [phase, setPhase] = useState('shelf');   // shelf, desk (closed, in the middle), open
  const [view, setView]   = useState('book');
  const [zoom, setZoom]   = useState(1);
  const [page, setPage]   = useState(1);
  const [typed, setTyped] = useState(null);      // the page number while it is being edited
  const space = useWindowSize();
  const count = pdf?.numPages ?? 0;
  const spread = space[0] >= 900 && (ratio ?? 0.75) < 1 && count !== 1;

  // Where this notebook stands on the shelf: it comes from there and goes back there.
  const place = () => document.querySelector(`[data-book="${doc.id}"]`)?.getBoundingClientRect();
  const [shelf, setShelf] = useState(place);

  useEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    // On the way out it leaves the modal layer, so the page underneath works again at once.
    if (!closing) return;
    const d = dialog.current;
    d.close();
    d.inert = true;
    d.setAttribute('open', '');
  }, [closing]);

  useEffect(() => {
    if (closing) { setShelf(place()); setPhase('shelf'); return; }
    // Two frames, so the browser has painted it on the shelf before it sets off.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setPhase(p => p === 'shelf' ? 'desk' : p)); });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `place` only reads the page
  }, [closing]);

  // Open once the file is here, but let the notebook land first.
  const landed = phase !== 'shelf';
  useEffect(() => {
    if (!pdf || closing || !landed) return;
    const timer = setTimeout(() => setPhase('open'), 420);
    return () => clearTimeout(timer);
  }, [pdf, closing, landed]);

  const goTo = useCallback((n) => setPage(Math.min(Math.max(1, n), count || 1)), [count]);
  const turn = useCallback((step) => {
    if (view === 'scroll' || !spread) return setPage(p => Math.min(Math.max(1, p + step), count || 1));
    // In a spread, pages 2 and 3 are read together; page 1 faces the endpaper.
    setPage(p => { const next = Math.floor(p / 2) + step; return next < 0 || next > Math.floor(count / 2) ? p : Math.max(1, next * 2); });
  }, [view, spread, count]);

  useEffect(() => {
    if (closing) return;
    const press = (e) => {
      if (e.target.closest('input') || e.ctrlKey || e.metaKey || e.altKey) return;
      const move = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 }[e.key];
      if (move) { e.preventDefault(); turn(move); }
      else if (e.key === 'Home') goTo(1);
      else if (e.key === 'End') goTo(count);
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [turn, goTo, count, closing]);

  const download = () => {
    const url = URL.createObjectURL(file);
    Object.assign(document.createElement('a'), { href: url, download: doc.filename }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const left = Math.floor(page / 2) * 2;
  const range = view === 'book' && spread && left >= 2 && left < count ? `${left} and ${left + 1}` : String(view === 'book' && spread && left >= 2 ? left : page);
  const atStart = view === 'book' && spread ? left === 0 : page === 1;
  const atEnd = view === 'book' && spread ? left / 2 >= Math.floor(count / 2) : page === count;
  const scrolling = view === 'scroll' && !closing;

  return createPortal(
    <dialog ref={dialog} aria-label={bookTitle(doc.filename)} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={`tone-documents reader ${closing ? 'pointer-events-none' : ''}`} data-phase={closing ? 'shelf' : phase}>
      <div className="reader-desk" />

      <div className="reader-stage" style={{ opacity: scrolling ? 0 : 1, visibility: scrolling ? 'hidden' : 'visible' }}>
        <Book doc={doc} pdf={pdf} ratio={ratio} phase={phase} page={page} spread={spread} space={space} turn={turn} shelf={shelf} />
      </div>
      {scrolling && pdf && <Scroll pdf={pdf} ratio={ratio} page={page} onPage={setPage} zoom={zoom} space={space} />}

      <header className="reader-bar top-0">
        <Tool label="Close" icon={X} onClick={onClose} />
        <h2 className="min-w-0 flex-1 truncate text-lg">{bookTitle(doc.filename)}</h2>
        {isReady(doc) && <>
          <Tool label="Ask a question" icon={MessagesSquare} onClick={onAsk}><span className="hidden lg:inline">Ask a question</span></Tool>
          <Tool label="Make a quiz" icon={GraduationCap} onClick={onQuiz}><span className="hidden lg:inline">Make a quiz</span></Tool>
        </>}
        <Tool label="Download" icon={Download} disabled={!file} onClick={download} className="max-sm:hidden" />
        <Tool label="Delete" icon={Trash2} onClick={onDelete} />
      </header>

      {!pdf && !closing && (
        <div className="reader-note">
          {error ? <Problem onRetry={retry}>{error}</Problem> : <p className="flex items-center gap-3 font-semibold text-white"><InkBead className="h-9 w-9" palette="cobalt" /> Opening</p>}
        </div>
      )}

      {pdf && (
        <footer className="reader-bar bottom-0 !grid grid-cols-[1fr_auto_1fr]">
          <Tool label={view === 'book' ? 'Scroll through the pages' : 'Read as a book'} icon={view === 'book' ? ScrollText : BookOpen} onClick={() => setView(v => v === 'book' ? 'scroll' : 'book')} className="justify-self-end">
            <span className="hidden sm:inline">{view === 'book' ? 'Scroll' : 'Book'}</span>
          </Tool>
          <span className="flex items-center">
            <Tool label="Previous page" icon={ChevronLeft} disabled={atStart} onClick={() => turn(-1)} />
            <form className="flex items-center gap-2 whitespace-nowrap" onSubmit={e => { e.preventDefault(); goTo(Number(typed) || page); setTyped(null); }}>
              <input aria-label="Page number" inputMode="numeric" value={typed ?? range} onFocus={e => { setTyped(String(page)); requestAnimationFrame(() => e.target.select()); }}
                onChange={e => setTyped(e.target.value.replace(/\D/g, ''))} onBlur={() => setTyped(null)} className="reader-page" style={{ width: `${Math.max(3, range.length) + 2}ch` }} />
              <span>of {count}</span>
            </form>
            <Tool label="Next page" icon={ChevronRight} disabled={atEnd} onClick={() => turn(1)} />
          </span>
          <span className={`flex items-center transition-opacity duration-200 ${view === 'scroll' ? '' : 'pointer-events-none opacity-0'}`} inert={view === 'scroll' ? undefined : ''}>
            <Tool label="Smaller" icon={Minus} disabled={zoom === ZOOMS[0]} onClick={() => setZoom(z => ZOOMS[ZOOMS.indexOf(z) - 1])} />
            <Tool label="Larger" icon={Plus} disabled={zoom === ZOOMS.at(-1)} onClick={() => setZoom(z => ZOOMS[ZOOMS.indexOf(z) + 1])} />
          </span>
        </footer>
      )}
    </dialog>, document.body);
}
