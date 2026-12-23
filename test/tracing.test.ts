import { describe, expect, it, vi } from "vitest";
import { initTracing, missingTracingKeys, type FiCoreSdk } from "../src/tracing.ts";

// Some libraries throw strings. The cast only satisfies the type checker.
function notAnError(value: string): Error {
  return value as unknown as Error;
}

const KEYS = { FI_API_KEY: "api-key-value", FI_SECRET_KEY: "secret-key-value" };

interface FakeSpan {
  name: string;
  attributes: Record<string, unknown>;
  status?: { code: number; message?: string };
  exceptions: Error[];
  ended: boolean;
}

function fakeSdk(): { sdk: FiCoreSdk; spans: FakeSpan[]; register: ReturnType<typeof vi.fn>; shutdown: ReturnType<typeof vi.fn> } {
  const spans: FakeSpan[] = [];
  const shutdown = vi.fn(() => Promise.resolve());
  const register = vi.fn(() => ({
    getTracer: () => ({
      startActiveSpan: <T>(name: string, fn: (span: never) => T): T => {
        const record: FakeSpan = { name, attributes: {}, exceptions: [], ended: false };
        spans.push(record);
        const span = {
          setAttribute: (k: string, v: unknown) => { record.attributes[k] = v; },
          setStatus: (s: { code: number; message?: string }) => { record.status = s; },
          recordException: (e: Error) => { record.exceptions.push(e); },
          end: () => { record.ended = true; },
          spanContext: () => ({ traceId: "trace-0001" }),
        };
        return fn(span as never);
      },
    }),
    shutdown,
  }));
  return { sdk: { register, ProjectType: { OBSERVE: "observe" } }, spans, register, shutdown };
}

describe("missingTracingKeys", () => {
  it("treats unset, empty and blank keys as missing", () => {
    expect(missingTracingKeys({})).toEqual(["FI_API_KEY", "FI_SECRET_KEY"]);
    expect(missingTracingKeys({ FI_API_KEY: "", FI_SECRET_KEY: "   " })).toEqual(["FI_API_KEY", "FI_SECRET_KEY"]);
    expect(missingTracingKeys({ FI_API_KEY: "x" })).toEqual(["FI_SECRET_KEY"]);
    expect(missingTracingKeys(KEYS)).toEqual([]);
  });
});

describe("initTracing with the Future AGI keys missing", () => {
  it("turns off cleanly, never loads the SDK and still runs the work", async () => {
    const loadSdk = vi.fn();
    const log = vi.fn();
    const tracing = await initTracing({ env: { FI_API_KEY: "", FI_SECRET_KEY: "" }, loadSdk, log });

    expect(tracing.enabled).toBe(false);
    expect(tracing.reason).toBe("tracing off, FI_API_KEY and FI_SECRET_KEY not set");
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("tracing off, FI_API_KEY and FI_SECRET_KEY not set");
    expect(loadSdk).not.toHaveBeenCalled();

    const result = await tracing.span("pawl.step.plan", { runId: "r1" }, (span) => {
      span.setAttribute("rules", 3);
      return Promise.resolve("planned");
    });
    expect(result).toBe("planned");
    await expect(tracing.shutdown()).resolves.toBeUndefined();
  });

  it("passes errors from the work through untouched", async () => {
    const tracing = await initTracing({ env: {}, log: () => undefined });
    await expect(tracing.span("pawl.step.fix", {}, () => Promise.reject(new Error("tirion exit 1")))).rejects.toThrow("tirion exit 1");
  });

  it("stays off when only one key is set and names the missing one", async () => {
    const loadSdk = vi.fn();
    const tracing = await initTracing({ env: { FI_API_KEY: "api-key-value" }, loadSdk, log: () => undefined });
    expect(tracing.enabled).toBe(false);
    expect(tracing.reason).toBe("tracing off, FI_SECRET_KEY not set");
    expect(loadSdk).not.toHaveBeenCalled();
  });

  it("logs to the console by default", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await initTracing({ env: {} });
    expect(spy).toHaveBeenCalledWith("tracing off, FI_API_KEY and FI_SECRET_KEY not set");
    spy.mockRestore();
  });
});

