import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { NightPlan } from "../src/planner.ts";
import { BatchQueue, idempotencyKey, jobsFromPlan, MAX_FAILURES, QUEUE_FILE, type BatchJob } from "../src/queue.ts";

function job(batchId: string, files: string[] = [`src/${batchId}.ts`], rule = "typescript:S3358"): BatchJob {
  return { rule, ruleName: "Ternary operators should not be nested", batchId, files, violations: files.length, idempotencyKey: idempotencyKey(rule, files) };
}

const PLAN: Pick<NightPlan, "rules"> = {
  rules: [
    {
      key: "typescript:S3358",
      name: "Ternary operators should not be nested",
      source: "candidate",
      impact: "MAINTAINABILITY:MEDIUM",
      weight: 1,
      violations: 6,
      files: 3,
      effortMinutes: 5,
      score: 1.2,
      reason: "6 violations",
      batches: [
        { id: "S3358-01", files: ["src/a.ts", "src/b.ts"], violations: 4 },
        { id: "S3358-02", files: ["src/c.ts"], violations: 2 },
      ],
      inReview: 0,
      queued: ["S3358-01"],
      queuedBatches: 1,
    },
    {
      key: "typescript:S3776",
      name: "Cognitive Complexity of functions should not be too high",
      source: "candidate",
      impact: "MAINTAINABILITY:HIGH",
      weight: 2,
      violations: 1,
      files: 1,
      effortMinutes: 10,
      score: 0.2,
      reason: "1 violation",
      batches: [{ id: "S3776-01", files: ["app/page.tsx"], violations: 1 }],
      inReview: 0,
      queued: ["S3776-01"],
      queuedBatches: 1,
    },
  ],
};

describe("idempotencyKey", () => {
  it("is the rule key plus a hash that ignores file order", () => {
    const key = idempotencyKey("typescript:S3358", ["src/b.ts", "src/a.ts"]);
    expect(key).toMatch(/^typescript:S3358:[0-9a-f]{12}$/);
    expect(idempotencyKey("typescript:S3358", ["src/a.ts", "src/b.ts"])).toBe(key);
    expect(idempotencyKey("typescript:S3358", ["src/a.ts"])).not.toBe(key);
    expect(idempotencyKey("typescript:S1121", ["src/a.ts", "src/b.ts"])).not.toBe(key);
  });
});

describe("jobsFromPlan", () => {
  it("takes only the queued batches, in plan order", () => {
    const jobs = jobsFromPlan(PLAN);
    expect(jobs.map((j) => j.batchId)).toEqual(["S3358-01", "S3776-01"]);
    expect(jobs[0]).toEqual({
      rule: "typescript:S3358",
      ruleName: "Ternary operators should not be nested",
      batchId: "S3358-01",
      files: ["src/a.ts", "src/b.ts"],
      violations: 4,
      idempotencyKey: idempotencyKey("typescript:S3358", ["src/a.ts", "src/b.ts"]),
    });
  });

  it("takes the queued ids even when they are not the first batches", () => {
    const [first, second] = PLAN.rules;
    if (first === undefined || second === undefined) throw new Error("bad fixture");
    const plan = { rules: [{ ...first, queued: ["S3358-02"] }, second] };
    expect(jobsFromPlan(plan).map((j) => j.batchId)).toEqual(["S3358-02", "S3776-01"]);
  });

  it("queues the first batches of a plan written before queued ids existed", () => {
    const rules = PLAN.rules.map(({ key, name, batches }) => ({ key, name, batches, queuedBatches: 2 }));
    expect(jobsFromPlan({ rules }).map((j) => j.batchId)).toEqual(["S3358-01", "S3358-02", "S3776-01"]);
  });
});

