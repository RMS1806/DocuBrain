import { useState, useEffect, useCallback } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Loader2, RefreshCw, Shuffle } from 'lucide-react';
import { apiJson } from './api';

const RANGES = [{ hours: 1, label: '1 hour' }, { hours: 24, label: '24 hours' }, { hours: 168, label: '7 days' }];

const INCIDENT_TITLES = {
  availability:       'AI requests are failing',
  main_model_failing: 'Main model is failing',
  slow_answers:       'Answers are slower than normal',
  high_cost:          'Answers cost more than normal',
  search_degraded:    'Main search is down',
};

const ms = v => v == null ? '–' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
const usd = v => v === 0 ? '$0' : v < 0.01 ? `$${v.toFixed(5)}` : `$${v.toFixed(2)}`;
const when = iso => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const Stat = ({ label, value, note, bad }) => (
  <div className="glass rounded-2xl p-5">
    <p className="text-xs font-bold text-terracotta-700">{label}</p>
    <p className={`text-2xl font-black mt-1.5 ${bad ? 'text-red-700' : 'text-terracotta-950'}`}>{value}</p>
    <p className="text-xs text-terracotta-600 mt-1 font-medium">{note}</p>
  </div>
);

const Timeline = ({ points }) => {
  if (!points.length) return <p className="text-terracotta-600 text-sm text-center py-8 font-semibold">No AI requests in this period</p>;
  const max = Math.max(...points.map(p => p.requests));
  return (
    <>
      <div className="flex items-end gap-1 h-28 overflow-x-auto" role="img"
        aria-label={`AI requests per hour, busiest hour ${max}. ${points.reduce((n, p) => n + p.errors, 0)} failed in total.`}>
        {points.map(p => (
          <div key={p.hour} title={`${when(p.hour)}: ${p.requests} requests, ${p.errors} failed`}
            className="flex-1 min-w-[6px] max-w-10 flex flex-col justify-end rounded-t overflow-hidden"
            style={{ height: `${Math.max(4, (p.requests / max) * 100)}%` }}>
            <div className="bg-red-600" style={{ height: `${(p.errors / p.requests) * 100}%` }} />
            <div className="bg-olive-500 flex-1" />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-xs text-terracotta-600 font-medium mt-2">
        <span>{when(points[0].hour)}</span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-olive-500" /> answered</span>
          <span className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-red-600" /> failed</span>
        </span>
        <span>{when(points[points.length - 1].hour)}</span>
      </div>
    </>
  );
};

const IncidentCard = ({ incident: i, onResolve, busy }) => {
  const open = !i.resolved_at;
  const Icon = open ? AlertTriangle : CheckCircle2;
  return (
    <li className={`rounded-xl border p-4 ${open ? 'bg-red-50/70 border-red-200' : 'bg-white/50 border-terracotta-100'}`}>
      <div className="flex items-start gap-3">
        <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${open ? 'text-red-700' : 'text-olive-600'}`} />
        <div className="flex-1 min-w-0 space-y-1.5">
          <p className="text-sm font-bold text-terracotta-950">{INCIDENT_TITLES[i.kind] ?? i.kind}</p>
          <p className="text-xs text-terracotta-700 font-medium">
            {when(i.opened_at)} · {open ? `open, ${i.severity}` : `resolved ${when(i.resolved_at)}`}
          </p>
          <p className="text-sm text-terracotta-900">{i.summary}</p>
          {i.remediation && (
            <p className="text-sm text-terracotta-900"><b>Done automatically:</b> {i.remediation}</p>
          )}
          {i.analysis && (
            <p className="text-sm text-terracotta-900">
              <b>Likely cause{i.analysis_by === 'rules' ? '' : ' (written by AI, check it)'}:</b> {i.analysis}
            </p>
          )}
          <details className="text-xs text-terracotta-700">
            <summary className="cursor-pointer font-semibold">Measurements</summary>
            <pre className="mt-1 whitespace-pre-wrap break-words">{JSON.stringify(i.evidence, null, 2)}</pre>
          </details>
        </div>
        {open && (
          <button onClick={() => onResolve(i.id)} disabled={busy}
            className="text-xs font-bold px-3 py-1.5 rounded-lg bg-white border border-terracotta-200 text-terracotta-800 hover:text-terracotta-950 disabled:opacity-50">
            Resolve
          </button>
        )}
      </div>
    </li>
  );
};

export default function AiOps() {
  const [hours, setHours] = useState(24);
  const [data, setData]   = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy]   = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiJson(`/ops/overview?hours=${hours}`));
      setError('');
    } catch (e) {
      setError(e instanceof TypeError ? "Can't reach the server." : e.message);
    }
  }, [hours]);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 30_000);
    return () => clearInterval(timer);
  }, [load]);

  const resolve = async (id) => {
    setBusy(true);
    try {
      await apiJson(`/ops/incidents/${id}/resolve`, { method: 'POST' });
      await load();
    } catch (e) {
      setError(e.message);
    } finally { setBusy(false); }
  };

  const openCount = data?.incidents.filter(i => !i.resolved_at).length ?? 0;

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-black text-terracotta-950">AI Ops</h2>
          <p className="text-terracotta-700 text-sm mt-0.5 font-medium">Health, speed and cost of the AI, across all users</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-xl glass p-1" role="group" aria-label="Time range">
            {RANGES.map(r => (
              <button key={r.hours} onClick={() => setHours(r.hours)} aria-pressed={hours === r.hours}
                className={`text-xs font-bold px-3 py-1.5 rounded-lg ${hours === r.hours ? 'bg-white text-terracotta-950 shadow-sm' : 'text-terracotta-700'}`}>
                {r.label}
              </button>
            ))}
          </div>
          <button aria-label="Refresh" onClick={load} className="p-2 rounded-xl glass glass-hover text-terracotta-600 hover:text-terracotta-900">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {error && <p role="alert" className="glass rounded-xl px-4 py-3 text-red-700 text-sm font-bold border border-red-200">{error}</p>}

      {!data && !error && (
        <div className="flex items-center justify-center h-64 gap-2">
          <Loader2 className="w-5 h-5 text-terracotta-500 animate-spin" />
          <span className="text-terracotta-700 text-sm font-semibold">Loading AI health…</span>
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="Answered" value={data.success_pct == null ? '–' : `${data.success_pct}%`}
              bad={data.success_pct != null && data.success_pct < data.slo_target_pct}
              note={data.success_pct == null ? `target ${data.slo_target_pct}%` : `target ${data.slo_target_pct}%, ${data.error_budget_left_pct}% of error budget left`} />
            <Stat label="Time to first word" value={ms(data.ttft_p50)} note={`slowest 5% take over ${ms(data.ttft_p95)}`} />
            <Stat label="Estimated cost" value={usd(data.cost_usd)}
              note={`${data.requests} requests, ${(data.input_tokens + data.output_tokens).toLocaleString()} tokens at paid prices`} />
            <Stat label="Saved by a backup" value={data.rerouted + data.degraded_searches}
              note={`${data.rerouted} by the backup model, ${data.degraded_searches} by keyword search`} />
          </div>

          <section className="glass rounded-2xl p-6">
            <div className="flex items-center gap-2 mb-4">
              <AlertTriangle className="w-4 h-4 text-terracotta-500" />
              <h3 className="text-sm font-bold text-terracotta-900">Incidents</h3>
              <span className="text-xs text-terracotta-600 ml-auto font-semibold">{openCount ? `${openCount} open` : 'none open'}</span>
            </div>
            {data.incidents.length === 0
              ? <p className="text-terracotta-600 text-sm font-medium">Nothing detected so far. Problems are found and listed here automatically.</p>
              : <ul className="space-y-3">{data.incidents.map(i => <IncidentCard key={i.id} incident={i} onResolve={resolve} busy={busy} />)}</ul>}
          </section>

          <section className="glass rounded-2xl p-6">
            <div className="flex items-center gap-2 mb-4">
              <Activity className="w-4 h-4 text-terracotta-500" />
              <h3 className="text-sm font-bold text-terracotta-900">AI requests per hour</h3>
            </div>
            <Timeline points={data.timeline} />
          </section>

          <section className="glass rounded-2xl p-6">
            <div className="flex items-center gap-2 mb-4">
              <Shuffle className="w-4 h-4 text-terracotta-500" />
              <h3 className="text-sm font-bold text-terracotta-900">Models, in the order they are tried</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left text-terracotta-900">
                <thead className="text-xs text-terracotta-700">
                  <tr><th className="py-1 pr-4">Model</th><th className="pr-4">State</th><th className="pr-4">Requests</th><th className="pr-4">First word</th><th>Cost</th></tr>
                </thead>
                <tbody>
                  {data.routing.map(r => {
                    const used = data.models.find(m => m.model === r.model);
                    const state = r.demoted_for ? 'moved to last' : r.breaker === 'closed' ? 'healthy' : 'paused after failures';
                    return (
                      <tr key={r.model} className="border-t border-terracotta-100">
                        <td className="py-2 pr-4 font-semibold whitespace-nowrap">{r.model}</td>
                        <td className={`pr-4 ${state === 'healthy' ? 'text-olive-700' : 'text-red-700'} font-semibold`}>{state}</td>
                        <td className="pr-4">{used?.requests ?? 0}</td>
                        <td className="pr-4">{ms(used?.ttft_p50)}</td>
                        <td>{usd(used?.cost_usd ?? 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-terracotta-700 font-medium mt-4">
              Search typically takes {ms(data.retrieval_p50)}, and {ms(data.retrieval_p95)} at the slow end.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
