import { useState, useEffect, useMemo } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, Check, ChevronRight, X } from 'lucide-react';
import { apiJson, describe } from './api';
import { bookTitle, EASE_OUT, isReady, plural, shortDate, useRemote } from './lib';
import { Count, InkBead, PageHead, Problem, Refresh } from './ui';
import { recipe, seededRandom } from './marble/recipes';
import Deck from './Deck';
import Marble from './Marble';
import { Swatch } from './Notebook';

const OPTION_LETTERS = ['A', 'B', 'C', 'D'];
const quizTitle = (q) => q.quiz_type === 'flashcard' ? plural(q.item_count, 'flashcard') : plural(q.item_count, 'question');

/** A sheet made of the visitor's own answers: a drop of colour for each right one, clear water for each wrong one. */
const resultSheet = ({ breakdown }) => {
  const rand = seededRandom(breakdown.map(r => `${r.item_id}${r.your_answer}`).join());
  const rounds = Math.ceil(26 / breakdown.length);
  const n = rounds * breakdown.length;
  const steps = Array.from({ length: n }, (_, i) => ({
    drop: true, x: ((i * 0.618 + rand() * 0.12) % 1) - 0.5, y: ((i * 0.381 + rand() * 0.2) % 1) - 0.5,
    r: Math.sqrt(1.25 / n / Math.PI) * (0.85 + rand() * 0.4),
    ink: breakdown[i % breakdown.length].is_correct ? [1, 2, 4, 5, 6][i % 5] : 0,
  }));
  return { palette: 'marigold', steps: [...steps, ...recipe('result', { pattern: 'gelgit', drops: 0 }).steps] };
};

