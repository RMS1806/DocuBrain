import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, useMotionValue, useReducedMotion, useScroll, useSpring, useTransform } from 'framer-motion';
import Deck from './Deck';
import Marble from './Marble';
import { Notebook, Swatch } from './Notebook';

/* The sample chapter, cards and answer are written for this page. */
const PASSAGES = [
  { text: 'Photosynthesis takes place in chloroplasts, which fill the cells of a leaf.' },
  { text: 'Each chloroplast holds stacks of membranes, and those membranes are packed with chlorophyll.' },
  { text: 'Chlorophyll absorbs red and blue light strongly. It reflects most green light.', used: 0 },
  { text: 'Water is split in the light reactions, and oxygen leaves the leaf as a by-product.' },
  { text: 'The green light a leaf does not absorb is the light that reaches our eyes.', used: 1 },
  { text: 'The Calvin cycle uses the captured energy to build sugar from carbon dioxide.' },
  { text: 'In autumn chlorophyll breaks down, and the yellow pigments beneath it show.', used: 2 },
  { text: 'Stomata open by day to let carbon dioxide in, and the leaf loses water as they do.' },
];
const STEPS = [
  { title: 'Your PDF is cut into passages', text: 'Each one is stored with a description of what it means, so it can be found without the exact words.' },
  { title: 'A question finds the closest ones', text: 'Everything else is set aside. Only the passages that fit your question go any further.' },
  { title: 'The answer is written from those', text: 'It names the file it came from, so you can go back and read the original.' },
];

const STRIP = 58;

/** One passage: part of a page, then a loose strip, then either set aside or pulled into the answer. */
const Strip = ({ passage, i, p }) => {
  const used = passage.used !== undefined;
  const y0 = 84 + i * STRIP, y1 = 74 + i * (STRIP + 10), y2 = 396 + (passage.used ?? 0) * (STRIP + 10);
  const lean = [-1.6, 1.1, -0.7, 1.9, -1.2, 0.8, -1.8, 1.3][i];
  const y = useTransform(p, [0.08, 0.26, 0.62, 0.8], [y0, y1, y1, used ? y2 : y1 + 30]);
  const x = useTransform(p, [0.08, 0.26, 0.4, 0.52, 0.62, 0.8], [0, lean * 9, lean * 9, used ? -22 : lean * 14, used ? -22 : lean * 14, 0]);
  const rotate = useTransform(p, [0.08, 0.26, 0.62, 0.8], [0, lean, lean, 0]);
  const opacity = useTransform(p, [0.4, 0.5, 0.62, 0.72], used ? [1, 1, 1, 1] : [1, 0.35, 0.35, 0]);
  const dye = useTransform(p, [0.4 + (passage.used ?? 0) * 0.03, 0.5 + (passage.used ?? 0) * 0.03], [0, 1]);
  return (
    <motion.div style={{ y, x, rotate, opacity, height: STRIP }} className="absolute inset-x-0 top-0 flex items-center overflow-hidden bg-white px-6 text-[0.9375rem] leading-snug text-ink shadow-[0_1px_3px_rgb(23_26_61/.12)]">
      {used && <motion.span style={{ opacity: dye }} className="absolute inset-0 bg-[#2846cf]" />}
      <span className="relative">{passage.text}</span>
      {used && <motion.span aria-hidden="true" style={{ opacity: dye }} className="absolute inset-0 flex items-center px-6 text-white">{passage.text}</motion.span>}
    </motion.div>
  );
};

const Step = ({ step, i, p, still }) => {
  const from = [-1, 0.33, 0.62][i], to = [0.33, 0.62, 2][i];
  const opacity = useTransform(p, [from - 0.03, from + 0.03, to - 0.03, to + 0.03], [0, 1, 1, 0]);
  const y = useTransform(p, [from - 0.03, from + 0.03, to - 0.03, to + 0.03], [28, 0, 0, -28]);
  return (
    <motion.li style={still ? undefined : { opacity, y }} className={still ? 'mb-8' : 'absolute inset-x-0 top-0'}>
      <h2 className="text-[1.75rem] font-bold md:text-[3rem]">{step.title}</h2>
      <p className="mt-3 max-w-[40ch] text-lg md:mt-5 md:text-xl">{step.text}</p>
    </motion.li>
  );
};

