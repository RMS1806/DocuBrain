import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useAnimate } from 'framer-motion';
import { login, register, describe } from './api';
import { Problem } from './ui';
import Marble from './Marble';
import Tour from './Tour';

const OPEN = { duration: 1.15, ease: [0.6, 0, 0.16, 1] };

/* Labels are slid across the bath: on from the right and off to the left, or the other way going back. */
const paper = {
  enter: (forward) => ({ x: forward ? '70vw' : '-70vw', rotate: forward ? 7 : -7 }),
  rest:  { x: 0, rotate: 0, transition: { type: 'spring', duration: 0.9, bounce: 0.14 } },
  exit:  (forward) => ({ x: forward ? '-75vw' : '75vw', rotate: forward ? -8 : 8, transition: { duration: 0.5, ease: [0.5, 0, 0.75, 0.4] } }),
};

const Pitch = () => (
  <div className="label px-7 py-10 text-center md:px-16 md:py-14">
    <h1 className="mx-auto max-w-[15ch] text-[2.375rem] font-bold md:text-[4rem]">Study your PDFs by asking them questions</h1>
    <p className="mx-auto mt-5 max-w-[46ch] text-pretty text-lg text-ink-soft md:text-xl">
      DocuBrain reads your notes, chapters and papers. It answers from them, names the file it used, and turns them into quizzes and flashcards.
    </p>
    <div className="relative z-10 mt-8 flex flex-wrap justify-center gap-3">
      <Link to="/register" className="btn min-h-[52px] px-7 text-lg">Create an account</Link>
      <Link to="/login" className="btn btn-line min-h-[52px] px-7 text-lg">Sign in</Link>
    </div>
  </div>
);

const AccountForm = ({ isNew, onBusy }) => {
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [error, setError]       = useState('');
  const [loading, setLoading]   = useState(false);
  const [card, move] = useAnimate();
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    onBusy();
    try {
      await (isNew ? register : login)(email, password);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(describe(err));
      setLoading(false);
      move(card.current, { x: [0, -9, 7, -4, 2, 0] }, { duration: 0.42 });
    }
  };

  return (
    <div ref={card} className="label mx-auto w-full max-w-[27rem] px-8 py-10 md:px-11 md:py-12">
      <h1 className="text-center text-[2.25rem] font-bold">{isNew ? 'Create an account' : 'Sign in'}</h1>
      <form onSubmit={handleSubmit} className="relative z-10 mt-7 space-y-5">
        <div>
          <label htmlFor="email" className="mb-1.5 block font-semibold">Email</label>
          <input id="email" type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" className="field" />
        </div>
        <div>
          <label htmlFor="password" className="mb-1.5 block font-semibold">Password</label>
          <input id="password" type="password" required maxLength={128} minLength={isNew ? 8 : undefined} value={password} onChange={e => setPassword(e.target.value)}
            aria-describedby={isNew ? 'password-rule' : undefined} autoComplete={isNew ? 'new-password' : 'current-password'} className="field" />
          {isNew && <p id="password-rule" className="mt-1.5 text-sm text-ink-soft">At least 8 characters</p>}
        </div>
        <Problem>{error}</Problem>
        <button type="submit" disabled={loading} className="btn min-h-[52px] w-full text-lg">
          {loading ? 'Opening your notebook' : isNew ? 'Create account' : 'Sign in'}
        </button>
      </form>
      <p className="relative z-10 mt-6 text-center text-ink-soft">
        {isNew ? 'Already have an account? ' : 'New here? '}
        <Link to={isNew ? '/login' : '/register'} className="link">{isNew ? 'Sign in' : 'Create an account'}</Link>
      </p>
    </div>
  );
};

const ORDER = ['home', 'login', 'register'];

/** The front cover. Signing in opens it on the app; signing out shuts it again. */
export default function Public({ view }) {
  const bath = useRef(null);
  const [step, setStep] = useState({ view, forward: true });
  if (step.view !== view) setStep({ view, forward: ORDER.indexOf(view) > ORDER.indexOf(step.view) });

  useEffect(() => {
    window.scrollTo(0, 0);
    document.title = view === 'home' ? 'DocuBrain: study your PDFs by asking them questions' : `${view === 'login' ? 'Sign in' : 'Create an account'}, DocuBrain`;
  }, [view]);

  const turned = useRef(view);
  useEffect(() => {
    if (turned.current === view) return;
    turned.current = view;
    bath.current?.swirl({ r: 0.8, turn: step.forward ? 1.5 : -1.5, time: 1.5 });
  }, [view, step.forward]);

  return (
    <motion.div initial={{ rotateY: -92 }} animate={{ rotateY: 0 }} exit={{ rotateY: -92 }} transition={OPEN}
      style={{ transformOrigin: 'left center', transformPerspective: 2400, backfaceVisibility: 'hidden' }}
      className={view === 'home' ? '' : 'fixed inset-0 z-50 overflow-y-auto overflow-x-hidden'}>
      <section className="relative isolate flex min-h-dvh flex-col overflow-hidden">
        <Marble ref={bath} seed="DocuBrain 16" palette="house" pattern="gelgit" drops={46} state="pour" drift={1} play className="absolute inset-0 -z-10 h-full w-full" />
        <div aria-hidden="true" className="absolute inset-y-0 left-0 -z-10 w-5 bg-ink shadow-[3px_0_12px_rgb(23_26_61/.45)] md:w-16" />

        <header className="flex items-center p-5 pl-10 md:p-8 md:pl-24">
          <Link to="/" data-dry className="label label-sm px-6 py-2.5 font-display text-xl font-bold tracking-tight">DocuBrain</Link>
        </header>

        <div className="grid flex-1 items-center px-4 pb-10 pl-9 md:px-16 md:pb-24 md:pl-32 [&>*]:col-start-1 [&>*]:row-start-1">
          <AnimatePresence initial={false} custom={step.forward}>
            <motion.div key={view} data-dry custom={step.forward} variants={paper} initial="enter" animate="rest" exit="exit" className={view === 'home' ? 'mx-auto max-w-[54rem]' : 'mx-auto w-full max-w-[27rem]'}>
              {view === 'home' ? <Pitch /> : <AccountForm isNew={view === 'register'} onBusy={() => bath.current?.swirl({ r: 0.9, turn: 2.4, time: 2.6 })} />}
            </motion.div>
          </AnimatePresence>
        </div>
      </section>
      {view === 'home' && <Tour />}
    </motion.div>
  );
}
