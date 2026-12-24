// Browser OpenTelemetry (sprint OT-03). Starts a trace in the browser and
// propagates W3C `traceparent` on every fetch, so backend SERVER spans join the
// browser's trace — one end-to-end trace per user action (pairs with OT-05).
//
// Dormant unless VITE_OTEL_EXPORTER_OTLP_ENDPOINT is set (a browser-reachable
// collector OTLP/HTTP endpoint). Propagation stays W3C (vendor-neutral); the
// X-Ray-compatible id generator only makes the trace id valid for X-Ray and is
// still a standard 128-bit id, so a future GCP move is a collector change only.
import { WebTracerProvider, BatchSpanProcessor } from '@opentelemetry/sdk-trace-web';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ZoneContextManager } from '@opentelemetry/context-zone';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { AWSXRayIdGenerator } from '@opentelemetry/id-generator-aws-xray';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { DocumentLoadInstrumentation } from '@opentelemetry/instrumentation-document-load';
import { UserInteractionInstrumentation } from '@opentelemetry/instrumentation-user-interaction';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function initWebTelemetry(): void {
  const env = import.meta.env as Record<string, string | undefined>;
  const endpoint = env.VITE_OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return; // no collector endpoint → telemetry off, zero overhead

  const provider = new WebTracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: 'epistemy-oralexam-web',
      'service.namespace': 'epistemy',
      'deployment.environment.name': env.VITE_OTEL_ENV || 'dev',
    }),
    idGenerator: new AWSXRayIdGenerator(),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: endpoint }))],
  });
  // register() installs the default W3C Trace Context propagator — vendor-neutral.
  provider.register({ contextManager: new ZoneContextManager() });

  // Propagate trace headers to the API origin (same-origin in prod; VITE_API_URL
  // cross-origin in dev needs an explicit allow-list entry for CORS).
  const apiOrigin = env.VITE_API_URL || window.location.origin;
  registerInstrumentations({
    instrumentations: [
      new FetchInstrumentation({
        propagateTraceHeaderCorsUrls: [new RegExp(escapeRegExp(apiOrigin))],
        clearTimingResources: true,
      }),
      new DocumentLoadInstrumentation(),
      new UserInteractionInstrumentation(),
    ],
  });
}
