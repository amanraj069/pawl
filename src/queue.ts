// The night's batches in Omega's durable work queue: leases, retries and a dead letter list.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { JsonObject } from "@future-agi/omega-core";
import { createWorkQueue, WorkQueueError, type WorkQueue, type WorkQueueItem } from "@future-agi/omega-core/harness-os-process-queue";
import type { Batch, PlannedRule } from "./planner.ts";

export const QUEUE_FILE = "queue.jsonl";
export const BATCH_KIND = "pawl.fix";
/** A batch that fails this many times goes to the dead letter list. */
export const MAX_FAILURES = 3;
/** Longer than one Tirion run (900 s) plus the worktree setup, so a live worker keeps its lease. */
export const DEFAULT_LEASE_MS = 20 * 60 * 1000;

const jobSchema = z.strictObject({
  rule: z.string().regex(/^[a-z]+:S\d+$/),
  ruleName: z.string().min(1),
  batchId: z.string().min(1),
  files: z.array(z.string().min(1)).min(1),
  violations: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(1),
});
export type BatchJob = z.infer<typeof jobSchema>;

// Plain code point order, the same on every machine.
function byCodePoint(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

/** Rule key plus a hash of the sorted file set. The same key goes into the PR body. */
export function idempotencyKey(rule: string, files: readonly string[]): string {
  const hash = createHash("sha256").update([...files].sort(byCodePoint).join("\n")).digest("hex");
  return `${rule}:${hash.slice(0, 12)}`;
}

/** The parts of a night plan that the queue reads. */
export interface QueuedPlan {
  readonly rules: readonly (Pick<PlannedRule, "key" | "name" | "queuedBatches"> & {
    readonly batches: readonly Batch[];
    /** The queued batch ids. Plans from before 2026-12-21 have none and queue the first batches. */
    readonly queued?: readonly string[] | undefined;
  })[];
}

/** Tonight's batches in plan order, only the ones the plan queued. */
export function jobsFromPlan(plan: QueuedPlan): BatchJob[] {
  return plan.rules.flatMap((rule) => {
    const ids = rule.queued;
    const batches = ids === undefined ? rule.batches.slice(0, rule.queuedBatches) : ids.flatMap((id) => rule.batches.filter((b) => b.id === id));
    return batches.map((batch) => ({
      rule: rule.key,
      ruleName: rule.name,
      batchId: batch.id,
      files: [...batch.files],
      violations: batch.violations,
      idempotencyKey: idempotencyKey(rule.key, batch.files),
    }));
  });
}

export interface LeasedBatch {
  readonly leaseId: string;
  readonly itemId: string;
  /** How many leases this batch had before this one. */
  readonly attempts: number;
  readonly job: BatchJob;
}

export interface DeadBatch {
  readonly job: BatchJob;
  readonly failures: number;
  readonly lastError: string;
}

export interface QueueCounts {
  readonly queued: number;
  readonly leased: number;
  readonly done: number;
  readonly failed: number;
  readonly dead: number;
}

export interface BatchQueueOptions {
  /** Event log on disk. Leave out for an in memory queue in tests. */
  readonly filePath?: string;
  readonly now?: () => number;
  readonly leaseMs?: number;
}

function jobOf(item: WorkQueueItem): BatchJob {
  const parsed = jobSchema.safeParse(item.payload);
  if (!parsed.success) throw new Error(`Queue item ${item.id} has a bad payload: ${parsed.error.issues[0]?.message ?? "unknown"}`);
  return parsed.data;
}

/** The worker that settles a batch whose first lease ran out. One crew holds the night's lock, so it is the same crew. */
const LATE_WORKER = "late-finish";

/** A lease that ran out or was swept back into the queue while its batch was still running. */
function lostLease(error: unknown): boolean {
  return error instanceof WorkQueueError && (error.code === "lease_expired" || error.code === "stale_lease");
}

export class BatchQueue {
  private readonly queue: WorkQueue;
  private readonly leaseMs: number;
  /** The batch key behind each lease this crew took, so a batch that outran its lease can still be settled. */
  private readonly keys = new Map<string, string>();

  constructor(options: BatchQueueOptions = {}) {
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.queue = createWorkQueue({
      ...(options.filePath === undefined ? { durable: false } : { filePath: options.filePath }),
      ...(options.now === undefined ? {} : { now: options.now }),
      leaseVisibilityMs: this.leaseMs,
    });
  }

  /** Opens the queue kept in a night folder. */
  static open(nightDir: string, options: Omit<BatchQueueOptions, "filePath"> = {}): BatchQueue {
    return new BatchQueue({ ...options, filePath: join(nightDir, QUEUE_FILE) });
  }

  /** Adds jobs. A job whose key is already in the queue, in any state, is not added again. */
  enqueue(jobs: readonly BatchJob[]): { added: number; deduped: number } {
    let added = 0;
    for (const job of jobs) {
      const valid = jobSchema.parse(job);
      const result = this.queue.enqueue({
        idempotencyKey: valid.idempotencyKey,
        kind: BATCH_KIND,
        payload: valid,
        // Omega counts retries, so the first try plus MAX_FAILURES - 1 retries.
        maxAttempts: MAX_FAILURES - 1,
      });
      if (!result.deduped) added += 1;
    }
    return { added, deduped: jobs.length - added };
  }

  /** Leases the next batch, or one batch by its key. Expired leases go back first. */
  lease(workerId: string, key?: string): LeasedBatch | undefined {
    this.queue.expireLeases();
    const leased = this.queue.lease(workerId, { kind: BATCH_KIND, ...(key === undefined ? {} : { idempotencyKey: key }) });
    if (leased === undefined) return undefined;
    this.keys.set(leased.leaseId, leased.item.idempotencyKey);
    return { leaseId: leased.leaseId, itemId: leased.item.id, attempts: leased.item.attempts, job: jobOf(leased.item) };
  }

  /**
   * Puts back every batch a crashed crew left leased, so a restart does not wait out the lease.
   * Only safe with one crew per night, which the night runner's lock makes sure of.
   */
  recoverAbandoned(): number {
    return this.queue.expireLeases({ now: Number.MAX_SAFE_INTEGER }).length;
  }

  renew(leaseId: string): void {
    this.queue.renewLease(leaseId);
  }

  /**
   * Renews a lease every quarter of its length while its batch runs, so a slow batch keeps it.
   * Call the returned function when the batch is done. Renewal stops by itself if the lease is lost.
   */
  keepAlive(leaseId: string): () => void {
    const timer = setInterval(() => {
      try {
        this.renew(leaseId);
      } catch (error) {
        clearInterval(timer);
        if (!lostLease(error)) throw error;
      }
    }, Math.max(1, Math.floor(this.leaseMs / 4)));
    timer.unref();
    return () => {
      clearInterval(timer);
    };
  }

  complete(leaseId: string, result: JsonObject): void {
    this.settle(leaseId, (id) => {
      this.queue.complete(id, { result });
    });
  }

  /** A retryable failure goes back in the queue until MAX_FAILURES, then to the dead letter list. */
  fail(leaseId: string, error: string, retryable = true): void {
    this.settle(leaseId, (id) => {
      this.queue.fail(id, error, { retryable, retryInMs: 0 });
    });
  }

  /**
   * Settles a batch. When its lease ran out while it ran, the batch is leased again by its key and
   * settled with that lease, so a slow batch never crashes the night. Nothing happens if it was settled already.
   */
  private settle(leaseId: string, done: (leaseId: string) => void): void {
    const key = this.keys.get(leaseId);
    this.keys.delete(leaseId);
    try {
      done(leaseId);
      return;
    } catch (error) {
      if (!lostLease(error) || key === undefined) throw error;
    }
    this.queue.expireLeases();
    const again = this.queue.lease(LATE_WORKER, { kind: BATCH_KIND, idempotencyKey: key });
    if (again !== undefined) done(again.leaseId);
  }

  dead(): DeadBatch[] {
    return this.queue.listDead().map((item) => ({ job: jobOf(item), failures: item.attempts, lastError: item.lastError ?? "" }));
  }

  counts(): QueueCounts {
    const counts = { queued: 0, leased: 0, done: 0, failed: 0, dead: 0 };
    for (const item of this.queue.list({ kind: BATCH_KIND })) counts[item.state] += 1;
    return counts;
  }

  close(): void {
    this.queue.close?.();
  }
}
