import { randomUUID } from "node:crypto";
import { retitlePrompt, type RetitleBrief } from "../core/retitle.js";
import { schema } from "../infra/db/index.js";
import type { Evidence } from "../shared/types.js";
import { emit, type AppContext } from "./context.js";
import { enqueueJob } from "./pipeline.js";

/** blog: 아래에 둔다. 시작 때 옛 글감 병합(migrateLegacyCandidates)은 repo:·blog: 키를 건드리지 않는다. 요청마다 uuid로 나뉜다. */
export const RETITLE_KEY_PREFIX = "blog:retitle:";

export type RetitleRequest = { url: string; title: string; description?: string; body: string; lang: string; queries: RetitleBrief["queries"]; frontTerms: string[]; avoid: string[]; targetChars: number };

/**
 * 이미 게시한 블로그 글의 제목 후보를 만든다. 글 원문(Markdown)과 검색어는 요청이 준다. 블로그 HTML을 긁지 않는다.
 * 요청마다 글감을 하나 만든다. 그 글감의 근거가 곧 이 요청이라, 다시 쓰기·보정·저장 검사가 같은 요청 내용을 본다(RSS 글감과 키를 나누지 않는다).
 * 상태는 drafted로 둬서 자동 처리(processNewCandidates)가 일반 블로그 개요를 만들지 않게 하고, 주간 고르기(rankForPick)·보정(worthRepairing)도 이 글감을 건너뛴다. 글감 생성과 작업 등록은 함께 커밋되거나 함께 취소된다.
 * 초안은 blog 채널의 retitle 목적으로 저장된다(게시하지 않는다).
 */
export function requestRetitle(ctx: AppContext, ownerId: string, input: RetitleRequest): { candidateId: number; jobId: number } {
  const url = new URL(input.url);
  const retitle: RetitleBrief = { currentTitle: input.title, currentDescription: input.description, queries: input.queries, frontTerms: input.frontTerms, avoid: input.avoid, targetChars: input.targetChars };
  // repo는 RSS 글감(blog:<host>)과 나눈다. 보관한 제목 요청이 그 호스트의 RSS 판단 피드백(repoDropCount)에 섞이지 않는다.
  const evidence: Evidence = { repo: `blog-retitle:${url.host}`, repoUrl: url.href, description: input.title, readmeForChecks: input.body, readmeTruncated: false, retitle };
  const now = Date.now();
  const result = ctx.db.$client.transaction(() => {
    const candidateId = Number(ctx.db.insert(schema.candidates).values({ ownerId, type: "blog", title: input.title, repo: evidence.repo, key: `${RETITLE_KEY_PREFIX}${url.href}#${randomUUID()}`, evidence: evidence as Record<string, unknown>, status: "drafted", createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const jobId = enqueueJob(ctx, ownerId, "draft", candidateId, "blog", input.lang, retitlePrompt({ title: input.title, type: "blog", evidence }, input.lang));
    return { candidateId, jobId };
  }).immediate();
  emit(ctx, ownerId, { resource: "candidates", id: result.candidateId });
  return result;
}
