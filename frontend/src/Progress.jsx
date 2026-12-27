import { bookTitle, plural, shortDate, useRemote } from './lib';
import { Count, PageHead, Problem, Refresh } from './ui';
import { Swatch } from './Notebook';

const pct = (v) => `${Math.round(v)}%`;
const Mark = ({ children }) => <span className="whitespace-nowrap text-tone-deep">{children}</span>;

/** One drop for every question: full for right, empty for wrong. */
const Drops = ({ score, total }) => (
  <span aria-hidden="true" className="flex flex-wrap gap-1.5">
    {Array.from({ length: total }, (_, i) => (
      <i key={i} style={{ animationDelay: `${Math.min(i * 22, 300)}ms` }} className={`land h-3.5 w-3.5 rounded-full ${i < score ? 'bg-tone-deep' : 'shadow-[inset_0_0_0_1.5px_#9aa1c4]'}`} />
    ))}
  </span>
);

const Attempt = ({ a, name }) => {
  const review = a.quiz_type === 'flashcard' || a.score == null;
  return (
    <li className="grid grid-cols-[auto_1fr_auto] items-center gap-x-5 gap-y-3 py-5 md:grid-cols-[auto_minmax(0,1.1fr)_minmax(0,1fr)_5.5rem]">
      <Swatch name={name} className="h-12 w-9" />
      <div className="min-w-0">
        <p className="truncate font-display text-lg font-semibold">{bookTitle(name)}</p>
        <p className="text-ink-soft">{review ? 'Flashcard review' : 'Quiz'}, {shortDate(a.completed_at)}</p>
      </div>
      <div className="col-span-3 row-start-2 md:col-span-1 md:col-start-3 md:row-start-1">{!review && <Drops score={a.score} total={a.total} />}</div>
      {review
        ? <p className="col-start-3 row-start-1 text-right text-ink-soft md:col-start-4">Reviewed</p>
        : <p className="col-start-3 row-start-1 text-right md:col-start-4"><strong className="font-display text-xl">{pct(a.score_pct ?? 0)}</strong><span className="block text-sm tabular-nums text-ink-soft">{a.score} of {a.total}</span></p>}
    </li>
  );
};

export default function Progress({ documents }) {
  const { data, error, reload } = useRemote('/progress/stats');
  const docName = (id) => documents.find(d => d.id === id)?.filename ?? `Document ${id}`;
  return (
    <div className="mx-auto max-w-6xl px-5 pb-20 pt-6 md:px-12 md:pt-8">
      <PageHead title="Progress"><Refresh onClick={reload} /></PageHead>
      <Problem onRetry={reload}>{error}</Problem>
      {!data ? !error && <div className="space-y-4" aria-label="Loading progress"><div className="skeleton h-28" /><div className="skeleton h-20" /><div className="skeleton h-20" /></div>
        : !data.recent_attempts.length ? <p className="max-w-[52ch] text-lg text-ink-soft">Nothing marked yet. Take a quiz or go through a set of flashcards, and every attempt is kept here.</p> : (
          <>
            <p className="max-w-[30ch] text-pretty font-display text-[1.75rem] font-semibold leading-snug md:text-[2.375rem]">
              {data.average_score_pct != null && <>Your average is <Mark><Count value={data.average_score_pct} format={pct} /></Mark> and your best is <Mark><Count value={data.best_score_pct} format={pct} /></Mark>. </>}
              You've answered <Mark><Count value={data.total_questions_answered} /> {data.total_questions_answered === 1 ? 'question' : 'questions'}</Mark> and studied <Mark>{plural(data.documents_studied, 'document')}</Mark>.
            </p>
            <h2 className="mt-16 text-2xl">Latest attempts</h2>
            <ol className="mt-2 divide-y divide-line">{data.recent_attempts.map(a => <Attempt key={a.attempt_id} a={a} name={docName(a.document_id)} />)}</ol>
          </>
        )}
    </div>
  );
}
