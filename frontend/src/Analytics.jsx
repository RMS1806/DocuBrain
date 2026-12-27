import { useState } from 'react';
import { motion } from 'framer-motion';
import { bookTitle, EASE_OUT, plural, useRemote } from './lib';
import { Count, PageHead, Problem, Refresh } from './ui';
import Marble from './Marble';

// Weeks start Monday 00:00 UTC; in local time that is Sunday west of Greenwich.
const weekOf = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const pct = (v) => `${Math.round(v)}%`;

const WeeklyScores = ({ weeks }) => {
  const [active, setActive] = useState(null);
  const shown = weeks[active ?? weeks.length - 1];
  return (
    <figure>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 className="text-2xl">Average quiz score by week</h2>
        <p className="text-ink-soft" aria-live="polite"><strong className="text-ink">{pct(shown.avg_score_pct)}</strong> in the week of {weekOf(shown.week_start)}, {plural(shown.attempts, 'quiz', 'quizzes')}</p>
      </figcaption>
      <div className="relative mt-7 h-64 pl-12" onPointerLeave={() => setActive(null)}>
        {[100, 50, 0].map(v => (
          <div key={v} aria-hidden="true" className="absolute inset-x-0 flex -translate-y-1/2 items-center" style={{ top: `${100 - v}%` }}>
            <span className="w-12 text-sm tabular-nums text-ink-soft">{v}%</span><span className={`h-px flex-1 ${v ? 'bg-line' : 'bg-ink-faint'}`} />
          </div>
        ))}
        <ol className="relative flex h-full items-end">
          {weeks.map((w, i) => (
            <li key={w.week_start} className="flex h-full min-w-0 flex-1 justify-center">
              <button type="button" onPointerEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)} onClick={() => setActive(i)}
                aria-label={`Week of ${weekOf(w.week_start)}: ${pct(w.avg_score_pct)}, ${plural(w.attempts, 'quiz', 'quizzes')}`} className="flex h-full w-full items-end justify-center rounded">
                <motion.span initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 0.8, delay: 0.15 + (i / weeks.length) * 0.25, ease: EASE_OUT }}
                  style={{ height: `${Math.max(w.avg_score_pct, 1)}%`, transformOrigin: 'bottom' }}
                  className={`block w-[calc(100%-4px)] max-w-[56px] rounded-t transition-colors duration-150 ${active === null || active === i ? 'bg-tone' : 'bg-[#9fcfc8]'}`} />
              </button>
            </li>
          ))}
        </ol>
      </div>
      <ol aria-hidden="true" className="mt-2 flex pl-12 text-sm text-ink-soft">
        {weeks.map((w, i) => <li key={w.week_start} className={`min-w-0 flex-1 whitespace-nowrap text-center ${(weeks.length - 1 - i) % Math.ceil(weeks.length / 5) ? 'invisible' : ''}`}>{weekOf(w.week_start)}</li>)}
      </ol>
    </figure>
  );
};

/** Bars cut from each document's own paper. */
const MostStudied = ({ docs }) => {
  const max = docs[0].quiz_count;
  return (
    <section>
      <h2 className="text-2xl">Most studied</h2>
      <ol className="mt-6 space-y-6">
        {docs.map((d, i) => (
          <li key={d.document_id}>
            <p className="flex items-baseline justify-between gap-4"><span className="truncate font-semibold">{bookTitle(d.filename)}</span><span className="shrink-0 text-ink-soft">{plural(d.quiz_count, 'quiz', 'quizzes')}</span></p>
            <motion.div initial={{ clipPath: 'inset(0 100% 0 0 round 4px)' }} animate={{ clipPath: 'inset(0 0% 0 0 round 4px)' }} transition={{ duration: 0.9, delay: 0.2 + i * 0.06, ease: EASE_OUT }}
              className="mt-2 h-10" style={{ width: `${Math.max((d.quiz_count / max) * 100, 2)}%` }}>
              <Marble seed={d.filename} className="h-full w-full" />
            </motion.div>
          </li>
        ))}
      </ol>
    </section>
  );
};

export default function Analytics() {
  const { data, error, reload } = useRemote('/analytics/dashboard');
  return (
    <div className="mx-auto max-w-6xl px-5 pb-20 pt-6 md:px-12 md:pt-8">
      <PageHead title="Analytics"><Refresh onClick={reload} /></PageHead>
      <Problem onRetry={reload}>{error}</Problem>
      {!data ? !error && <div className="space-y-4" aria-label="Loading analytics"><div className="skeleton h-24" /><div className="skeleton h-72" /></div> : (
        <div className="space-y-16">
          <p className="max-w-[26ch] text-pretty font-display text-[1.75rem] font-semibold leading-snug md:text-[2.375rem]">
            You have <Tally n={data.documents_uploaded} one="document" />, <Tally n={data.quizzes_generated} one="quiz" many="quizzes" /> and <Tally n={data.chat_messages_sent} one="chat message" />.
          </p>
          {data.weekly_score_trend.length > 0
            ? <WeeklyScores weeks={data.weekly_score_trend} />
            : <p className="max-w-[52ch] text-lg text-ink-soft">Finish a quiz and your average score for each week is drawn here.</p>}
          {data.most_studied_documents.length > 0 && <MostStudied docs={data.most_studied_documents} />}
        </div>
      )}
    </div>
  );
}

const Tally = ({ n, one, many = `${one}s` }) => <span className="whitespace-nowrap text-tone-deep"><Count value={n} /> {n === 1 ? one : many}</span>;
