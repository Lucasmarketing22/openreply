/** True when serverless functions process the DM queue (no `npm run worker`). */
export function isInlineWorker(): boolean {
  return process.env.DM_WORKER_MODE === "inline";
}
