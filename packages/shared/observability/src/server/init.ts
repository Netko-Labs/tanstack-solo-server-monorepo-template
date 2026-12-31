import { context, logs, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from '@opentelemetry/core'
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs'
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace'
import * as Sentry from '@sentry/node'
import type { OtlpConfig, ServerTelemetryConfig } from '../types'
import { DROPPED_INTEGRATIONS, FLUSH_TIMEOUT_MS } from './constants'
import { AttributeLogProcessor, AttributeSpanProcessor } from './processors'
import type { TelemetryProviders } from './types'
import { markVendorFrames, otlpUrl } from './utils'

const providers: TelemetryProviders = {}

function initSentry(dsn: string, { release, environment }: ServerTelemetryConfig): void {
  Sentry.init({
    dsn,
    release,
    environment,
    sendClientReports: false,
    integrations: (defaults) => defaults.filter(({ name }) => !DROPPED_INTEGRATIONS.has(name)),
    beforeSend: markVendorFrames,
  })
}

// What sdk-trace-node's register() did before OTel 3 folded it into sdk-trace.
function registerTracing(provider: TracerProvider): void {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
    }),
  )
  trace.setGlobalTracerProvider(provider)
}

// Always the JSON exporters: code-whiskers answers protobuf with 415.
function initOtlp(otlp: OtlpConfig, config: ServerTelemetryConfig): void {
  const resource = resourceFromAttributes({
    'service.name': config.serviceName,
    'service.version': config.release,
    'deployment.environment.name': config.environment,
  })
  const attributes = { release: config.release, 'deployment.environment': config.environment }
  const exportTimeoutMillis = FLUSH_TIMEOUT_MS

  providers.tracer = new TracerProvider({
    resource,
    spanProcessors: [
      new AttributeSpanProcessor(attributes),
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({
          url: otlpUrl(otlp.endpoint, 'traces'),
          headers: otlp.headers,
        }),
        exportTimeoutMillis,
      }),
    ],
  })
  registerTracing(providers.tracer)

  providers.logger = new LoggerProvider({
    resource,
    processors: [
      new AttributeLogProcessor(attributes),
      new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({
          url: otlpUrl(otlp.endpoint, 'logs'),
          headers: otlp.headers,
        }),
        exportTimeoutMillis,
      }),
    ],
  })
  logs.setGlobalLoggerProvider(providers.logger)
}

/** Call once at boot, before anything logs; with neither `dsn` nor `otlp` it does nothing. */
export function initServerTelemetry(config: ServerTelemetryConfig): void {
  if (config.dsn) initSentry(config.dsn, config)
  if (config.otlp) initOtlp(config.otlp, config)
}

/** Sends what is queued, bounded so an unreachable collector cannot stall shutdown. */
export async function shutdownTelemetry(timeoutMs = FLUSH_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs)
  })
  const work = Promise.allSettled([
    Sentry.flush(timeoutMs),
    providers.tracer?.shutdown(),
    providers.logger?.shutdown(),
  ])
  await Promise.race([work, deadline])
  clearTimeout(timer)
}
