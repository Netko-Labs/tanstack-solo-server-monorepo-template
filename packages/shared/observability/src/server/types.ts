import type { Attributes } from '@opentelemetry/api'
import type { LoggerProvider } from '@opentelemetry/sdk-logs'
import type { TracerProvider } from '@opentelemetry/sdk-trace'

/** One pino JSON line; every other field becomes a log record attribute. */
export interface PinoLine extends Attributes {
  level: number
  msg?: string
  time?: number
}

export interface TelemetryProviders {
  tracer?: TracerProvider
  logger?: LoggerProvider
}
