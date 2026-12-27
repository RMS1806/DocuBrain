import { useState, useEffect } from 'react';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { apiJson, describe } from './api';
import { useRemote } from './lib';
import { PageHead, Problem, Refresh } from './ui';

const RANGES = [{ hours: 1, label: '1 hour' }, { hours: 24, label: '24 hours' }, { hours: 168, label: '7 days' }];

const INCIDENT_TITLES = {
  availability:       'AI requests are failing',
  main_model_failing: 'Main model is failing',
  slow_answers:       'Answers are slower than normal',
  high_cost:          'Answers cost more than normal',
  search_degraded:    'Main search is down',
};

const ms = v => v == null ? 'None yet' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
const usd = v => v === 0 ? '$0' : v < 0.01 ? `$${v.toFixed(5)}` : `$${v.toFixed(2)}`;
const when = iso => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const Stat = ({ label, value, note, bad }) => (
  <div>
    <dt className="font-semibold text-ink-soft">{label}</dt>
    <dd>
      <span className={`mt-1 block font-display text-[1.75rem] font-semibold ${bad ? 'text-bad' : ''}`}>{value}</span>
      <span className="mt-1 block text-sm text-ink-soft">{note}</span>
    </dd>
  </div>
);

const Timeline = ({ points }) => {
  const [active, setActive] = useState(null);
  if (!points.length) return <p className="mt-4 text-ink-soft">No AI requests in this period.</p>;
  const max = Math.max(...points.map(p => p.requests));
  const p = points[active];
  return (
    <>
      <div className="mt-2 flex min-h-[28px] flex-wrap items-center justify-between gap-x-6 text-ink-soft">
        <p aria-live="polite">{p ? <><strong className="text-ink">{when(p.hour)}</strong>: {p.requests - p.errors} answered, {p.errors} failed</> : `Busiest hour: ${max}`}</p>
        <p className="flex items-center gap-4">
          <span className="flex items-center gap-2"><i className="h-3 w-3 rounded-sm bg-tone" /> Answered</span>
          <span className="flex items-center gap-2"><i className="h-3 w-3 rounded-sm bg-bad" /> Failed</span>
        </p>
      </div>
      <div className="scroll-thin mt-4 flex h-40 items-end gap-0.5 overflow-x-auto border-b border-ink-faint" role="img" onPointerLeave={() => setActive(null)}
        aria-label={`AI requests per hour, busiest hour ${max}. ${points.reduce((n, p) => n + p.errors, 0)} failed in total.`}>
        {points.map((p, i) => (
          <div key={p.hour} onPointerEnter={() => setActive(i)} className="flex h-full min-w-[6px] max-w-10 flex-1 items-end">
            <div className={`flex w-full flex-col justify-end gap-0.5 overflow-hidden rounded-t transition-opacity duration-150 ${active === null || active === i ? '' : 'opacity-45'}`} style={{ height: `${Math.max(4, (p.requests / max) * 100)}%` }}>
              {p.errors > 0 && <div className="min-h-[3px] bg-bad" style={{ height: `${(p.errors / p.requests) * 100}%` }} />}
              <div className="flex-1 bg-tone" />
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-sm text-ink-soft"><span>{when(points[0].hour)}</span><span>{when(points[points.length - 1].hour)}</span></div>
    </>
  );
};

const Incident = ({ incident: i, onResolve, busy }) => {
  const open = !i.resolved_at;
  const Icon = open ? TriangleAlert : CircleCheck;
  return (
    <li className={`flex flex-wrap items-start gap-4 py-6 md:flex-nowrap ${open ? '-mx-5 rounded-xl bg-bad-wash px-5' : ''}`}>
      <Icon className={`mt-0.5 h-6 w-6 shrink-0 ${open ? 'text-bad' : 'text-good'}`} />
      <div className="min-w-0 max-w-[68ch] flex-1 space-y-2">
        <h3 className="text-lg">{INCIDENT_TITLES[i.kind] ?? i.kind}</h3>
        <p className="text-sm text-ink-soft">{when(i.opened_at)}, {open ? `open, ${i.severity}` : `resolved ${when(i.resolved_at)}`}</p>
        <p>{i.summary}</p>
        {i.remediation && <p><strong>Done automatically:</strong> {i.remediation}</p>}
        {i.analysis && <p><strong>Likely cause{i.analysis_by === 'rules' ? '' : ' (written by AI, check it)'}:</strong> {i.analysis}</p>}
        <details className="text-sm text-ink-soft">
          <summary className="min-h-[32px] cursor-pointer font-semibold">Measurements</summary>
          <pre className="whitespace-pre-wrap break-words">{JSON.stringify(i.evidence, null, 2)}</pre>
        </details>
      </div>
      {open && <button type="button" onClick={() => onResolve(i.id)} disabled={busy} className="btn btn-line ml-auto">Resolve</button>}
    </li>
  );
};

export default function AiOps() {
  const [hours, setHours] = useState(24);
  const [busy, setBusy]   = useState(false);
  const { data, error, setError, reload } = useRemote(`/ops/overview?hours=${hours}`);

  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) reload(); }, 30_000);
    return () => clearInterval(timer);
  }, [reload]);

  const resolve = async (id) => {
    setBusy(true);
    try {
      await apiJson(`/ops/incidents/${id}/resolve`, { method: 'POST' });
      await reload();
    } catch (e) {
      setError(describe(e));
    } finally { setBusy(false); }
  };

  const openCount = data?.incidents.filter(i => !i.resolved_at).length ?? 0;

  return (
    <div className="mx-auto max-w-6xl px-5 pb-20 pt-6 md:px-12 md:pt-8">
      <PageHead title="AI Ops">
        <div className="flex rounded-lg bg-wash p-1" role="group" aria-label="Time range">
          {RANGES.map(r => (
            <button key={r.hours} type="button" onClick={() => setHours(r.hours)} aria-pressed={hours === r.hours}
              className="min-h-[40px] rounded-md px-3.5 font-semibold text-ink-soft transition-colors duration-150 aria-pressed:bg-white aria-pressed:text-ink aria-pressed:shadow-paper">{r.label}</button>
          ))}
        </div>
        <Refresh onClick={reload} />
      </PageHead>
      <Problem className="mb-6" onRetry={reload}>{error}</Problem>

      {!data ? !error && <div className="space-y-4" aria-label="Loading AI health"><div className="skeleton h-28" /><div className="skeleton h-48" /></div> : (
        <div className="space-y-14">
          <dl className="grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Answered" value={data.success_pct == null ? 'None yet' : `${data.success_pct}%`}
              bad={data.success_pct != null && data.success_pct < data.slo_target_pct}
              note={data.success_pct == null ? `Target ${data.slo_target_pct}%` : `Target ${data.slo_target_pct}%, ${data.error_budget_left_pct}% of error budget left`} />
            <Stat label="Time to first word" value={ms(data.ttft_p50)} note={data.ttft_p95 == null ? 'No answers to time' : `Slowest 5% take over ${ms(data.ttft_p95)}`} />
            <Stat label="Estimated cost" value={usd(data.cost_usd)}
              note={`${data.requests} requests, ${(data.input_tokens + data.output_tokens).toLocaleString()} tokens at paid prices`} />
            <Stat label="Saved by a backup" value={data.rerouted + data.degraded_searches}
              note={`${data.rerouted} by the backup model, ${data.degraded_searches} by keyword search`} />
          </dl>

          <section>
            <h2 className="text-2xl">Incidents <span className="font-sans text-base font-normal tracking-normal text-ink-soft">{openCount ? `${openCount} open` : 'None open'}</span></h2>
            {data.incidents.length === 0
              ? <p className="mt-3 text-ink-soft">Nothing detected so far. Problems are found and listed here automatically.</p>
              : <ul className="mt-2 divide-y divide-line">{data.incidents.map(i => <Incident key={i.id} incident={i} onResolve={resolve} busy={busy} />)}</ul>}
          </section>

          <section>
            <h2 className="text-2xl">AI requests per hour</h2>
            <Timeline points={data.timeline} />
          </section>

          <section>
            <h2 className="text-2xl">Models, in the order they are tried</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left tabular-nums">
                <thead className="text-sm text-ink-soft">
                  <tr>{['Model', 'State', 'Requests', 'First word', 'Cost'].map(h => <th key={h} className="py-2 pr-6 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {data.routing.map(r => {
                    const used = data.models.find(m => m.model === r.model);
                    const state = r.demoted_for ? 'Moved to last' : r.breaker === 'closed' ? 'Healthy' : 'Paused after failures';
                    const Icon = state === 'Healthy' ? CircleCheck : TriangleAlert;
                    return (
                      <tr key={r.model} className="border-t border-line">
                        <td className="whitespace-nowrap py-3.5 pr-6 font-semibold">{r.model}</td>
                        <td className={`whitespace-nowrap pr-6 font-semibold ${state === 'Healthy' ? 'text-good' : 'text-bad'}`}><Icon className="mr-2 inline h-4 w-4" />{state}</td>
                        <td className="pr-6">{used?.requests ?? 0}</td>
                        <td className="whitespace-nowrap pr-6">{ms(used?.ttft_p50)}</td>
                        <td>{usd(used?.cost_usd ?? 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {data.retrieval_p50 != null && <p className="mt-4 text-ink-soft">Search typically takes {ms(data.retrieval_p50)}, and {ms(data.retrieval_p95)} at the slow end.</p>}
          </section>
        </div>
      )}
    </div>
  );
}
