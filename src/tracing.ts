// Tracing to Future AGI Observe. Off, cleanly, when the keys are missing.

export const TRACING_KEYS = ["FI_API_KEY", "FI_SECRET_KEY"] as const;
export const DEFAULT_PROJECT_NAME = "pawl";

export type SpanAttributes = Readonly<Record<string, string | number | boolean>>;

export interface TraceSpan {
  /** The id of the trace this span belongs to, or null when tracing is off. */
  readonly traceId: string | null;
  setAttribute(key: string, value: string | number | boolean): void;
}

export interface Tracing {
  readonly enabled: boolean;
  /** One sentence on why tracing is on or off. Never contains a key. */
  readonly reason: string;
  span<T>(name: string, attributes: SpanAttributes, fn: (span: TraceSpan) => Promise<T>): Promise<T>;
  shutdown(): Promise<void>;
}

// The small part of @traceai/fi-core and OpenTelemetry that Pawl uses.
interface SdkSpan {
  setAttribute(key: string, value: string | number | boolean): void;
  spanContext?(): { traceId?: string };
  setStatus(status: { code: number; message?: string }): void;
  recordException(error: Error): void;
  end(): void;
}
interface SdkTracer {
  startActiveSpan<T>(name: string, fn: (span: SdkSpan) => T): T;
}
interface SdkProvider {
  getTracer(name: string): SdkTracer;
  shutdown(): Promise<void>;
}
export interface FiCoreSdk {
  register(options: { projectName: string; projectType: string; batch: boolean }): SdkProvider;
  ProjectType: { OBSERVE: string };
}

export interface TracingOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly projectName?: string;
  readonly log?: (message: string) => void;
  /** Loads the SDK. Only called when both keys are set. */
  readonly loadSdk?: () => Promise<FiCoreSdk>;
}

// OpenTelemetry SpanStatusCode.ERROR.
const STATUS_ERROR = 2;

/** Names of the Future AGI keys that are unset or blank. */
export function missingTracingKeys(env: NodeJS.ProcessEnv): string[] {
  return TRACING_KEYS.filter((key) => (env[key] ?? "").trim() === "");
}

const noopSpan: TraceSpan = {
  traceId: null,
  setAttribute: () => undefined,
};

function disabledTracing(reason: string): Tracing {
  return {
    enabled: false,
    reason,
    span: (_name, _attributes, fn) => fn(noopSpan),
    shutdown: () => Promise.resolve(),
  };
}

function redact(text: string, env: NodeJS.ProcessEnv): string {
  let out = text;
  for (const key of TRACING_KEYS) {
    const value = env[key]?.trim();
    if (value !== undefined && value !== "") out = out.split(value).join("[redacted]");
  }
  return out;
}

function enabledTracing(provider: SdkProvider, projectName: string): Tracing {
  const tracer = provider.getTracer(projectName);
  return {
    enabled: true,
    reason: `tracing on, sending to Future AGI Observe project ${projectName}`,
    span: (name, attributes, fn) =>
      tracer.startActiveSpan(name, async (span) => {
        for (const [key, value] of Object.entries(attributes)) span.setAttribute(key, value);
        try {
          const traceId = span.spanContext?.().traceId ?? null;
          return await fn({ traceId, setAttribute: (key, value) => { span.setAttribute(key, value); } });
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          span.recordException(err);
          span.setStatus({ code: STATUS_ERROR, message: err.message });
          throw error;
        } finally {
          span.end();
        }
      }),
    // A trace that cannot be sent must never fail the night.
    shutdown: () => provider.shutdown().catch(() => undefined),
  };
}

const loadFiCore = async (): Promise<FiCoreSdk> => (await import("@traceai/fi-core")) as unknown as FiCoreSdk;

/**
 * Starts tracing when FI_API_KEY and FI_SECRET_KEY are both set.
 * Otherwise returns a tracer that does nothing, and the run carries on.
 */
export async function initTracing(options: TracingOptions = {}): Promise<Tracing> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((message: string) => { console.log(message); });
  const projectName = options.projectName ?? DEFAULT_PROJECT_NAME;

  const missing = missingTracingKeys(env);
  if (missing.length > 0) {
    const tracing = disabledTracing(`tracing off, ${missing.join(" and ")} not set`);
    log(tracing.reason);
    return tracing;
  }

  try {
    const sdk = await (options.loadSdk ?? loadFiCore)();
    const provider = sdk.register({ projectName, projectType: sdk.ProjectType.OBSERVE, batch: true });
    const tracing = enabledTracing(provider, projectName);
    log(tracing.reason);
    return tracing;
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error), env);
    const tracing = disabledTracing(`tracing off, Future AGI setup failed: ${message}`);
    log(tracing.reason);
    return tracing;
  }
}
