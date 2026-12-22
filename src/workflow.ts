import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { rebuildHistory } from "./history";
import { ingestLifecycle, ingestSource, recordFailure } from "./ingest";
import { LIFECYCLE_SOURCES, SOURCES } from "./sources";
import { rebuildSnapshot } from "./snapshot";
import { pushTelegram } from "./telegram";

const SOURCE_STEP = { retries: { limit: 2, delay: "1 minute", backoff: "exponential" }, timeout: "2 minutes" } as const;

/**
 * One full scan. Every source is its own step, so each gets its own CPU budget
 * (10 ms on Workers Free) and retries, and one bad source cannot stop the others.
 */
export class CatchupRun extends WorkflowEntrypoint<Env, { mode?: "snapshot" } | undefined> {
  override async run(event: WorkflowEvent<{ mode?: "snapshot" } | undefined>, step: WorkflowStep): Promise<{ ok: number; failed: string[] }> {
    const now = event.timestamp.getTime();
    const failed: string[] = [];

    // The local agent posted new analyses: rebuild the page only, without fetching any source.
    if (event.payload?.mode === "snapshot") {
      await step.do("snapshot", () => rebuildSnapshot(this.env, now));
      // New brief or urgent stories go out to Telegram; a channel failure never undoes the page.
      try {
        const sent = await step.do("telegram", { retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "1 minute" }, () => pushTelegram(this.env, now));
        console.log(JSON.stringify({ event: "telegram", ...sent }));
      } catch (e) {
        console.warn(JSON.stringify({ event: "telegram_failed", error: e instanceof Error ? e.message : String(e) }));
      }
      return { ok: 0, failed };
    }

    for (const source of SOURCES) {
      try {
        await step.do(`ingest ${source.id}`, SOURCE_STEP, () => ingestSource(this.env, source, now));
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        failed.push(source.id);
        await step.do(`record failure ${source.id}`, () => recordFailure(this.env, source, now, message));
      }
    }

    for (const source of LIFECYCLE_SOURCES) {
      try {
        await step.do(`lifecycle ${source.id}`, SOURCE_STEP, () => ingestLifecycle(this.env, source, now));
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        failed.push(source.id);
        await step.do(`record failure ${source.id}`, () => recordFailure(this.env, source, now, message));
      }
    }

    await step.do("snapshot", () => rebuildSnapshot(this.env, now));
    await step.do("history", () => rebuildHistory(this.env, now));
    return { ok: SOURCES.length - failed.length, failed };
  }
}