const HowItAnswers = () => {
  const track = useRef(null);
  const still = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: track, offset: ['start start', 'end end'] });
  const smooth = useSpring(scrollYProgress, { stiffness: 140, damping: 32, restDelta: 0.0005 });
  const done = useMotionValue(1);
  const p = still ? done : smooth;
  const asked = useTransform(p, [0.33, 0.4], [0, 1]);
  const askedY = useTransform(p, [0.33, 0.4], [-26, 0]);
  const answered = useTransform(p, [0.74, 0.86], [0, 1]);
  const answeredY = useTransform(p, [0.74, 0.86], [24, 0]);
  const heading = useTransform(p, [0.26, 0.33], [1, 0]);

  return (
    <section ref={track} aria-label="How an answer is made" className={`bg-[#f9c645] text-ink ${still ? '' : 'h-[380vh]'}`}>
      <div className={`${still ? 'py-20' : 'sticky top-0 h-dvh'} mx-auto grid max-w-[78rem] content-center grid-cols-[minmax(0,1fr)] gap-6 overflow-hidden px-6 md:gap-10 md:px-12 lg:grid-cols-[minmax(0,1fr)_35rem] lg:items-center lg:gap-16`}>
        <ol className={`relative ${still ? '' : 'min-h-[10.5rem] lg:min-h-[15rem]'}`}>{STEPS.map((s, i) => <Step key={i} step={s} i={i} p={p} still={still} />)}</ol>
        <div className="relative mx-auto h-[calc(620px*var(--fit))] w-full max-w-[35rem] [--fit:.76] md:[--fit:1] max-md:[@media(max-height:720px)]:[--fit:.58]">
          <div className="absolute left-1/2 top-0 h-[620px] w-[calc(100%/var(--fit))] origin-top -translate-x-1/2 scale-[var(--fit)]">
            <motion.p style={{ opacity: heading }} className="absolute inset-x-0 top-0 flex h-[84px] items-center bg-white px-6 font-display text-xl font-semibold shadow-[0_1px_3px_rgb(23_26_61/.12)]">Why leaves are green</motion.p>
            {PASSAGES.map((passage, i) => <Strip key={i} passage={passage} i={i} p={p} />)}
            <motion.p style={{ opacity: asked, y: askedY }} className="absolute left-0 top-0 rounded-lg bg-ink px-5 py-3 font-display text-lg font-semibold text-white">Why do leaves look green?</motion.p>
            <motion.div style={{ opacity: answered, y: answeredY }} className="absolute inset-x-0 top-[84px]">
              <p className="text-xl leading-relaxed md:text-[1.375rem]">Chlorophyll soaks up red and blue light but reflects most of the green, so green is what reaches your eyes. In autumn it breaks down and the yellow pigments underneath show through.</p>
              <p className="mt-5 flex items-center gap-3 font-semibold"><Swatch name="Biology chapter 8.pdf" className="h-9 w-7" /> Biology chapter 8.pdf</p>
            </motion.div>
          </div>
        </div>
      </div>
    </section>
  );
};

const CARDS = [
  { id: 1, content_front: 'What does chlorophyll do with green light?', content_back: 'It reflects most of it. That is why a leaf looks green.' },
  { id: 2, content_front: 'Where in the cell does photosynthesis happen?', content_back: 'In the chloroplasts.' },
  { id: 3, content_front: 'Which gas leaves the leaf as a by-product?', content_back: 'Oxygen, released when water is split in the light reactions.' },
  { id: 4, content_front: 'What does the Calvin cycle build?', content_back: 'Sugar, from carbon dioxide and the energy captured from light.' },
];

const Flashcards = () => (
  <section className="flex min-h-dvh items-center overflow-hidden bg-[#b81f3f] px-6 py-20 text-white [--focus:#fff]">
    <div className="mx-auto grid w-full max-w-[78rem] grid-cols-[minmax(0,1fr)] items-center gap-14 md:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,36rem)] lg:gap-16">
      <div>
        <h2 className="max-w-[16ch] text-[2.25rem] font-bold md:text-[3.25rem]">Quizzes and flashcards from the same file</h2>
        <p className="mt-5 max-w-[42ch] text-lg md:text-xl">Pick a document and how many you want, from 3 to 30. Quizzes are marked for you, with the reason behind each answer. Try these: tap to turn a card, swipe for the next.</p>
      </div>
      <div className="tone-documents"><Deck items={CARDS} /></div>
    </div>
  </section>
);

const Covers = () => {
  const [name, setName] = useState('Organic chemistry');
  const file = `${name.trim() || 'Untitled'}.pdf`;
  return (
    <section className="flex min-h-dvh items-center overflow-hidden bg-white px-6 py-20">
      <div className="mx-auto grid w-full max-w-[78rem] grid-cols-[minmax(0,1fr)] items-center gap-14 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-16 md:px-6 lg:grid-cols-[25rem_minmax(0,1fr)] lg:gap-24">
        <div className="book-lift mx-auto w-full max-w-[17rem] md:max-w-none"><Notebook name={file} /></div>
        <div>
          <h2 className="max-w-[14ch] text-[2.25rem] font-bold md:text-[3.25rem]">Every file gets a cover of its own</h2>
          <p className="mt-5 max-w-[44ch] text-lg text-ink-soft md:text-xl">The marbling is worked out from the file name, so you can tell your documents apart at a glance wherever they turn up.</p>
          <label htmlFor="cover-name" className="mt-9 block font-semibold">Name a file and watch its cover change</label>
          <input id="cover-name" value={name} maxLength={48} autoComplete="off" onChange={e => setName(e.target.value)} className="field mt-2 max-w-[26rem] font-display text-xl font-semibold" />
          <p className="mt-6 flex items-center gap-3 font-semibold text-ink-soft"><Swatch name={file} className="h-9 w-7" /><span className="min-w-0 truncate">{file}, as an answer names it</span></p>
        </div>
      </div>
    </section>
  );
};

const Close = () => (
  <section className="relative isolate grid min-h-dvh place-items-center overflow-hidden px-6 py-20">
    <Marble seed="DocuBrain back cover" palette="house" pattern="curl" drops={46} state="pour" drift={1} play className="absolute inset-0 -z-10 h-full w-full" />
    <div data-dry className="label px-8 py-12 text-center md:px-20 md:py-16">
      <h2 className="mx-auto max-w-[14ch] text-[2.25rem] font-bold md:text-[3.25rem]">Bring the PDF you have to read next</h2>
      <Link to="/register" className="btn relative z-10 mt-8 min-h-[52px] px-7 text-lg">Create an account</Link>
    </div>
  </section>
);

export default function Tour() {
  return <><HowItAnswers /><Flashcards /><Covers /><Close /></>;
}
