import { EventEmitter } from "node:events";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHANNELS, type Channel } from "../core/channels.js";
import { draftLintFacts, lintDraft } from "../core/lint.js";
import { DIGEST_REVISION } from "../core/prompts.js";
import { openDb, schema } from "../infra/db/index.js";
import { blogAddress, blogHost, sourceLabel } from "../shared/blog.js";
import type { Evidence } from "../shared/types.js";
import type { AppContext } from "./context.js";
import { claimJob, completeJob, retryGeneration } from "./jobs.js";
import { applyResult, buildPrompt, introductionJudgment, queueStep, requestedIntroduction } from "./pipeline.js";
import { updateSettings } from "./settings.js";
import { ensurePrepared, pickWeekly, rankForPick } from "./weekly-pick.js";

const TITLE = "SQLite 백업을 자동화하고 배운 것";
const TEXT = "매일 밤 SQLite 파일을 압축해 다른 디스크로 옮깁니다. 복구 시험은 매주 1번 합니다.";
const evidence = (over: Partial<Evidence> = {}): Evidence => ({ repo: "blog:blog.test", repoUrl: "https://blog.test/posts/sqlite", description: TITLE, readmeExcerpt: TEXT, releaseNotes: `Blog post: ${TITLE}\n\n${TEXT}`, ...over });
let ctx: AppContext, id: number;
const setEvidence = (e: Evidence) => ctx.db.update(schema.candidates).set({ evidence: e as unknown as Record<string, unknown> }).where(eq(schema.candidates.id, id)).run();
beforeEach(() => {
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  id = Number(ctx.db.insert(schema.candidates).values({ ownerId: "me", repo: "blog:blog.test", title: TITLE, type: "blog", key: "blog:blog:https://blog.test/posts/sqlite", evidence: evidence() as unknown as Record<string, unknown>, createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
  updateSettings(ctx, "me", { llm: { provider: "local-agent" } });
});
afterEach(() => { ctx.db.$client.close(); });

it("never treats a blog post as the first introduction of a product", () => {
  expect(introductionJudgment(ctx, "me", "blog:blog.test", id)).toBe(false);
  expect(requestedIntroduction(ctx, "me", id, "x", "ko", true)).toBe(false);
  // 예전에 소개로 저장한 초안을 다시 써도 글을 알리는 초안이다.
  ctx.db.insert(schema.drafts).values({ ownerId: "me", candidateId: id, channel: "x", lang: "ko", version: 1, purpose: "introduction", body: "예전 초안", lint: [], status: "proposed", model: "m", createdAt: 1, updatedAt: 1 }).run();
  expect(requestedIntroduction(ctx, "me", id, "x", "ko")).toBe(false);
  expect(buildPrompt(ctx, "me", "draft", id, "x", "ko").draftPurpose).toBe("update");
});

it.each(Object.keys(CHANNELS) as Channel[])("writes a %s draft about the article, not about an internal repository name", (channel) => {
  setEvidence(evidence({ highlights: ["매일 밤 SQLite 파일을 압축해 옮긴다."], highlightsAt: 1 }));
  const { user } = buildPrompt(ctx, "me", "draft", id, channel, "ko");
  expect(user).toContain("## Sharing a blog post");
  expect(user).toContain(`post: https://blog.test/posts/sqlite`);
  expect(user).toContain(TEXT);
  expect(user).not.toMatch(/blog:blog\.test|Public project name|Keep the project name exactly|README|## First introduction|This is an update|## Available changes/);
});

it("keeps repository wording out of the digest and judge prompts", () => {
  const digest = buildPrompt(ctx, "me", "digest", id), judge = buildPrompt(ctx, "me", "judge", id);
  for (const p of [digest, judge]) expect(p.user).not.toMatch(/blog:blog\.test|README|GitHub release history/);
  expect(digest.user.split(TEXT)).toHaveLength(2);
  expect(judge.user).toContain("## Judging a published blog post");
  expect(judge.draftPurpose).toBe("update");
});

it("drafts from the article when the digest is empty, but does not start one automatically from a title alone", () => {
  setEvidence(evidence({ highlights: [], highlightsAt: 1 }));
  expect(() => queueStep(ctx, "me", "draft", id, "x", "ko")).not.toThrow();
  ctx.db.delete(schema.llmJobs).run();
  const judged = { scores: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, reasoning: "읽을 만합니다.", suggestedChannels: ["x"], angle: "복구 시험" };
  expect(applyResult(ctx, "me", { kind: "judge", candidateId: id, model: "m", result: judged }).decision).toBe("draft");
  setEvidence(evidence({ readmeExcerpt: undefined, releaseNotes: undefined, highlights: [], highlightsAt: 1 }));
  expect(applyResult(ctx, "me", { kind: "judge", candidateId: id, model: "m", result: judged }).decision).toBe("ask");
  expect(ctx.db.select().from(schema.judgments).all().at(-1)!.reasoning).toContain("피드");
});

it("never lets the weekly pick write from a title alone, even when the digest repeats the title", () => {
  const now = Date.now();
  updateSettings(ctx, "me", { channelLangs: { x: ["ko"] } });
  ctx.db.update(schema.candidates).set({ createdAt: now, updatedAt: now }).where(eq(schema.candidates.id, id)).run();
  setEvidence(evidence({ readmeExcerpt: undefined, releaseNotes: undefined, highlights: [TITLE], highlightsAt: now }));
  expect(rankForPick(ctx, "me")).toEqual([]);
  expect(pickWeekly(ctx, "me", { background: true })).toBeNull();
  setEvidence(evidence());
  expect(rankForPick(ctx, "me").map((r) => r.id)).toEqual([id]);
  pickWeekly(ctx, "me");
  ctx.db.delete(schema.llmJobs).run();
  setEvidence(evidence({ readmeExcerpt: undefined, releaseNotes: undefined }));
  expect(ensurePrepared(ctx, "me")).toBe(false);
  expect(ctx.db.select().from(schema.llmJobs).all()).toEqual([]);
});

it("rebuilds an older request that treated the post as a product introduction", () => {
  const old = Number(ctx.db.insert(schema.llmJobs).values({ ownerId: "me", kind: "draft", candidateId: id, channel: "x", lang: "ko", system: "old", user: "## First introduction", schemaJson: "{}", meta: { draftPurpose: "introduction" }, executor: "server", status: "failed", createdAt: 1, finishedAt: 2 }).run().lastInsertRowid);
  const job = ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, retryGeneration(ctx, "me", old))).get()!;
  expect(job.user).toContain("## Sharing a blog post");
  expect(job.meta?.draftPurpose).toBe("update");
  ctx.db.delete(schema.llmJobs).run();
  const judged = { scores: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, reasoning: "읽을 만합니다.", suggestedChannels: ["x"], angle: "복구 시험" };
  applyResult(ctx, "me", { kind: "judge", candidateId: id, model: "m", draftPurpose: "introduction", result: judged });
  expect(ctx.db.select().from(schema.judgments).all().at(-1)).toMatchObject({ purpose: null, reasoning: "읽을 만합니다." });
});

it("continues to the requested draft after an empty digest", () => {
  queueStep(ctx, "me", "digest", id, undefined, undefined, { continuation: { targets: [{ channel: "x", lang: "ko" }] } });
  const queued = ctx.db.select().from(schema.llmJobs).get()!;
  const { claimToken } = claimJob(ctx, "me", queued.id, "worker");
  completeJob(ctx, "me", queued.id, { claimToken: claimToken!, resultJson: JSON.stringify({ highlights: [], limitations: [] }) });
  const jobs = ctx.db.select().from(schema.llmJobs).all();
  expect(jobs.map((j) => [j.kind, j.status])).toEqual([["digest", "done"], ["draft", "pending"]]);
});

it("uses the angle chosen for the article, but not one judged as a product introduction", () => {
  setEvidence(evidence({ highlights: ["요점"], highlightsAt: 1, digestRevision: DIGEST_REVISION } as Partial<Evidence>));
  const judgment = (purpose: "introduction" | null) => {
    const jid = Number(ctx.db.insert(schema.judgments).values({ ownerId: "me", candidateId: id, scores: { runnable: 2, numbers: 0, lesson: 2, novelty: 2, audience: 2 }, total: 8, reasoning: "r", angle: "복구해 본 백업", decision: "draft", suggestedChannels: ["x"], model: "m", purpose, createdAt: 2 }).run().lastInsertRowid);
    ctx.db.update(schema.candidates).set({ latestJudgmentId: jid }).where(eq(schema.candidates.id, id)).run();
    return buildPrompt(ctx, "me", "draft", id, "x", "ko").user;
  };
  expect(judgment(null)).toContain("복구해 본 백업");
  expect(judgment("introduction")).not.toContain("복구해 본 백업");
});

it("does not ask for a product name in a blog post draft", () => {
  const facts = draftLintFacts({ title: TITLE, type: "blog", evidence: evidence() }, undefined, "update");
  expect(facts.publicName).toBeUndefined();
  const results = lintDraft("x", undefined, "복구해 보지 않은 백업은 믿기 어렵습니다. 매주 1번 복구를 시험합니다.\n\nhttps://blog.test/posts/sqlite", [], { ...facts, language: "ko" });
  expect(results.filter((r) => !r.ok).map((r) => r.rule)).toEqual([]);
});

it("reads blog names and addresses the way people write them", () => {
  expect(blogHost("blog:blog.test")).toBe("blog.test");
  expect(blogHost("blog-retitle:blog.test")).toBeUndefined();
  expect([sourceLabel("blog:blog.test"), sourceLabel("blog-retitle:blog.test"), sourceLabel("a/b")]).toEqual(["blog.test", "blog.test", "a/b"]);
  expect([" blog.test ", "http://blog.test/rss", "//blog.test", "HTTPS://blog.test"].map(blogAddress)).toEqual(["https://blog.test", "http://blog.test/rss", "https://blog.test", "HTTPS://blog.test"]);
});
