import { get } from './client';

export interface TraceSummary {
  id: string;
  duration: number;        // seconds
  response_time: number;
  method?: string | null;
  url?: string | null;
  status?: number | null;
  error: boolean;
}

export interface TracesResponse {
  available: boolean;
  reason?: string;
  window?: string;
  filter?: string;
  traces: TraceSummary[];
}

export interface SpanNode {
  name: string | null;
  error: boolean;
  duration_ms: number | null;
  message: string | null;
  children: SpanNode[];
}

export interface TraceDetail {
  trace_id: string;
  spans: SpanNode[];
}

export function getTraces(window: string, filter: string): Promise<TracesResponse> {
  return get(`/api/admin/traces?window=${encodeURIComponent(window)}&filter=${encodeURIComponent(filter)}`);
}

export function getTrace(traceId: string): Promise<TraceDetail> {
  return get(`/api/admin/traces/${encodeURIComponent(traceId)}`);
}