describe("initTracing with both keys set", () => {
  it("registers an Observe project and wraps work in a span", async () => {
    const fake = fakeSdk();
    const tracing = await initTracing({ env: KEYS, projectName: "pawl-test", loadSdk: () => Promise.resolve(fake.sdk), log: () => undefined });

    expect(tracing.enabled).toBe(true);
    expect(tracing.reason).toBe("tracing on, sending to Future AGI Observe project pawl-test");
    expect(fake.register).toHaveBeenCalledWith({ projectName: "pawl-test", projectType: "observe", batch: true });

    const result = await tracing.span("pawl.step.plan", { runId: "r1", step: "plan" }, (span) => {
      span.setAttribute("rules", 3);
      return Promise.resolve(42);
    });
    expect(result).toBe(42);
    expect(fake.spans).toEqual([{ name: "pawl.step.plan", attributes: { runId: "r1", step: "plan", rules: 3 }, exceptions: [], ended: true }]);

    await tracing.shutdown();
    expect(fake.shutdown).toHaveBeenCalledOnce();
  });

  it("hands the work its trace id, null when tracing is off, and never fails on shutdown", async () => {
    const { sdk } = fakeSdk();
    const on = await initTracing({ env: KEYS, log: () => undefined, loadSdk: () => Promise.resolve(sdk) });
    expect(await on.span("s", {}, (span) => Promise.resolve(span.traceId))).toBe("trace-0001");
    const off = await initTracing({ env: {}, log: () => undefined });
    expect(await off.span("s", {}, (span) => Promise.resolve(span.traceId))).toBeNull();
    const broken: FiCoreSdk = { ...sdk, register: () => ({ getTracer: () => ({ startActiveSpan: (_n, fn) => fn({ setAttribute: () => undefined, setStatus: () => undefined, recordException: () => undefined, end: () => undefined }) }), shutdown: () => Promise.reject(new Error("offline")) }) };
    const tracing = await initTracing({ env: KEYS, log: () => undefined, loadSdk: () => Promise.resolve(broken) });
    expect(await tracing.span("s", {}, (span) => Promise.resolve(span.traceId))).toBeNull();
    await expect(tracing.shutdown()).resolves.toBeUndefined();
  });

  it("marks the span as failed and rethrows when the work fails", async () => {
    const fake = fakeSdk();
    const tracing = await initTracing({ env: KEYS, loadSdk: () => Promise.resolve(fake.sdk), log: () => undefined });
    await expect(tracing.span("pawl.step.fix", {}, () => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    expect(fake.spans[0]?.status).toEqual({ code: 2, message: "refused" });
    expect(fake.spans[0]?.exceptions[0]?.message).toBe("refused");
    expect(fake.spans[0]?.ended).toBe(true);
  });

  it("wraps non Error throws before recording them", async () => {
    const fake = fakeSdk();
    const tracing = await initTracing({ env: KEYS, loadSdk: () => Promise.resolve(fake.sdk), log: () => undefined });
    await expect(tracing.span("s", {}, () => Promise.reject(notAnError("boom")))).rejects.toBe("boom");
    expect(fake.spans[0]?.exceptions[0]?.message).toBe("boom");
  });

  it("turns off without leaking a key when the SDK fails to start", async () => {
    const log = vi.fn();
    const tracing = await initTracing({
      env: KEYS,
      loadSdk: () => Promise.reject(new Error("bad key secret-key-value for api-key-value")),
      log,
    });
    expect(tracing.enabled).toBe(false);
    expect(tracing.reason).toBe("tracing off, Future AGI setup failed: bad key [redacted] for [redacted]");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-key-value");
    await expect(tracing.span("s", {}, () => Promise.resolve("still runs"))).resolves.toBe("still runs");
  });

  it("handles a non Error failure while starting", async () => {
    const tracing = await initTracing({
      env: KEYS,
      loadSdk: () => { throw notAnError("no network"); },
      log: () => undefined,
    });
    expect(tracing.reason).toBe("tracing off, Future AGI setup failed: no network");
  });
});
