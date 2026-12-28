import type { MiddlewareHandler } from "hono";
import type { AppContext } from "../app/context.js";
import { processNewCandidates } from "../app/pipeline.js";
import { noteVisit, outsideRequest, regionOf, withRegion } from "../app/shared-guard.js";
import { prepareWeeklyPicks } from "../app/weekly-pick.js";
import type { AuthVars } from "./auth.js";

/** 막혀 있던 예약 작업을 이제 돌릴 수 있게 됐을 때 다음 매시간 정리를 기다리지 않고 잇는다. */
export function resumeBackground(ctx: AppContext, ownerId: string): void {
  outsideRequest(() => void processNewCandidates(ctx, ownerId).then(() => { prepareWeeklyPicks(ctx); }).catch((err: Error) => ctx.log.warn({ err: err.message }, "resuming background work failed")));
}

/**
 * 요청이 온 지역을 이 요청의 처리에만 쓴다. 국가 코드는 Cloudflare가 붙인 CF-IPCountry에서 읽고 저장하거나 기록하지 않는다.
 * 계정마다 마지막 접속에서 공유 모델을 쓸 수 있었는지만 메모리에 남겨 예약 작업이 쓴다. 로그인 확인 뒤에 둔다.
 */
export function regionMiddleware(ctx: AppContext): MiddlewareHandler<{ Variables: AuthVars }> {
  let warned = false;
  return async (c, next) => {
    if (!ctx.env.publicService) return next();
    const header = c.req.header("CF-IPCountry");
    if (!header && !warned) { warned = true; ctx.log.warn("requests arrive without CF-IPCountry: the shared model stays off for them"); }
    const region = regionOf(header), ownerId = c.get("ownerId");
    // 서버를 다시 시작했거나 오랜만에 접속했다. 지역을 몰라 쉬던 예약 작업을 잇는다.
    if (noteVisit(ctx, ownerId, region)) resumeBackground(ctx, ownerId);
    return withRegion(region, next);
  };
}
