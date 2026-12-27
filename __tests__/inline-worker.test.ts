/**
 * Inline worker — drains a real BullMQ queue. Skipped unless TEST_REDIS_URL
 * points at a disposable Redis:
 *
 *   redis-server --port 6390 --save "" --daemonize yes
 *   TEST_REDIS_URL=redis://127.0.0.1:6390 npx vitest run __tests__/inline-worker.test.ts
 */
import { Worker, type Job } from "bullmq";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const redisUrl = process.env.TEST_REDIS_URL;
if (redisUrl) process.env.REDIS_URL = redisUrl;

const { handle, attach, reconcile } = vi.hoisted(() => ({
  handle: vi.fn(),
  attach: vi.fn(),
  reconcile: vi.fn(),
}));

vi.mock("@/lib/automation/attach-next-reel", () => ({
  attachPendingNextReels: attach,
}));
vi.mock("@/lib/polling/comment-reconciler", () => ({
  reconcileComments: reconcile,
}));
vi.mock("@/lib/queue/dm-worker", async () => {
  const { getRedisConnection } = await import("@/lib/queue/client");
  return {
    createDMWorker: () =>
      new Worker("dm-processing", (job: Job) => handle(job.id), {
        connection: getRedisConnection(),
        concurrency: 5,
        settings: { backoffStrategy: () => 5 * 60_000 },
      }),
  };
});

const { getDMQueue, getRedisConnection } = await import("@/lib/queue/client");
const { claimTick, drainDMQueue, runAfterWebhook, runTick } = await import(
  "@/lib/queue/inline-worker"
);
const { getWorkerHealth } = await import("@/lib/ops/worker-health");

const data = {
  instagramAccountId: "1",
  commentId: "c",
  commentText: "TEST",
  commenterId: "u",
  mediaId: "m",
};

describe.skipIf(!redisUrl)("inline worker on Redis", () => {
  const add = (jobId: string, delay = 0) =>
    getDMQueue().add("process-comment", data, { jobId, delay });

  beforeEach(async () => {
    process.env.DM_WORKER_MODE = "inline";
    vi.clearAllMocks();
    handle.mockReset();
    attach.mockResolvedValue({ checked: 0, bound: 0, failedAccounts: 0 });
    await getRedisConnection().flushdb();
  });

  afterAll(async () => {
    delete process.env.DM_WORKER_MODE;
    if (!redisUrl) return;
    await getDMQueue().close();
    await getRedisConnection().quit();
  });

  it("processes queued jobs and reports a healthy worker", async () => {
    await add("a");
    await add("b");
    await drainDMQueue();
    expect(handle.mock.calls.flat().sort()).toEqual(["a", "b"]);
    expect((await getWorkerHealth()).healthy).toBe(true);
  });

  it("waits for a job due soon and leaves a later one queued", async () => {
    await add("soon", 1_000);
    await add("later", 10 * 60_000);
    await drainDMQueue();
    expect(handle.mock.calls.flat()).toEqual(["soon"]);
    expect(await getDMQueue().getDelayedCount()).toBe(1);
  });

  it("does not wait out a retry's backoff", async () => {
    handle.mockRejectedValue(new Error("rate limited"));
    await add("retry");
    await drainDMQueue();
    expect(handle).toHaveBeenCalledTimes(1);
    expect(await getDMQueue().getDelayedCount()).toBe(1);
  });

  it("processes each job once across concurrent drains", async () => {
    handle.mockImplementation(() => new Promise((r) => setTimeout(r, 50)));
    await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        await new Promise((r) => setTimeout(r, i * 40));
        await add(`j${i}`);
        await drainDMQueue();
      })
    );
    expect(new Set(handle.mock.calls.flat()).size).toBe(10);
    expect(handle).toHaveBeenCalledTimes(10);
  });

  it("does nothing unless inline mode is on", async () => {
    delete process.env.DM_WORKER_MODE;
    await add("a");
    await drainDMQueue();
    await runTick();
    expect(handle).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("limits ticks, and sweeps less often than it drains", async () => {
    expect(await claimTick()).toBe(true);
    expect(await claimTick()).toBe(false);
    await runTick();
    await add("a");
    await runTick();
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("still drains when the sweep fails", async () => {
    reconcile.mockRejectedValueOnce(new Error("Meta down"));
    await add("a");
    await runTick();
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("sweeps right away when a reel was just bound", async () => {
    await runTick();
    attach.mockResolvedValueOnce({ checked: 1, bound: 1, failedAccounts: 0 });
    await runTick();
    expect(reconcile).toHaveBeenCalledTimes(2);
  });

  it("does the periodic work after a webhook, at most once a minute", async () => {
    await add("a");
    await runAfterWebhook();
    await add("b");
    await runAfterWebhook();
    expect(handle.mock.calls.flat()).toEqual(["a", "b"]);
    expect(attach).toHaveBeenCalledTimes(1);
  });
});
