import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2, AlertTriangle, ChevronRight, ChevronDown, Activity, RefreshCw } from 'lucide-react';
import { getTraces, getTrace, type SpanNode } from '../../api/adminTraces';

const WINDOWS = ['15m', '1h', '6h', '24h'] as const;
const FILTERS: { key: string; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'errors', label: 'Errors' },
  { key: 'slow', label: 'Slow (>3s)' },
];

function SpanRow({ span, depth }: { span: SpanNode; depth: number }) {
  return (
    <>
      <div className="flex items-start gap-2 py-0.5 text-sm" style={{ paddingLeft: `${depth * 18}px` }}>
        <span className={`font-mono ${span.error ? 'text-red-700 font-semibold' : 'text-gray-800'}`}>
          {span.name || '(unnamed)'}
        </span>
        {span.duration_ms != null && <span className="text-xs text-gray-400 tabular-nums">{span.duration_ms} ms</span>}
        {span.error && <span className="text-[10px] px-1 py-0.5 rounded bg-red-100 text-red-700">ERROR</span>}
      </div>
      {span.message && (
        <div className="text-xs text-red-600 py-0.5" style={{ paddingLeft: `${depth * 18 + 14}px` }}>↳ {span.message}</div>
      )}
      {span.children.map((c, i) => <SpanRow key={i} span={c} depth={depth + 1} />)}
    </>
  );
}

function TraceDetail({ traceId }: { traceId: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-trace', traceId],
    queryFn: () => getTrace(traceId),
  });
  if (isLoading) return <div className="p-3 text-sm text-gray-500 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> loading spans…</div>;
  if (error) return <div className="p-3 text-sm text-red-600">Failed to load trace.</div>;
  return (
    <div className="bg-gray-50 border-t border-gray-200 p-3">
      {data?.spans.length ? data.spans.map((s, i) => <SpanRow key={i} span={s} depth={0} />)
        : <div className="text-sm text-gray-500">No spans in this trace.</div>}
    </div>
  );
}

export default function AdminTraces() {
  const [window, setWindow] = useState<string>('1h');
  const [filter, setFilter] = useState<string>('all');
  const [sessionInput, setSessionInput] = useState<string>('');
  const [session, setSession] = useState<string>('');
  const [open, setOpen] = useState<string | null>(null);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ['admin-traces', window, filter, session],
    queryFn: () => getTraces(window, filter, session),
  });

  return (
    <div className="max-w-5xl mx-auto p-4 lg:p-6 space-y-4">
      <div className="flex items-center gap-2">
        <Activity className="w-5 h-5 text-gray-700" />
        <h1 className="text-lg font-semibold text-gray-900">Traces</h1>
        <span className="text-sm text-gray-400">OpenTelemetry · X-Ray</span>
        <span className="flex-1" />
        <button onClick={() => refetch()} className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900">
          <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
          {FILTERS.map((f) => (
            <button key={f.key} onClick={() => setFilter(f.key)}
              className={`px-3 py-1.5 text-sm ${filter === f.key ? 'bg-gray-900 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
          {WINDOWS.map((w) => (
            <button key={w} onClick={() => setWindow(w)}
              className={`px-3 py-1.5 text-sm ${window === w ? 'bg-gray-900 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
              {w}
            </button>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); setSession(sessionInput.trim()); }} className="flex items-center gap-1.5">
          <input value={sessionInput} onChange={(e) => setSessionInput(e.target.value)}
            placeholder="session id…"
            className="px-2.5 py-1.5 text-sm border border-gray-200 rounded-lg w-44" />
          <button type="submit" className="px-3 py-1.5 text-sm bg-white border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50">Search</button>
          {session && <button type="button" onClick={() => { setSession(''); setSessionInput(''); }} className="text-xs text-gray-400 hover:text-gray-700">clear</button>}
        </form>
      </div>

      {isLoading && <div className="text-sm text-gray-500 flex items-center gap-1.5"><Loader2 className="w-4 h-4 animate-spin" /> loading traces…</div>}

      {data && !data.available && (
        <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>Traces unavailable: {data.reason || 'no access'}. (The collector must be deployed and the task role needs X-Ray read access.)</span>
        </div>
      )}

      {data?.available && (
        <div className="bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
          {data.traces.length === 0 && <div className="p-4 text-sm text-gray-500">No traces in this window.</div>}
          {data.traces.map((t) => (
            <div key={t.id}>
              <button onClick={() => setOpen(open === t.id ? null : t.id)}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-gray-50">
                {open === t.id ? <ChevronDown className="w-4 h-4 text-gray-400 shrink-0" /> : <ChevronRight className="w-4 h-4 text-gray-400 shrink-0" />}
                <span className={`w-2 h-2 rounded-full shrink-0 ${t.error ? 'bg-red-500' : 'bg-green-500'}`} />
                <span className="text-sm text-gray-700 flex-1 truncate">
                  <span className="font-mono text-xs text-gray-500">{t.method} </span>{t.url?.replace(/^https?:\/\/[^/]+/, '') || t.id}
                </span>
                {t.status != null && <span className="text-xs text-gray-500 tabular-nums">{t.status}</span>}
                <span className="text-xs text-gray-500 tabular-nums w-16 text-right">{t.duration.toFixed(3)}s</span>
              </button>
              {open === t.id && <TraceDetail traceId={t.id} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
