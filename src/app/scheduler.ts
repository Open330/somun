import { Cron } from "croner";
import { collectAll } from "./collect.js";
import type { AppContext } from "./context.js";
import { processNewCandidates } from "./pipeline.js";
import { sendWeeklySummaries } from "./notify.js";
import { pickWeeklyAll, prepareWeeklyPicks } from "./weekly-pick.js";
import { refreshReactions } from "./reactions.js";
import { pruneFinishedJobs } from "./jobs.js";
import { pruneInstallRecords } from "./connectors.js";
import { refreshVisibility } from "./shared-guard.js";

/** 예약 작업의 한 단계. 실패는 기록하고 넘어간다: 한 단계의 예외가 다음 단계를 건너뛰게 하거나 프로세스를 내리면 안 된다. */
export async function step(ctx: AppContext, name: string, run: () => Promise<void> | void): Promise<void> {
  try { await run(); }
  catch (err) { ctx.log.error({ step: name, err: err instanceof Error ? err.message : String(err) }, "scheduled step failed"); }
}

/** 매일 수집 → (수집 안에서) 다이제스트·판단·초안. 기본 00:00 UTC = 09:00 KST. */
export function startScheduler(ctx: AppContext, pattern: string): { stop: () => void } {
  const daily = new Cron(pattern, { protect: true, timezone: "UTC" }, async () => {
    await step(ctx, "collect", async () => {
      ctx.log.info("scheduled collect start");
      const r = await collectAll(ctx);
      ctx.log.info({ sources: Object.keys(r).length }, "scheduled collect done");
    });
    await step(ctx, "reactions", async () => {
      const k = await refreshReactions(ctx);
      if (k) ctx.log.info({ n: k }, "reactions refreshed");
    });
    await step(ctx, "prune", () => {
      const pruned = pruneFinishedJobs(ctx) + pruneInstallRecords(ctx);
      if (pruned) ctx.log.info({ n: pruned }, "finished job prompts and install records pruned");
    });
  });
  // 공개 여부는 메모리에만 있다. 다시 시작한 뒤 화면 안내와 예시 고르기가 다음 정리를 기다리지 않게 한다.
  void step(ctx, "visibility", () => refreshVisibility(ctx));
  // 쿼터에 막혀 남은 new 후보를 매시간 다시 태운다 (키 쿨다운이 풀리면 이어진다).
  const sweep = new Cron("7 * * * *", { protect: true, timezone: "UTC" }, () => step(ctx, "sweep", async () => {
    await refreshVisibility(ctx);
    const n = await processNewCandidates(ctx);
    if (n) ctx.log.info({ n }, "hourly sweep processed new candidates");
    const p = prepareWeeklyPicks(ctx);
    if (p) ctx.log.info({ n: p }, "hourly sweep prepared weekly picks");
  }));
  // 월요일 09:30 KST = 00:30 UTC. 매일 수집(00:00 UTC)과 공유 한도 초기화 뒤에 이번 주 한 편을 고르고 초안 하나를 준비한다.
  const pick = new Cron("30 0 * * 1", { protect: true, timezone: "UTC" }, () => step(ctx, "weekly-pick", () => {
    const n = pickWeeklyAll(ctx);
    if (n) ctx.log.info({ n }, "weekly picks chosen");
  }));
  // 월요일 10:00 KST = 01:00 UTC. 주간 요약(이번 주 한 편을 고른 뒤).
  const weekly = new Cron("0 1 * * 1", { protect: true, timezone: "UTC" }, () => step(ctx, "weekly", async () => {
    const n = await sendWeeklySummaries(ctx);
    if (n) ctx.log.info({ n }, "weekly summaries sent");
  }));
  return { stop: () => { daily.stop(); sweep.stop(); pick.stop(); weekly.stop(); } };
}
