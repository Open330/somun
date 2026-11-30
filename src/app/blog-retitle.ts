import { and, eq } from "drizzle-orm";
import { retitlePrompt, type RetitleBrief } from "../core/retitle.js";
import { schema } from "../infra/db/index.js";
import type { Evidence } from "../shared/types.js";
import { emit, type AppContext } from "./context.js";
import { enqueueJob } from "./pipeline.js";

export type RetitleRequest = { url: string; title: string; description?: string; body: string; lang: string; queries: RetitleBrief["queries"]; frontTerms: string[]; avoid: string[]; targetChars: number };

/**
 * 이미 게시한 블로그 글의 제목 후보를 만든다. 글 원문(Markdown)과 검색어는 요청이 준다. 블로그 HTML을 긁지 않는다.
 * 글감은 RSS 수집과 같은 키(blog:blog:<url>)를 쓴다. 같은 글이면 근거와 요청만 바꾸고 새 글감을 만들지 않는다.
 * 초안은 blog 채널의 retitle 목적으로 저장된다(게시하지 않는다).
 */
export function requestRetitle(ctx: AppContext, ownerId: string, input: RetitleRequest): { candidateId: number; jobId: number } {
  const url = new URL(input.url);
  const key = `blog:blog:${url.href}`;
  const retitle: RetitleBrief = { currentTitle: input.title, currentDescription: input.description, queries: input.queries, frontTerms: input.frontTerms, avoid: input.avoid, targetChars: input.targetChars };
  const now = Date.now();
  const candidateId = ctx.db.$client.transaction(() => {
    const row = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.ownerId, ownerId), eq(schema.candidates.key, key))).get();
    const base = (row?.evidence ?? {}) as Partial<Evidence>;
    const evidence: Evidence = { ...base, repo: `blog:${url.host}`, repoUrl: url.href, description: input.title, readmeForChecks: input.body, readmeTruncated: false, retitle };
    if (row) {
      ctx.db.update(schema.candidates).set({ evidence: evidence as Record<string, unknown>, updatedAt: now }).where(eq(schema.candidates.id, row.id)).run();
      return row.id;
    }
    return Number(ctx.db.insert(schema.candidates).values({ ownerId, type: "blog", title: input.title, repo: evidence.repo, key, evidence: evidence as Record<string, unknown>, status: "new", createdAt: now, updatedAt: now }).run().lastInsertRowid);
  }).immediate();
  emit(ctx, ownerId, { resource: "candidates", id: candidateId });
  const jobId = enqueueJob(ctx, ownerId, "draft", candidateId, "blog", input.lang, retitlePrompt({ title: input.title, type: "blog", evidence: { repo: `blog:${url.host}`, repoUrl: url.href, readmeForChecks: input.body, retitle } }, input.lang));
  return { candidateId, jobId };
}
