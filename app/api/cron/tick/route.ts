import { after, NextResponse } from "next/server";
import { claimTick, runTick } from "@/lib/queue/inline-worker";
import { isInlineWorker } from "@/lib/queue/worker-mode";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Wakes the inline worker (DM_WORKER_MODE=inline).
 *
 * Called by .github/workflows/tick.yml, and once a day by Vercel's cron as a
 * backup. It needs no secret: it takes no input, returns no data, does only
 * what the worker would do anyway, and runs at most once a minute.
 */
export async function GET() {
  if (!isInlineWorker()) {
    return NextResponse.json(
      { success: false, error: "Inline worker is not enabled" },
      { status: 404 }
    );
  }

  const claimed = await claimTick();
  if (claimed) after(runTick);

  return NextResponse.json({ success: true, started: claimed });
}