const QuizResult = ({ result, items, onFinish }) => {
  const sheet = useMemo(() => resultSheet(result), [result]);
  const optionText = (i, answer) => answer == null ? 'Skipped' : `${OPTION_LETTERS[answer]}. ${items[i]?.options?.[answer] ?? ''}`;
  return (
    <div className="mx-auto max-w-3xl">
      <div className="relative isolate grid min-h-[340px] place-items-center overflow-hidden rounded-xl p-8">
        <Marble sheet={sheet} state="pour" drift={0.7} play className="absolute inset-0 -z-10 h-full w-full" />
        <div data-dry className="label px-12 py-8 text-center">
          <p className="font-display text-6xl font-bold tracking-tight"><Count value={result.score_pct} format={v => `${Math.round(v)}%`} /></p>
          <p className="mt-2 text-lg">{result.score} of {result.total} correct</p>
        </div>
      </div>
      <p className="mt-3 text-sm text-ink-soft">Each right answer dropped colour into this sheet. Each wrong one left clear water.</p>

      <h2 className="mt-12 text-2xl">Your answers</h2>
      <ol className="mt-4 divide-y divide-line">
        {result.breakdown.map((r, i) => (
          <li key={r.item_id} className="flex gap-4 py-5">
            <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full text-white ${r.is_correct ? 'bg-good' : 'bg-bad'}`}>
              {r.is_correct ? <Check className="h-4 w-4" strokeWidth={3} /> : <X className="h-4 w-4" strokeWidth={3} />}
              <span className="sr-only">{r.is_correct ? 'Right' : 'Wrong'}</span>
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="font-semibold">{r.question}</p>
              {!r.is_correct && <p className="text-bad">You chose {optionText(i, r.your_answer)}</p>}
              {!r.is_correct && <p className="font-semibold text-good">Correct answer: {optionText(i, r.correct_answer)}</p>}
              {r.explanation && <p className="max-w-[68ch] text-ink-soft">{r.explanation}</p>}
            </div>
          </li>
        ))}
      </ol>
      <button type="button" onClick={onFinish} className="btn mt-6">Back to quizzes</button>
    </div>
  );
};

const MCQQuiz = ({ quiz, onFinish }) => {
  const { items } = quiz;
  const [{ current, forward, moved }, setPlace] = useState({ current: 0 });
  const [answers, setAnswers] = useState({});
  const [result, setResult]   = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState('');

  if (result) return <QuizResult result={result} items={items} onFinish={onFinish} />;

  const item = items[current];
  const selected = answers[item.id];
  const answered = Object.keys(answers).length;
  const go = (to) => setPlace({ current: to, forward: to > current, moved: true });

  const submit = async () => {
    setLoading(true);
    setError('');
    try {
      setResult(await apiJson(`/quiz/${quiz.id}/attempt`, { method: 'POST', json: { answers: items.map(it => answers[it.id] ?? null) } }));
    } catch (e) {
      setError(describe(e));
    } finally {
      setLoading(false);
    }
  };

  const choose = (e, i) => {
    // The ink spreads from the pointer; from the letter when a key was pressed.
    const box = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--x', e.detail ? `${e.clientX - box.left}px` : '32px');
    e.currentTarget.style.setProperty('--y', e.detail ? `${e.clientY - box.top}px` : '50%');
    setAnswers(p => ({ ...p, [item.id]: i }));
  };

  return (
    <div className="mx-auto max-w-2xl">
      <ol className="flex flex-wrap gap-2" aria-label="Questions">
        {items.map((it, i) => (
          <li key={it.id}>
            <button type="button" onClick={() => go(i)} aria-label={`Question ${i + 1}${answers[it.id] != null ? ', answered' : ''}`} aria-current={i === current ? 'step' : undefined}
              className={`grid h-9 w-9 place-items-center rounded-full text-sm font-bold tabular-nums transition-colors duration-200 aria-[current]:ring-2 aria-[current]:ring-ink aria-[current]:ring-offset-2 ${answers[it.id] != null ? 'bg-tone text-tone-on' : 'bg-wash text-ink-soft'}`}>{i + 1}</button>
          </li>
        ))}
      </ol>

      <div className="relative mt-9">
        <motion.fieldset key={item.id} initial={!!moved && { opacity: 0, x: forward ? 48 : -48 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.32, ease: EASE_OUT }} className="w-full">
          <legend className="font-display text-[1.625rem] font-semibold leading-snug text-pretty">{item.content_front}</legend>
          <div role="group" aria-label="Answers" className="mt-7 space-y-3">
            {(item.options ?? []).map((text, i) => (
              <button key={i} type="button" aria-pressed={selected === i} onClick={e => choose(e, i)}
                className="ink-fill relative isolate flex min-h-[60px] w-full items-center gap-4 overflow-hidden rounded-xl bg-tone-wash px-5 py-3.5 text-left font-semibold text-ink transition-transform duration-150 ease-out active:scale-[0.985]">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white text-sm font-bold">{OPTION_LETTERS[i]}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
              </button>
            ))}
          </div>
        </motion.fieldset>
      </div>

      <Problem className="mt-6">{error}</Problem>
      <div className="mt-8 flex items-center gap-3">
        <button type="button" onClick={() => go(current - 1)} disabled={current === 0} className="btn btn-line">Back</button>
        {current < items.length - 1
          ? <button type="button" onClick={() => go(current + 1)} disabled={selected == null} className="btn">Next question</button>
          : <button type="button" onClick={submit} disabled={loading || answered < items.length} className="btn">{loading ? 'Marking your answers' : 'See my score'}</button>}
        <p className="ml-auto tabular-nums text-ink-soft">{answered} of {items.length} answered</p>
      </div>
    </div>
  );
};

/** "Make 5 questions from Biology notes" */
const GenerateForm = ({ documents, startWith, onGenerated }) => {
  const readyDocs = documents.filter(isReady);
  const [docId, setDocId]     = useState(startWith ?? '');
  const [type, setType]       = useState('quiz');
  const [count, setCount]     = useState(5);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState('');
  const chosen = readyDocs.find(d => d.id === Number(docId));

  const handleGenerate = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      onGenerated(await apiJson('/quiz/generate', {
        method: 'POST',
        json: { document_id: Number(docId), quiz_type: type, count: Number(count) },
      }));
    } catch (err) {
      setError(describe(err));
      setLoading(false);
    }
  };

  if (!readyDocs.length) return (
    <p className="max-w-[52ch] text-lg text-ink-soft">Quizzes are written from your documents. Add a PDF, and once it has been read you can make one here.</p>
  );

  const blank = 'ml-2 h-14 rounded-lg bg-white px-3 font-display text-[1.375rem] font-semibold text-ink md:text-[1.625rem]';
  return (
    <form onSubmit={handleGenerate} className="rounded-xl bg-tone p-6 text-tone-on md:p-9" style={{ '--focus': '#171a3d' }}>
      <fieldset disabled={loading} className="flex min-w-0 flex-wrap items-center gap-y-3 font-display text-[1.375rem] font-semibold leading-relaxed md:text-[1.75rem]">
        <span>Make</span>
        <input aria-label="How many, from 3 to 30" type="number" required min="3" max="30" value={count} onChange={e => setCount(e.target.value)} className={`${blank} w-20`} />
        <select aria-label="Type" value={type} onChange={e => setType(e.target.value)} className={blank}>
          <option value="quiz">questions</option>
          <option value="flashcard">flashcards</option>
        </select>
        <span className="ml-2">from</span>
        <select aria-label="Document" required value={docId} onChange={e => setDocId(e.target.value)} className={`${blank} min-w-0 max-w-full flex-1 basis-52 truncate md:min-w-[16rem]`}>
          <option value="">choose a document</option>
          {readyDocs.map(d => <option key={d.id} value={d.id}>{bookTitle(d.filename)}</option>)}
        </select>
      </fieldset>
      <Problem className="mt-5">{error}</Problem>
      <div className="mt-7 flex min-h-[48px] items-center gap-4">
        {loading
          ? <p role="status" className="flex items-center gap-4 font-semibold"><InkBead className="h-12 w-12" palette="indigo" /> Reading {bookTitle(chosen?.filename ?? '')} and writing {type === 'quiz' ? 'questions' : 'cards'}. This takes 10 to 20 seconds.</p>
          : <button type="submit" className="btn">{type === 'quiz' ? 'Make the quiz' : 'Make the cards'}</button>}
      </div>
    </form>
  );
};

export default function Quizzes({ documents, startWith }) {
  const { data: quizList, error: listError, reload } = useRemote('/quiz');
  const [activeQuiz, setActiveQuiz]   = useState(null);
  const [loadingQuiz, setLoadingQuiz] = useState(null);  // id of the quiz being opened
  const [finishing, setFinishing]     = useState(false);
  const [error, setError]             = useState('');

  useEffect(() => { document.getElementById('page')?.firstChild.scrollTo(0, 0); }, [activeQuiz]);

  const openQuiz = async (id) => {
    if (loadingQuiz) return;
    setLoadingQuiz(id);
    setError('');
    try { setActiveQuiz(await apiJson(`/quiz/${id}`)); }
    catch (err) { setError(describe(err)); }
    finally { setLoadingQuiz(null); }
  };

  const close = () => { setActiveQuiz(null); setError(''); reload(); };

  const finishReview = async () => {
    setFinishing(true);
    setError('');
    try {
      await apiJson(`/quiz/${activeQuiz.id}/attempt`, { method: 'POST', json: { answers: [] } });
      close();
    } catch (err) { setError(describe(err)); }
    finally { setFinishing(false); }
  };

  const docName = (id) => documents.find(d => d.id === id)?.filename ?? `Document ${id}`;

  if (activeQuiz) return (
    <div className="mx-auto max-w-6xl px-5 pb-20 pt-6 md:px-12 md:pt-8">
      <div className="mb-10 flex min-h-[44px] items-center gap-4 pr-14">
        <button type="button" onClick={close} aria-label="Back to all quizzes" className="btn btn-quiet btn-icon -ml-3"><ArrowLeft className="h-5 w-5" /></button>
        <Swatch name={docName(activeQuiz.document_id)} className="h-9 w-7" />
        <h1 className="min-w-0 truncate text-xl !leading-normal">{bookTitle(docName(activeQuiz.document_id))}</h1>
      </div>
      <Problem className="mb-6">{error}</Problem>
      {activeQuiz.quiz_type === 'flashcard'
        ? <div className="overflow-hidden rounded-xl bg-tone px-5 py-10 md:py-14"><div className="tone-documents"><Deck items={activeQuiz.items} keys onEnd={
            <div className="mt-6 text-center"><button type="button" onClick={finishReview} disabled={finishing} className="btn">{finishing ? 'Saving' : 'Finish review'}</button></div>} /></div></div>
        : <MCQQuiz quiz={activeQuiz} onFinish={close} />}
    </div>
  );

  return (
    <div className="mx-auto max-w-6xl px-5 pb-16 pt-6 md:px-12 md:pt-8">
      <PageHead title="Quizzes"><Refresh onClick={reload} /></PageHead>
      <GenerateForm key={startWith} documents={documents} startWith={startWith} onGenerated={setActiveQuiz} />
      <Problem className="mt-5" onRetry={listError ? reload : undefined}>{error || listError}</Problem>

      {!quizList ? !listError && (
        <div className="mt-12 space-y-3" aria-label="Loading quizzes">{[0, 1, 2].map(i => <div key={i} className="skeleton h-[72px]" />)}</div>
      ) : quizList.length > 0 && (
        <>
          <h2 className="mt-12 text-2xl">Made so far</h2>
          <ul className="mt-3 divide-y divide-line">
            {quizList.map(q => (
              <li key={q.id}>
                <button type="button" onClick={() => openQuiz(q.id)} aria-busy={loadingQuiz === q.id}
                  className="group flex min-h-[76px] w-full items-center gap-5 rounded-lg py-3 text-left">
                  <Swatch name={docName(q.document_id)} className="h-12 w-9 transition-transform duration-300 ease-out group-hover:-rotate-6 group-hover:scale-110" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-display text-lg font-semibold">{bookTitle(docName(q.document_id))}</span>
                    <span className="block text-ink-soft">{quizTitle(q)}, made {shortDate(q.created_at)}</span>
                  </span>
                  {loadingQuiz === q.id ? <InkBead className="h-7 w-7" palette="marigold" />
                    : <ChevronRight className="h-5 w-5 shrink-0 text-ink-faint transition-transform duration-300 ease-out group-hover:translate-x-1 group-hover:text-ink" />}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
