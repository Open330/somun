import { runLlm, type LlmRequest, type LlmResult } from "../infra/llm/providers.js";
import type { LlmConfig } from "../shared/types.js";
import type { AppContext } from "./context.js";
import { keyPoolOps } from "./keys.js";
import { llmCallOptions } from "./llm-gateway.js";
import { guardsModelEndpoint } from "./net-policy.js";
import { assertSharedCall, SharedModelBlockedError } from "./shared-guard.js";
import { reserveSharedExecution, SharedQuotaError } from "./shared-quota.js";

/**
 * 서버가 모델을 부르는 단 하나의 길. 공유 모델이면 저장소 공개 여부와 지역을 확인하고 한도를 잡은 뒤에만 요청한다.
 * app에서 runLlm을 직접 부르지 않는다(shared-guard.test.ts가 확인한다).
 */
export async function callModel(ctx: AppContext, ownerId: string, config: LlmConfig, req: LlmRequest, kind: "digest" | "judge" | "draft", opts: { repos: (string | undefined)[]; admitted?: boolean; background?: boolean; signal?: AbortSignal }): Promise<LlmResult> {
  await assertSharedCall(ctx, ownerId, config, opts);
  reserveSharedExecution(ctx, ownerId, Date.now(), config, { background: opts.background });
  return runLlm(config, req, kind, keyPoolOps(ctx), ctx.env.geminiKeys, opts.signal, { guardBaseUrl: guardsModelEndpoint(ctx, ownerId, config), ...llmCallOptions(ctx, ownerId) });
}

/** 요청을 보내기 전에 막은 실패. 사용량으로 세지 않는다. */
export const notSent = (err: unknown): boolean => err instanceof SharedQuotaError || err instanceof SharedModelBlockedError;
