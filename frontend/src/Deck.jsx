import { useEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useReducedMotion, useTransform } from 'framer-motion';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { usePile } from './lib';

const AWAY = -620;
const SPRING = { type: 'spring', duration: 0.55, bounce: 0.16 };

const UNDER = { x: 0, y: 14, scale: 0.955 };
const THROWN = { x: AWAY, y: 0, scale: 1 };

const Face = ({ back, hidden, children }) => (
  <span aria-hidden={hidden} style={{ backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden', transform: back ? 'rotateY(180deg)' : undefined }}
    className={`absolute inset-0 flex flex-col overflow-y-auto rounded-2xl p-7 shadow-paper md:p-9 ${back ? 'bg-tone text-tone-on' : 'bg-white text-ink'}`}>
    <span className={`m-auto text-center text-balance [overflow-wrap:anywhere] ${back ? 'text-lg font-medium leading-relaxed' : 'font-display text-xl font-semibold leading-snug md:text-2xl'}`}>{children}</span>
  </span>
);

/** Going on, the top card is thrown to the left and the next rises from the pile. Going back, it is thrown in again. */
const Card = ({ card: { value: item, z, left, away, arrives, id }, first, last, go, flipped, flip }) => {
  const x = useMotionValue(0);
  const rotate = useTransform(x, [AWAY, 0, -AWAY], [-15, 0, 15]);
  const still = useReducedMotion();
  const dragged = useRef(false);  // the end of a swipe also arrives as a tap
  return (
    <motion.div initial={arrives ? THROWN : id > 0 && UNDER} animate={left ? { ...(away ? THROWN : UNDER), opacity: away ? 0 : 1 } : { x: 0, y: 0, scale: 1, opacity: 1 }}
      transition={{ ...SPRING, opacity: { delay: 0.12, duration: 0.2 } }} inert={left ? '' : undefined}
      style={{ x, rotate, zIndex: z, perspective: 1300, touchAction: 'pan-y' }}
      drag={left ? false : 'x'} dragConstraints={{ left: 0, right: 0 }} dragElastic={{ left: last ? 0.12 : 1, right: first ? 0.12 : 1 }} dragMomentum={false}
      onPointerDown={() => { dragged.current = false; }} onDragStart={() => { dragged.current = true; }}
      onDragEnd={(_, { offset, velocity }) => {
        if (offset.x < -120 || velocity.x < -500) go(1);
        else if (offset.x > 120 || velocity.x > 500) go(-1);
      }}
      onTap={() => { if (!dragged.current) flip(); }} className="absolute inset-0 cursor-grab active:cursor-grabbing">
      <motion.div className="relative h-full" style={{ transformStyle: 'preserve-3d' }} initial={false} animate={{ rotateY: flipped ? 180 : 0 }}
        transition={still ? { duration: 0 } : { type: 'spring', duration: 0.7, bounce: 0.18 }}>
        <Face hidden={flipped}>{item.content_front}</Face>
        <Face back hidden={!flipped}>{item.content_back}</Face>
      </motion.div>
    </motion.div>
  );
};

/** A pile of flashcards. Swipe or use the arrows to move, tap or press space to turn one over. */
export default function Deck({ items, keys = false, onEnd }) {
  const [index, setIndex] = useState(0);
  const [flippedId, setFlippedId] = useState(null);  // a turned card stays turned while it leaves
  const pile = usePile(items[index], (from) => index > items.indexOf(from), SPRING.duration);
  const top = pile[pile.length - 1].id;
  const flipped = flippedId === top;
  const last = index === items.length - 1;

  const go = (step) => {
    const next = index + step;
    if (next < 0 || next >= items.length) return;
    setIndex(next);
  };
  const flip = () => setFlippedId(flipped ? null : top);

  useEffect(() => {
    if (!keys) return;
    const press = (e) => {
      if (e.target.closest('button, input, select, textarea, dialog')) return;
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === ' ') { e.preventDefault(); flip(); }
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  });

  return (
    <div className="mx-auto w-full max-w-xl select-none">
      <div className="relative h-[270px] w-full md:h-[360px]">
        {[2, 1].filter(n => index + n < items.length).map(n => (
          <div key={n} aria-hidden="true" className="absolute inset-0 rounded-2xl bg-white shadow-paper" style={{ transform: `translateY(${n * 14}px) scale(${1 - n * 0.045})`, filter: `brightness(${1 - n * 0.035})` }} />
        ))}
        <div className="absolute inset-0 isolate">
          {pile.map(card => <Card key={card.id} card={card} first={index === 0} last={last} go={go} flipped={flippedId === card.id} flip={flip} />)}
        </div>
      </div>
      <div className="mt-12 flex items-center justify-center gap-3">
        <button type="button" onClick={() => go(-1)} disabled={index === 0} aria-label="Previous card" className="btn btn-line btn-icon"><ChevronLeft className="h-5 w-5" /></button>
        <button type="button" onClick={flip} className="btn btn-line min-w-[9.5rem]">{flipped ? 'Hide answer' : 'Show answer'}</button>
        <button type="button" onClick={() => go(1)} disabled={last} aria-label="Next card" className="btn btn-line btn-icon"><ChevronRight className="h-5 w-5" /></button>
      </div>
      <p className="mt-4 text-center tabular-nums" aria-live="polite">Card {index + 1} of {items.length}</p>
      {last && onEnd}
    </div>
  );
}
