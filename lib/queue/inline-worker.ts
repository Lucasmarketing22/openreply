/**
 * Inline DM worker.
 *
 * Runs the DM queue inside short-lived serverless functions instead of the
 * always-on `npm run worker` process. Enabled with DM_WORKER_MODE=inline.
 *
 * The webhook drains the queue after it has answered Meta, so replies leave
 * within seconds. Jobs that are due later (retries, follow-ups, paced sends)
 * are picked up by the next webhook or by /api/cron/tick.
 */
import { randomUUID } from "node:crypto";
import { attachPendingNextReels } from "@/lib/automation/attach-next-reel";
import { recordWorkerHeartbeat } from "@/lib/ops/worker-health";
import { reconcileComments } from "@/lib/polling/comment-reconciler";
import { getDMQueue, getRedisConnection } from "@/lib/queue/client";
import { createDMWorker } from "@/lib/queue/dm-worker";
import { isInlineWorker } from "@/lib/queue/worker-mode";

// Callers run with maxDuration = 300. Stopping here leaves active jobs time to
// finish before the platform kills the function.
const DRAIN_BUDGET_MS = 200_000;
// Stay up for delayed jobs due this soon. Covers the follow-gate re-checks,
// which come 20 s and 40 s after a tap.
const DELAYED_WAIT_MS = 45_000;
const POLL_MS = 250;

const TICK_LOCK_KEY = "lock:inline-worker:tick";
const TICK_MIN_INTERVAL_SECONDS = 60;
const SWEEP_LOCK_KEY = "lock:inline-worker:sweep";
// The sweep reads the database. Running it more often would keep a serverless
// Postgres awake around the clock.
const SWEEP_MIN_INTERVAL_SECONDS = 25 * 60;

const startedAt = new Date().toISOString();
const instanceId = randomUUID().slice(0, 8);

let currentDrain: Promise<void> | null = null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when a job is waiting, running, or due within DELAYED_WAIT_MS. */
async function hasWork(): Promise<boolean> {
  const queue = getDMQueue();
  const counts = await queue.getJobCounts("waiting", "active", "prioritized");
  if (Object.values(counts).some((count) => count > 0)) return true;

  // BullMQ scores delayed jobs by due time in ms, shifted left by 12 bits.
  // job.delay is not enough: a retry does not move the job's timestamp.
  const [, score] = await getRedisConnection().zrange(
    queue.toKey("delayed"),
    0,
    0,
    "WITHSCORES"
  );
  return (
    score !== undefined && Number(score) / 0x1000 - Date.now() <= DELAYED_WAIT_MS
  );
}

async function runWorker(deadline: number): Promise<void> {
  const worker = createDMWorker();
  try {
    while (Date.now() < deadline && (await hasWork())) {
      await sleep(POLL_MS);
    }
  } finally {
    // Waits for active jobs, and takes no new ones.
    await worker.close();
  }
}

/** Processes the queue until nothing is due soon, or the budget runs out. */
export async function drainDMQueue(): Promise<void> {
  if (!isInlineWorker()) return;
  const deadline = Date.now() + DRAIN_BUDGET_MS;

  await recordWorkerHeartbeat({
    pid: process.pid,
    hostname: `inline-${instanceId}`,
    startedAt,
  });

  // Requests that share an instance share one worker. The loop covers a job
  // that was queued just as the shared worker was closing.
  while (Date.now() < deadline && (await hasWork())) {
    currentDrain ??= runWorker(deadline).finally(() => {
      currentDrain = null;
    });
    await currentDrain;
  }
}

async function acquire(key: string, ttlSeconds: number): Promise<boolean> {
  const result = await getRedisConnection().set(key, "1", "EX", ttlSeconds, "NX");
  return result === "OK";
}

/**
 * Returns false when another tick ran moments ago. That limit is what makes
 * the tick safe to offer on an endpoint without a secret.
 */
export async function claimTick(): Promise<boolean> {
  return acquire(TICK_LOCK_KEY, TICK_MIN_INTERVAL_SECONDS);
}

/**
 * Periodic work the always-on worker does on a timer: overdue jobs, pending
 * "next reel" campaigns, and comments the webhook missed.
 */
export async function runTick(): Promise<void> {
  if (!isInlineWorker()) return;

  let bound = 0;
  try {
    bound = (await attachPendingNextReels()).bound;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("[Inline Worker] Next-reel check failed:", message);
  }

  // A reel that was just bound may already have comments, so sweep at once.
  const sweepDue = await acquire(SWEEP_LOCK_KEY, SWEEP_MIN_INTERVAL_SECONDS);
  if (bound > 0 || sweepDue) {
    try {
      await reconcileComments();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("[Inline Worker] Comment sweep failed:", message);
    }
  }

  await drainDMQueue();
}

/**
 * Work to do after a webhook: send first, then the periodic work when it is
 * due. This keeps the timer-driven parts going even if the scheduler that
 * calls /api/cron/tick is late or off.
 */
export async function runAfterWebhook(): Promise<void> {
  if (!isInlineWorker()) return;
  await drainDMQueue();
  if (await claimTick()) await runTick();
}
