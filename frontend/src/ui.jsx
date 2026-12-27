import { useEffect, useRef } from 'react';
import { animate, useReducedMotion } from 'framer-motion';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { EASE_OUT } from './lib';
import Marble from './Marble';

export const PageHead = ({ title, children }) => (
  <header className="mb-8 flex min-h-[44px] flex-wrap items-center justify-between gap-x-6 gap-y-3 pr-14">
    <h1 className="text-[2.5rem] md:text-[3.25rem]">{title}</h1>
    {children && <div className="flex items-center gap-2">{children}</div>}
  </header>
);

export const Refresh = ({ onClick }) => (
  <button type="button" onClick={onClick} aria-label="Refresh" className="btn btn-quiet btn-icon group">
    <RefreshCw className="h-5 w-5 transition-transform duration-500 ease-out group-active:rotate-180" />
  </button>
);

export const Problem = ({ children, onRetry, className = '' }) => !children ? null : (
  <div role="alert" className={`flex items-start gap-3 rounded-lg bg-bad-wash px-4 py-3 text-bad ${className}`}>
    <CircleAlert className="mt-0.5 h-5 w-5 shrink-0" />
    <p className="flex-1">{children}</p>
    {onRetry && <button type="button" onClick={onRetry} className="font-semibold underline underline-offset-4">Try again</button>}
  </div>
);

/** A small round bath of ink, turning while something is being worked out. */
export const InkBead = ({ className = 'h-9 w-9', palette }) => {
  const marble = useRef(null);
  useEffect(() => {
    const turn = () => {
      marble.current?.swirl({ r: 0.7, turn: 5, time: 1.9 });
      marble.current?.drip([0.25 + Math.random() * 0.5, 0.25 + Math.random() * 0.5], undefined, 0.2);
    };
    turn();
    const timer = setInterval(turn, 1300);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className={`block shrink-0 overflow-hidden rounded-full ${className}`}>
      <Marble ref={marble} seed="bead" palette={palette} pattern="curl" drops={16} drift={1} className="h-full w-full" />
    </span>
  );
};

const whole = (v) => Math.round(v).toLocaleString();

/** A number that runs up to its value the first time it is shown, and between values after that. */
export const Count = ({ value, format = whole }) => {
  const el = useRef(null);
  const shown = useRef(0);
  const still = useReducedMotion();
  const print = useRef(format);
  useEffect(() => { print.current = format; }, [format]);
  useEffect(() => {
    const show = (v) => { shown.current = v; if (el.current) el.current.textContent = print.current(v); };
    if (still) return show(value);
    const run = animate(shown.current, value, { duration: 0.9, ease: EASE_OUT, onUpdate: show });
    return () => run.stop();
  }, [value, still]);
  return <><span ref={el} aria-hidden="true">{format(0)}</span><span className="sr-only">{format(value)}</span></>;
};

/** A question the user has to answer before something is deleted. */
export const Confirm = ({ title, body, action, onYes, onClose }) => {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    // Unmounted only after it has faded out.
    <dialog ref={ref} onClose={() => setTimeout(onClose, 220)} onClick={(e) => { if (e.target === ref.current) ref.current.close(); }} className="sheet">
      <div className="p-7">
        <h2 className="text-2xl">{title}</h2>
        <p className="mt-3 text-ink-soft">{body}</p>
        <div className="mt-7 flex flex-wrap justify-end gap-3">
          <button type="button" autoFocus onClick={() => ref.current.close()} className="btn btn-line">Keep it</button>
          <button type="button" onClick={() => { onYes(); ref.current.close(); }} className="btn bg-bad hover:!bg-[#8c1812]">{action}</button>
        </div>
      </div>
    </dialog>
  );
};