describe("BatchQueue", () => {
  it("never adds the same batch twice", () => {
    const queue = new BatchQueue();
    expect(queue.enqueue([job("S1-01"), job("S1-02")])).toEqual({ added: 2, deduped: 0 });
    expect(queue.enqueue([job("S1-01")])).toEqual({ added: 0, deduped: 1 });
    expect(queue.counts()).toEqual({ queued: 2, leased: 0, done: 0, failed: 0, dead: 0 });
  });

  it("rejects a job that does not match the schema", () => {
    const queue = new BatchQueue();
    expect(() => queue.enqueue([{ ...job("S1-01"), files: [] }])).toThrow();
    expect(() => queue.enqueue([{ ...job("S1-01"), rule: "not a rule" }])).toThrow();
  });

  it("leases in order, then by key, and keeps done batches out of the queue", () => {
    const queue = new BatchQueue();
    const [first, second] = [job("S1-01"), job("S1-02")];
    queue.enqueue([first, second]);

    const bySecondKey = queue.lease("w1", second.idempotencyKey);
    expect(bySecondKey?.job).toEqual(second);
    expect(bySecondKey?.attempts).toBe(0);

    const next = queue.lease("w1");
    expect(next?.job.batchId).toBe("S1-01");
    expect(queue.lease("w1")).toBeUndefined();

    if (next === undefined || bySecondKey === undefined) throw new Error("expected two leases");
    queue.complete(next.leaseId, { verdict: "fixed" });
    queue.complete(bySecondKey.leaseId, { verdict: "refused" });
    expect(queue.counts()).toEqual({ queued: 0, leased: 0, done: 2, failed: 0, dead: 0 });
    expect(queue.enqueue([first])).toEqual({ added: 0, deduped: 1 });
  });

  it(`sends a batch to the dead letter list after ${MAX_FAILURES} failures`, () => {
    const queue = new BatchQueue();
    queue.enqueue([job("S1-01")]);
    for (let failure = 1; failure <= MAX_FAILURES; failure += 1) {
      const lease = queue.lease("w1");
      if (lease === undefined) throw new Error(`no lease on failure ${failure}`);
      queue.fail(lease.leaseId, `worktree failed ${failure}`);
    }
    expect(queue.lease("w1")).toBeUndefined();
    expect(queue.dead()).toEqual([{ job: job("S1-01"), failures: MAX_FAILURES, lastError: `worktree failed ${MAX_FAILURES}` }]);
    expect(queue.counts().dead).toBe(1);
  });

  it("marks a failure that cannot be retried as failed, not dead", () => {
    const queue = new BatchQueue();
    queue.enqueue([job("S1-01")]);
    const lease = queue.lease("w1");
    if (lease === undefined) throw new Error("expected a lease");
    queue.fail(lease.leaseId, "bad batch", false);
    expect(queue.counts()).toEqual({ queued: 0, leased: 0, done: 0, failed: 1, dead: 0 });
    expect(queue.dead()).toEqual([]);
  });

  it("puts a batch back when its worker dies and the lease expires", () => {
    let now = 1_000;
    const queue = new BatchQueue({ now: () => now, leaseMs: 500 });
    queue.enqueue([job("S1-01")]);
    const first = queue.lease("dead-worker");
    expect(first).toBeDefined();
    expect(queue.lease("w2")).toBeUndefined();

    now += 1_000;
    const again = queue.lease("w2");
    expect(again?.job.batchId).toBe("S1-01");
    expect(again?.attempts).toBe(1);
  });

  it("puts back every batch a stopped crew left leased, without waiting out the lease", () => {
    const queue = new BatchQueue();
    queue.enqueue([job("S1-01"), job("S1-02")]);
    expect(queue.lease("killed-crew")?.job.batchId).toBe("S1-01");
    expect(queue.recoverAbandoned()).toBe(1);
    expect(queue.recoverAbandoned()).toBe(0);
    const again = queue.lease("restarted-crew");
    expect(again?.job.batchId).toBe("S1-01");
    expect(again?.attempts).toBe(1);
  });

  it("keeps a renewed lease alive", () => {
    let now = 1_000;
    const queue = new BatchQueue({ now: () => now, leaseMs: 500 });
    queue.enqueue([job("S1-01")]);
    const lease = queue.lease("w1");
    if (lease === undefined) throw new Error("expected a lease");
    now += 400;
    queue.renew(lease.leaseId);
    now += 400;
    expect(queue.lease("w2")).toBeUndefined();
  });

  it("settles a batch that outran its lease instead of crashing", () => {
    let now = 1_000;
    const queue = new BatchQueue({ now: () => now, leaseMs: 500 });
    queue.enqueue([job("S1-01"), job("S1-02")]);
    const slow = queue.lease("w1");
    if (slow === undefined) throw new Error("expected a lease");
    now += 10_000;
    queue.complete(slow.leaseId, { verdict: "accepted" });
    expect(queue.counts()).toMatchObject({ done: 1, queued: 1, leased: 0 });

    const failing = queue.lease("w1");
    if (failing === undefined) throw new Error("expected a lease");
    now += 10_000;
    queue.fail(failing.leaseId, "tests timed out", false);
    expect(queue.counts()).toMatchObject({ done: 1, failed: 1, queued: 0, leased: 0 });
  });

  it("settles a batch whose expired lease was already swept back into the queue", () => {
    let now = 1_000;
    const queue = new BatchQueue({ now: () => now, leaseMs: 500 });
    queue.enqueue([job("S1-01")]);
    const slow = queue.lease("w1");
    if (slow === undefined) throw new Error("expected a lease");
    now += 10_000;
    expect(queue.lease("w1", "missing")).toBeUndefined();
    queue.complete(slow.leaseId, { verdict: "accepted" });
    expect(queue.counts()).toMatchObject({ done: 1, queued: 0, leased: 0 });
  });

  it("still throws for a lease it never issued", () => {
    const queue = new BatchQueue();
    expect(() => {
      queue.complete("lease-nobody", {});
    }).toThrow(/never issued/);
  });

  it("keeps a slow batch's lease alive while it runs, then stops", async () => {
    vi.useFakeTimers();
    try {
      let now = 1_000;
      const queue = new BatchQueue({ now: () => now, leaseMs: 400 });
      queue.enqueue([job("S1-01")]);
      const lease = queue.lease("w1");
      if (lease === undefined) throw new Error("expected a lease");
      const stop = queue.keepAlive(lease.leaseId);
      for (let i = 0; i < 10; i += 1) {
        now += 100;
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(queue.lease("w2")).toBeUndefined();
      stop();
      queue.complete(lease.leaseId, { verdict: "accepted" });
      expect(queue.counts()).toMatchObject({ done: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops renewing once the lease is gone", async () => {
    vi.useFakeTimers();
    try {
      const queue = new BatchQueue({ leaseMs: 400 });
      queue.enqueue([job("S1-01")]);
      const lease = queue.lease("w1");
      if (lease === undefined) throw new Error("expected a lease");
      const stop = queue.keepAlive(lease.leaseId);
      queue.complete(lease.leaseId, { verdict: "accepted" });
      await vi.advanceTimersByTimeAsync(1_000);
      stop();
      expect(queue.counts()).toMatchObject({ done: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("survives a restart from its file in the night folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-queue-"));
    const before = BatchQueue.open(dir);
    before.enqueue([job("S1-01"), job("S1-02")]);
    const lease = before.lease("w1");
    if (lease === undefined) throw new Error("expected a lease");
    before.complete(lease.leaseId, { verdict: "fixed" });
    before.close();

    const after = BatchQueue.open(dir);
    expect(after.counts()).toEqual({ queued: 1, leased: 0, done: 1, failed: 0, dead: 0 });
    expect(after.lease("w2")?.job.batchId).toBe("S1-02");
    after.close();
    expect(QUEUE_FILE).toBe("queue.jsonl");
  });
});
