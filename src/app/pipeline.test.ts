import { DIGEST_REVISION } from "../core/prompts.js";
import { EventEmitter } from "node:events";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import { noteRepoVisibility } from "./shared-guard.js";
import type { AppContext } from "./context.js";
import { applyResult, buildPrompt, engagementScore, examplesFor, introductionJudgment, introductionTotal, processNewCandidates, queueStep, requestedIntroduction, rubricTotal, SWEEP_BACKOFF_MS, SWEEP_MAX_FAILURES, windowFacts } from "./pipeline.js";
import { retryGeneration } from "./jobs.js";
import { overrideJudgment, setCandidateStatus } from "./candidates.js";
import { GenerationConflictError } from "./context.js";
import { saveDraftEdit } from "./review.js";
import { QUIET_REASON } from "../shared/held.js";
import { updateSettings } from "./settings.js";
import { registerPublication } from "./publications.js";
import { reserveSharedExecution } from "./shared-quota.js";

// 모델을 부르기 직전에 GitHub에 공개 여부를 묻는다. 이 시험의 저장소는 모두 공개다.
vi.mock("./github-access.js", () => ({ githubAccess: async () => ({ gh: { get: async () => ({ private: false }) }, publicOnly: true }) }));

let ctx: AppContext;
let id: number;
beforeEach(() => {
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  for (const owner of ["test", "other"]) noteRepoVisibility(ctx, owner, "vitejs/vite", false);
  id = Number(ctx.db.insert(schema.candidates).values({ ownerId: "test", repo: "vitejs/vite", title: "Dependency maintenance", type: "release", key: "test", evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: [], highlightsAt: 1 }, status: "judged", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
});
afterEach(() => { ctx.db.$client.close(); vi.resetAllMocks(); });

/** 이 저장소를 이미 한 번 게시한 상태. 일반(변경) 기준으로 판단하는 테스트가 쓴다. */
function announced(repo = "vitejs/vite") {
  const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "test", repo, title: "Earlier post", type: "release", key: `earlier-${repo}`, evidence: { repo, repoUrl: `https://github.com/${repo}` }, status: "published", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
  ctx.db.insert(schema.publications).values({ ownerId: "test", candidateId: other, channel: "x", url: "https://x.com/me/status/1", publishedAt: 1 }).run();
}

it.each(["gemini", "local-agent"] as const)("does not enqueue %s drafts when digest found no evidence", (provider) => {
  updateSettings(ctx, "test", { llm: { provider } });
  expect(() => queueStep(ctx, "test", "draft", id, "x", "en")).toThrow(GenerationConflictError);
  expect(ctx.db.select().from(schema.llmJobs).all()).toHaveLength(0);
});

it("builds a draft prompt from concrete evidence", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Handles CRLF code frame positions."], highlightsAt: 1 } }).run();
  const request = buildPrompt(ctx, "test", "draft", id, "x", "en");
  expect(request.user).toContain("Handles CRLF code frame positions.");
  expect(request.user).not.toContain("first person, past tense");
  expect(request.system).toContain("Use only supplied facts");
});

it("keeps digest highlights whose numbers are not in the raw material out of judge and draft", () => {
  ctx.db.update(schema.candidates).set({ status: "new", evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", releaseNotes: "Adds --watch. Cold start is now 120 ms." } }).run();
  applyResult(ctx, "test", { kind: "digest", digestRevision: DIGEST_REVISION, candidateId: id, model: "test", result: { highlights: ["Adds a --watch flag.", "Cold start is 3x faster.", "Cold start is 120 ms."], limitations: [] } });
  const ev = ctx.db.select().from(schema.candidates).get()!.evidence as { highlights: string[]; unverifiedHighlights: { text: string; numbers: string[] }[] };
  expect(ev.highlights).toEqual(["Adds a --watch flag.", "Cold start is 120 ms."]);
  expect(ev.unverifiedHighlights).toEqual([{ text: "Cold start is 3x faster.", numbers: ["3x"] }]);
  const judge = ctx.db.select().from(schema.llmJobs).get()!;
  expect(judge.kind).toBe("judge");
  expect(judge.user).not.toContain("3x");
});

it("does not queue automatic drafts from an empty digest even when the model gives high scores", () => {
  announced();
  updateSettings(ctx, "test", { llm: { provider: "local-agent" } });
  const result = applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "test", result: { scores: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, reasoning: "Publish it", suggestedChannels: ["x"] } });
  expect(result.decision).toBe("ask");
  expect(ctx.db.select().from(schema.llmJobs).all()).toHaveLength(0);
  expect(ctx.db.select().from(schema.judgments).all()[0].reasoning).toContain("변경 근거");
});

it("keeps existing drafts in the review queue after a new judgment", () => {
  ctx.db.update(schema.candidates).set({ status: "drafted" }).run();
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "test", result: { scores: {}, reasoning: "Needs evidence" } });
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("drafted");
  expect(ctx.db.select().from(schema.judgments).get()?.decision).toBe("ask");
});

it.each(["x", "threads", "linkedin", "show_hn", "show_gn", "blog"] as const)("retains evidence warnings when a %s draft is saved", (channel) => {
  const result = applyResult(ctx, "test", { kind: "draft", candidateId: id, channel, lang: "en", model: "fixture", result: { title: "Tool update", body: "Runs 99% faster; API may change. https://github.com/vitejs/vite" } });
  const generated = ctx.db.select().from(schema.drafts).get()!;
  expect(generated.lint.find((r) => r.rule === "numbers_need_review")?.ok).toBe(false);
  expect(generated.lint.find((r) => r.rule === "no_invented_limit")?.ok).toBe(false);
  const saved = saveDraftEdit(ctx, "test", result.draftId!, { title: generated.title ?? undefined, body: generated.body, markCopied: false });
  expect(saved.lint).toEqual(generated.lint);
});

describe("hourly sweep", () => {
  const job = (kind: string, status: string, finishedAt?: number) => ctx.db.insert(schema.llmJobs).values({ ownerId: "test", kind, candidateId: id, system: "s", user: "u", schemaJson: "{}", status, executor: "server", createdAt: 1, finishedAt: finishedAt ?? null }).run();
  beforeEach(() => {
    updateSettings(ctx, "test", { watch: { mode: "auto", recentDays: 30 } });
    ctx.db.update(schema.candidates).set({ status: "new", createdAt: Date.now(), updatedAt: Date.now(), evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite" } }).run();
  });
  const queued = () => ctx.db.select().from(schema.llmJobs).all().filter((j) => j.status === "pending").map((j) => j.kind);

  it("does not spend model calls when all draft targets are disabled", async () => {
    updateSettings(ctx, "test", { channelLangs: { x: [], linkedin: [], show_hn: [], show_gn: [] } });
    expect(await processNewCandidates(ctx)).toBe(0);
    expect(queued()).toEqual([]);
  });

  it("continues with judge instead of digesting again once a digest exists", async () => {
    const at = Date.now();
    ctx.db.update(schema.candidates).set({ updatedAt: at, evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: at, digestRevision: DIGEST_REVISION } }).run();
    expect(await processNewCandidates(ctx)).toBe(1);
    expect(queued()).toEqual(["judge"]);
  });

  it("digests again when new signals were merged after the last digest", async () => {
    const at = Date.now();
    ctx.db.update(schema.candidates).set({ updatedAt: at, evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: at - 60_000 } }).run();
    expect(await processNewCandidates(ctx)).toBe(1);
    expect(queued()).toEqual(["digest"]);
  });

  it("backs off after a recent failure and stops after repeated failures", async () => {
    job("digest", "failed", Date.now() - 60_000);
    expect(await processNewCandidates(ctx)).toBe(0);
    ctx.db.delete(schema.llmJobs).run();
    for (let i = 0; i < SWEEP_MAX_FAILURES; i++) job("digest", "failed", Date.now() - SWEEP_BACKOFF_MS - 60_000);
    expect(await processNewCandidates(ctx)).toBe(0);
    ctx.db.delete(schema.llmJobs).run();
    job("digest", "failed", Date.now() - SWEEP_BACKOFF_MS - 60_000);
    expect(await processNewCandidates(ctx)).toBe(1);
  });

  it("does not queue twice while a job is in flight", async () => {
    job("digest", "pending");
    expect(await processNewCandidates(ctx)).toBe(0);
  });

  it.each(["daily", "pending"])("continues with other owners when one owner's %s capacity is exhausted", async (limit) => {
    ctx.env.geminiKeys = JSON.stringify({ "free-1": "fixture" });
    ctx.env.sharedModelDailyLimit = 1;
    ctx.env.sharedModelPendingLimit = 1;
    if (limit === "daily") reserveSharedExecution(ctx, "test");
    else job("lesson", "pending");
    updateSettings(ctx, "other", { watch: { mode: "auto", recentDays: 30 } });
    const source = ctx.db.select().from(schema.candidates).get()!;
    ctx.db.insert(schema.candidates).values({ ...source, id: undefined, ownerId: "other", key: "other" }).run();
    expect(await processNewCandidates(ctx)).toBe(1);
    const digests = ctx.db.select().from(schema.llmJobs).all().filter((j) => j.kind === "digest");
    expect(digests.map((j) => j.ownerId)).toEqual(["other"]);
    expect(await processNewCandidates(ctx, "test")).toBe(0);
  });
});

it("filters unverified highlights before keeping eight, and checks against the text the digest actually saw", () => {
  ctx.db.update(schema.candidates).set({ status: "new", evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", releaseNotes: "New notes after a later collect." } }).run();
  const bad = Array.from({ length: 3 }, (_, i) => `Claim ${i} is 3x faster.`);
  const good = [..."abcdefg"].map((c) => `Change ${c} without numbers.`);
  applyResult(ctx, "test", { kind: "digest", digestRevision: DIGEST_REVISION, candidateId: id, model: "t", promptText: "## Release notes\nCold start went from 800ms to 200ms.", result: { highlights: [...bad, ...good, "Cold start went from 800 ms to 200 ms."], limitations: [] } });
  const ev = ctx.db.select().from(schema.candidates).get()!.evidence as { highlights: string[]; unverifiedHighlights: unknown[] };
  expect(ev.highlights).toHaveLength(8);
  expect(ev.highlights).toContain("Cold start went from 800 ms to 200 ms.");
  expect(ev.unverifiedHighlights).toHaveLength(3);
});

it("stores the judge's angle separately from its reasoning", () => {
  announced();
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: {}, reasoning: "Plain verdict.", angle: "The flag nobody asked for" } });
  expect(ctx.db.select().from(schema.judgments).get()).toMatchObject({ reasoning: "Plain verdict.", angle: "The flag nobody asked for" });
  expect(buildPrompt(ctx, "test", "draft", id, "x", "en").user).toContain("The flag nobody asked for");
});

it("joins a pending judge instead of failing when only the account language changed", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  const first = queueStep(ctx, "test", "judge", id);
  updateSettings(ctx, "test", { ui: { locale: "en" } });
  expect(queueStep(ctx, "test", "judge", id)).toBe(first);
});

it("keeps a first introduction until the repository is published on that channel", () => {
  expect(buildPrompt(ctx, "test", "draft", id, "linkedin", "ko").user).toContain("## First introduction");
  ctx.db.insert(schema.publications).values({ ownerId: "test", candidateId: id, channel: "x", url: "https://x.com/a/status/1", publishedAt: 1 }).run();
  expect(buildPrompt(ctx, "test", "draft", id, "linkedin", "ko").user).toContain("## First introduction");
  expect(buildPrompt(ctx, "test", "draft", id, "x", "ko").draftPurpose).toBe("update");
});

it("keeps copies separate from confirmed publications", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  expect(buildPrompt(ctx, "test", "judge", id).user).toContain("## Introducing the project to new readers");
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "en", model: "t", result: { body: "Draft body" } });
  expect(buildPrompt(ctx, "test", "draft", id, "linkedin", "ko").user).toContain("## First introduction");
  ctx.db.update(schema.drafts).set({ copiedAt: 2 }).run();
  expect(buildPrompt(ctx, "test", "judge", id).user).toContain("## Introducing the project to new readers");
  expect(buildPrompt(ctx, "test", "draft", id, "linkedin", "ko").user).toContain("## First introduction");
  registerPublication(ctx, "test", { candidateId: id, channel: "x" });
  expect(buildPrompt(ctx, "test", "draft", id, "x", "ko").draftPurpose).toBe("update");
  expect(buildPrompt(ctx, "test", "draft", id, "linkedin", "ko").draftPurpose).toBe("introduction");
});

it("uses confirmed posting even when the corrected posting time predates the linked introduction", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: {}, angle: "Introduce vite for the first time", reasoning: "Intro" } });
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "ko", draftPurpose: "introduction", model: "t", result: { body: "Intro" } });
  const draftId = ctx.db.select().from(schema.drafts).get()!.id;
  registerPublication(ctx, "test", { candidateId: id, draftId, channel: "x", publishedAt: Date.now() - 86400e3 });
  const prompt = buildPrompt(ctx, "test", "draft", id, "x", "ko");
  expect(prompt.draftPurpose).toBe("update");
  expect(prompt.user).not.toContain("Introduce vite for the first time");
  expect(buildPrompt(ctx, "test", "draft", id, "linkedin", "ko").draftPurpose).toBe("introduction");
});

it("does not use the new-channel introduction angle for an already announced channel's update", () => {
  updateSettings(ctx, "test", { channelLangs: { x: ["ko"], linkedin: ["ko"] } });
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  registerPublication(ctx, "test", { candidateId: id, channel: "x", publishedAt: Date.now() - 86400e3 });
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: {}, reasoning: "Introduce", angle: "Introduce vite to a new audience" } });
  const update = buildPrompt(ctx, "test", "draft", id, "x", "ko");
  expect(update.draftPurpose).toBe("update");
  expect(update.user).not.toContain("Introduce vite to a new audience");
  expect(buildPrompt(ctx, "test", "draft", id, "linkedin", "ko").draftPurpose).toBe("introduction");
});

it("redrafts the same channel as an update once publication is confirmed, and retries stale introductions as updates", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "en", model: "t", result: { body: "Intro" }, draftPurpose: "introduction" });
  expect(requestedIntroduction(ctx, "test", id, "x", "en")).toBe(true);
  // 같은 채널의 다시 쓰기가 실패한 뒤 실제 게시를 확인한다.
  const failed = queueStep(ctx, "test", "draft", id, "x", "en", { introduction: true, instruction: "Make it shorter" });
  const linkedin = queueStep(ctx, "test", "draft", id, "linkedin", "ko", { introduction: true });
  ctx.db.update(schema.llmJobs).set({ status: "failed", finishedAt: Date.now(), createdAt: Date.now() - 1000 }).run();
  registerPublication(ctx, "test", { candidateId: id, channel: "x" });
  expect(requestedIntroduction(ctx, "test", id, "x", "en")).toBe(false);
  expect(buildPrompt(ctx, "test", "draft", id, "x", "en").user).not.toContain("## First introduction");
  const retried = retryGeneration(ctx, "test", failed);
  const job = ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, retried)).get();
  expect(job?.meta?.draftPurpose).toBe("update");
  expect(job?.user).not.toContain("## First introduction");
  // 편집 지시는 다시 만든 프롬프트에도 남는다.
  expect(job?.user).toContain("Make it shorter");
  // 다른 채널(LinkedIn)은 X에서 알린 것으로 소개된 것이 아니다. 첫 소개 그대로 다시 시도한다.
  const linkedinRetry = ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, retryGeneration(ctx, "test", linkedin))).get();
  expect(linkedinRetry?.meta?.draftPurpose).toBe("introduction");
  // 명시한 첫 소개는 그대로 따른다.
  expect(requestedIntroduction(ctx, "test", id, "x", "en", true)).toBe(true);
});

it("tells the introduction judge not to call an established project a first release", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  expect(buildPrompt(ctx, "test", "judge", id).user).toContain("never call it a first release");
});


it("honors an explicit introduction despite publication history and an old change angle", () => {
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: {}, reasoning: "Update", angle: "Only discuss the latest patch" } });
  ctx.db.insert(schema.publications).values({ ownerId: "test", candidateId: id, channel: "x", url: "https://x.com/a/status/1", publishedAt: 1 }).run();
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "en", model: "t", result: { body: "Previous update draft" } });
  const prompt = buildPrompt(ctx, "test", "draft", id, "x", "en", { introduction: true, instruction: "Keep it short" });
  expect(prompt.user).toContain("## First introduction");
  expect(prompt.user).toContain("Keep it short");
  expect(prompt.user).not.toContain("Only discuss the latest patch");
  expect(prompt.user).not.toContain("Previous update draft");
  expect(prompt.system).toContain("leave installation requirements, supported OS or versions, hardware and pricing to the linked page");
});

it("scales the weighted rubric to 10 so raising a weight does not lower the bar", () => {
  const scores = { runnable: 2, numbers: 0, lesson: 0, novelty: 2, audience: 2 };
  const ones = { runnable: 1, numbers: 1, lesson: 1, novelty: 1, audience: 1 };
  expect(rubricTotal(scores, ones)).toBe(6);
  // 예전 방식이면 2배 가중치로 합이 12가 되어 근거 없는 글감도 초안 기준을 넘었다.
  expect(rubricTotal(scores, { ...ones, runnable: 2, novelty: 2, audience: 2, numbers: 2, lesson: 2 })).toBe(6);
  expect(rubricTotal(scores, { ...ones, numbers: 3 })).toBe(4.3);
  expect(rubricTotal(scores, { runnable: 0, numbers: 0, lesson: 0, novelty: 0, audience: 0 })).toBe(0);
});

it("tells drafts which releases a window spans and which PRs are not released yet", () => {
  const sig = (kind: string, ref: string, title: string, at: number, payload: Record<string, unknown> = {}) =>
    ctx.db.insert(schema.signals).values({ ownerId: "test", sourceId: 1, kind, repo: "vitejs/vite", ref, title, payload, occurredAt: at, candidateId: id }).run();
  sig("release", "r1", "vite v0.8.55", 1000, { tag: "v0.8.55" });
  sig("release", "r2", "vite v0.8.56", 2000, { tag: "v0.8.56" });
  sig("pr_merged", "p1", "Add dashboard rail", 1500);
  sig("pr_merged", "p2", "Native app tab dragging", 3000);
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", version: "v0.8.56", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  const user = buildPrompt(ctx, "test", "draft", id, "x", "en", { introduction: false }).user;
  expect(user).toContain("releases in this window: v0.8.55, v0.8.56");
  expect(user).toContain("merged after v0.8.56, not in any release yet");
  expect(user).toContain("- Native app tab dragging");
  expect(user).not.toContain("- Add dashboard rail");
});

it("drops an introduction-era angle from update drafts and marks unreleased highlights", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag.", "(unreleased) Mac app tab dragging."], highlightsAt: 1 } }).run();
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: {}, reasoning: "r", angle: "Introduce vite to new readers" } });
  // 첫 소개 초안은 판단의 각도를 쓰지 않는다(README·프로필이 근거다).
  expect(buildPrompt(ctx, "test", "draft", id, "x", "en").user).not.toContain("Introduce vite to new readers");
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "en", model: "t", result: { body: "Intro" }, draftPurpose: "introduction" });
  registerPublication(ctx, "test", { candidateId: id, channel: "x" });
  const update = buildPrompt(ctx, "test", "draft", id, "x", "en").user;
  expect(update).not.toContain("Introduce vite to new readers");
  expect(update).toContain("Items marked (unreleased) are merged on main");
  expect(update).toContain("This says NOTHING about production deployment");
});

it("shows the judge what the editor overrode, including deferring a draft verdict", () => {
  announced();
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: { runnable: 2, numbers: 1, lesson: 1, novelty: 1, audience: 2 }, reasoning: "r" } });
  ctx.db.update(schema.candidates).set({ status: "judged" }).run();
  setCandidateStatus(ctx, "test", id, "deferred");
  const user = buildPrompt(ctx, "test", "judge", id).user;
  expect(user).toContain("The editor overrode these past judgments");
  expect(user).toContain('"Dependency maintenance": you said draft (7/10; runnable 2, numbers 1, lesson 1, novelty 1, audience 2) → editor chose defer (deferred by editor)');
  // 보류를 풀면 번복이 아니다.
  setCandidateStatus(ctx, "test", id, "judged");
  expect(buildPrompt(ctx, "test", "judge", id).user).not.toContain("The editor overrode");
  expect(ctx.db.select().from(schema.feedback).all()).toHaveLength(0);
  // 초안이 있는 글감을 미루는 것은 번복으로 남기지 않는다.
  ctx.db.update(schema.candidates).set({ status: "drafted" }).run();
  setCandidateStatus(ctx, "test", id, "deferred");
  expect(buildPrompt(ctx, "test", "judge", id).user).not.toContain("The editor overrode");
});

it("drafts one target automatically: the judge's first everyday pick, else its launch pick, else the least-posted everyday channel", () => {
  updateSettings(ctx, "test", { channelLangs: { x: ["en", "ko"], linkedin: ["ko"], threads: ["ko"], show_hn: ["en"], show_gn: ["ko"] }, ui: { locale: "ko" } });
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  const judge = (suggestedChannels: string[]) => applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, reasoning: "r", suggestedChannels } });
  const drafted = () => ctx.db.select().from(schema.llmJobs).all().filter((j) => j.kind === "draft").map((j) => `${j.channel}/${j.lang}`);
  judge(["linkedin", "x"]);
  expect(drafted()).toEqual(["linkedin/ko"]);
  // 출시용 채널과 일상 채널을 함께 골랐으면 일상 채널, 출시용 채널만 골랐으면 그 채널.
  ctx.db.delete(schema.llmJobs).run();
  judge(["show_gn", "threads", "x"]);
  expect(drafted()).toEqual(["threads/ko"]);
  ctx.db.delete(schema.llmJobs).run();
  judge(["show_gn"]);
  expect(drafted()).toEqual(["show_gn/ko"]);
  // 판단이 고른 채널이 없으면 가장 덜 올린 일상 채널 하나. 언어는 화면 언어를 우선한다. 출시용 채널은 고르지 않는다.
  ctx.db.delete(schema.llmJobs).run();
  for (const ch of ["linkedin", "threads", "threads"]) ctx.db.insert(schema.publications).values({ ownerId: "test", candidateId: id, channel: ch, url: `https://example.test/${ch}/${Math.random()}`, publishedAt: 2 }).run();
  judge([]);
  expect(drafted()).toEqual(["x/ko"]);
});

it("does not call release housekeeping PRs unreleased work", () => {
  const sig = (kind: string, ref: string, title: string, at: number, payload: Record<string, unknown> = {}) =>
    ctx.db.insert(schema.signals).values({ ownerId: "test", sourceId: 1, kind, repo: "vitejs/vite", ref, title, payload, occurredAt: at, candidateId: id }).run();
  sig("release", "r1", "vite v0.6.0", 1000, { tag: "v0.6.0" });
  sig("pr_merged", "p1", "chore(release): 0.6.0 is out", 1200);
  sig("pr_merged", "p2", "Add grouped session views", 3000);
  ctx.db.update(schema.candidates).set({ title: "vitejs/vite v0.6.0" }).run();
  expect(windowFacts(ctx, "test", id).unreleasedPrTitles).toEqual(["Add grouped session views"]);
  // 정리 PR이 아닌 일반 PR은 이름에 release·build가 있어도 미릴리스 작업이다.
  sig("pr_merged", "p3", "fix: release file handles on shutdown", 3100);
  sig("pr_merged", "p4", "build: drop Node 18 support", 3200);
  expect(windowFacts(ctx, "test", id).unreleasedPrTitles).toEqual(["Add grouped session views", "fix: release file handles on shutdown", "build: drop Node 18 support"]);
});

it("keeps an editor-deferred candidate deferred when running drafts finish, but sends drafts of a judge-deferred one to review", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, reasoning: "r" } });
  setCandidateStatus(ctx, "test", id, "deferred");
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "en", model: "t", deferred: true, result: { body: "Draft" } });
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("deferred");
  // 판단이 보류한 글감에 사용자가 초안을 요청하면 검수 대기로 간다.
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: { runnable: 2, numbers: 1, lesson: 0, novelty: 1, audience: 1 }, reasoning: "r" } });
  ctx.db.update(schema.candidates).set({ status: "deferred" }).run();
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "en", model: "t", result: { body: "Draft 2" } });
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("drafted");
});

it("keeps a candidate deferred when it was archived and restored before", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 } }).run();
  applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, reasoning: "r" } });
  const status = () => ctx.db.select().from(schema.candidates).get()?.status;
  overrideJudgment(ctx, "test", id, "drop", "not_worth");
  expect(status()).toBe("dropped");
  setCandidateStatus(ctx, "test", id, "judged");
  setCandidateStatus(ctx, "test", id, "deferred");
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "en", model: "t", deferred: true, result: { body: "Draft" } });
  expect(status()).toBe("deferred");
  // 보관했던 사유는 피드백에 그대로 남는다.
  expect(ctx.db.select().from(schema.feedback).all().map((f) => f.reason)).toEqual(["not_worth", "other"]);
});

it("marks jobs queued by the automatic sweep as background work", async () => {
  updateSettings(ctx, "test", { watch: { mode: "auto", recentDays: 30 } });
  ctx.db.update(schema.candidates).set({ status: "new", updatedAt: Date.now() }).run();
  await processNewCandidates(ctx, "test");
  const job = ctx.db.select().from(schema.llmJobs).get();
  expect(job?.meta?.background).toBe(true);
});

it("marks PRs after the repo's latest release as unreleased even when that release sits on another candidate", () => {
  const sig = (kind: string, ref: string, title: string, at: number, cand: number | null, payload: Record<string, unknown> = {}) =>
    ctx.db.insert(schema.signals).values({ ownerId: "test", sourceId: 1, kind, repo: "vitejs/vite", ref, title, payload, occurredAt: at, candidateId: cand }).run();
  const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "test", repo: "vitejs/vite", title: "vitejs/vite v0.6.0", type: "release", key: "old", evidence: { repo: "vitejs/vite", repoUrl: "u" }, status: "dropped", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
  sig("release", "r", "vitejs/vite v0.6.0", 1000, other, { tag: "v0.6.0" });
  sig("pr_merged", "p1", "Add grouped session views", 2000, id);
  sig("pr_merged", "p0", "Old fix", 500, id);
  ctx.db.update(schema.candidates).set({ title: "vitejs/vite (2026-W40)" }).where(eq(schema.candidates.id, id)).run();
  expect(windowFacts(ctx, "test", id).unreleasedPrTitles).toEqual(["Add grouped session views"]);
});

it("does not let a late backport on an older line become the unreleased cutoff", () => {
  const sig = (kind: string, ref: string, title: string, at: number, cand: number | null, payload: Record<string, unknown> = {}) =>
    ctx.db.insert(schema.signals).values({ ownerId: "test", sourceId: 1, kind, repo: "vitejs/vite", ref, title, payload, occurredAt: at, candidateId: cand }).run();
  sig("release", "r8", "vitejs/vite v8.4.0", 1000, null, { tag: "v8.4.0" });
  sig("release", "r7", "vitejs/vite v7.3.5", 3000, null, { tag: "v7.3.5" });
  sig("pr_merged", "p1", "Main work", 2000, id);
  ctx.db.update(schema.candidates).set({ title: "vitejs/vite (2026-W40)" }).where(eq(schema.candidates.id, id)).run();
  expect(windowFacts(ctx, "test", id).unreleasedPrTitles).toEqual(["Main work"]);
});


it("uses stored profile edit provenance for introduction capabilities without changing the profile", () => {
  const profile = { what: "Recorder", audience: "Developers", why: "", claims: ["Private sync across devices"], stage: "beta", limitations: [], naming: "recorder", avoid: [] };
  ctx.db.insert(schema.repoProfiles).values({ ownerId: "test", repo: "vitejs/vite", readmeHash: "fixed", profile, model: "test", createdAt: 1, updatedAt: 1 }).run();
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", readmeForChecks: "Records audio. Sync, when enabled, uses personal iCloud." } }).run();
  const before = ctx.db.select().from(schema.repoProfiles).get();
  expect(buildPrompt(ctx, "test", "draft", id, "threads", "ko", { introduction: true }).user).not.toContain(profile.claims[0]);
  expect(ctx.db.select().from(schema.repoProfiles).get()).toEqual(before);
  ctx.db.update(schema.repoProfiles).set({ edits: { claims: ["An explicitly edited claim"] } }).run();
  expect(buildPrompt(ctx, "test", "draft", id, "threads", "ko", { introduction: true }).user).toContain("An explicitly edited claim");
});

describe("never-announced projects are judged as introductions", () => {
  const modest = { runnable: 1, numbers: 0, lesson: 0, novelty: 2, audience: 1 };
  const judge = (scores: Record<string, number>) => applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", result: { scores, reasoning: "r", suggestedChannels: ["x"] } });
  beforeEach(() => {
    ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Fixes a typo."], highlightsAt: 1 } }).run();
  });

  it("scores only runnable, novelty and audience on the same 10-point scale", () => {
    const w = { runnable: 1, numbers: 1, lesson: 1, novelty: 1, audience: 1 };
    expect(introductionTotal(modest, w)).toBe(6.7);
    expect(rubricTotal(modest, w)).toBe(4);
    expect(introductionTotal({ ...modest, numbers: 2, lesson: 2 }, w)).toBe(6.7);
  });

  it("drafts a modest window of a never-announced repo instead of deferring it as a small update", () => {
    const result = judge(modest);
    expect(result).toMatchObject({ decision: "draft", total: 6.7 });
    const row = ctx.db.select().from(schema.judgments).get()!;
    expect(row.purpose).toBe("introduction");
    const draft = ctx.db.select().from(schema.llmJobs).all().find((j) => j.kind === "draft")!;
    expect(draft.meta?.draftPurpose).toBe("introduction");
  });

  it("keeps the change rubric once the repo has a publication on any channel", () => {
    announced();
    expect(judge(modest)).toMatchObject({ decision: "defer", total: 4 });
    expect(ctx.db.select().from(schema.judgments).get()!.purpose).toBeNull();
  });

  it("does not turn an empty digest into ask for an introduction", () => {
    ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: [], highlightsAt: 1 } }).run();
    expect(judge(modest).decision).toBe("draft");
    expect(ctx.db.select().from(schema.judgments).get()!.reasoning).toBe("r");
  });

  it("rests when a release only updates dependencies or docs, even before the first introduction", () => {
    ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", version: "v2.0.4", releaseNotes: "- Bump dev dependencies\n- Fix a typo in the docs", upkeepOnly: true, highlights: [], highlightsAt: 1 } }).run();
    expect(judge({ ...modest, runnable: 2, novelty: 2, audience: 2 })).toMatchObject({ decision: "ask" });
    const row = ctx.db.select().from(schema.judgments).get()!;
    expect(row).toMatchObject({ purpose: null, angle: null, scores: { novelty: 0 } });
    expect(row.reasoning).toBe(QUIET_REASON[0]);
    expect(ctx.db.select().from(schema.llmJobs).all().filter((j) => j.kind === "draft")).toHaveLength(0);
    // 직접 시키면 소개 글을 쓴다.
    const asked = applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", requested: true, result: { scores: modest, reasoning: "r", suggestedChannels: ["x"] } });
    expect(asked.decision).toBe("draft");
    expect(ctx.db.select().from(schema.llmJobs).all().find((j) => j.kind === "draft")?.meta?.draftPurpose).toBe("introduction");
  });

  it.each([
    [["- Bump dev dependencies", "- Fix a typo in the docs"], ["chore(deps): bump vite from 7.1 to 7.2"], "ask"],
    [["- chore: update dependencies", "- chore: bump vite from 7.1 to 7.2"], [], "ask"],
    [["- chore: update dependencies", "- build: add Windows binaries"], [], "draft"],
    [["- Bump dev dependencies", "- Fix a typo in the parser output"], ["Update the output format from v1 to v2"], "draft"],
    [["- Bump dev dependencies", "- New `--json` option"], [], "draft"],
    [["- build: add Windows binaries"], [], "draft"],
    [[], ["chore: initial release", "docs: add README"], "draft"],
    [[], [], "draft"],
  ])("reads upkeep from the names when the digest is unsure: %j %j", (notes, mergedPrTitles, decision) => {
    ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", releaseNotes: notes.join("\n"), mergedPrTitles, upkeepOnly: false, highlights: [], highlightsAt: 1 } }).run();
    expect(judge(modest).decision).toBe(decision);
  });

  it.each([
    ["a new repository", "new-repo", { upkeepOnly: true }],
    ["a release that also passed a star milestone", "release", { upkeepOnly: true, milestones: [{ metric: "stars", threshold: 100, at: 1 }] }],
    ["the candidate made to introduce a newly added repository", "release", { upkeepOnly: true, introductionSeed: true }],
    ["a release whose changes were already in the profile", "release", { upkeepOnly: false }],
    ["a release digested before this field existed", "release", {}],
  ])("still introduces %s when the digest comes back empty", (_name, type, extra) => {
    ctx.db.update(schema.candidates).set({ type: type as "release", evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", releaseNotes: "- Tidy", highlights: [], highlightsAt: 1, ...extra } }).run();
    expect(judge(modest).decision).toBe("draft");
    expect(ctx.db.select().from(schema.judgments).get()!.purpose).toBe("introduction");
  });

  it("stores whether the digest found only upkeep, and only when it says so", () => {
    for (const [upkeepOnly, saved] of [[true, true], [false, false], ["true", false], [undefined, false]] as const) {
      applyResult(ctx, "test", { kind: "digest", digestRevision: DIGEST_REVISION, candidateId: id, model: "t", result: { highlights: [], limitations: [], upkeepOnly } });
      expect((ctx.db.select().from(schema.candidates).get()!.evidence as { upkeepOnly?: boolean }).upkeepOnly).toBe(saved);
    }
  });

  it("does not offer a first introduction for a quiet release of an announced repo", () => {
    announced();
    ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", releaseNotes: "- Bump dev dependencies", upkeepOnly: true, highlights: [], highlightsAt: 1 } }).run();
    expect(judge(modest).decision).toBe("ask");
    expect(ctx.db.select().from(schema.judgments).get()!.reasoning).not.toContain("처음 소개");
  });

  it("does not call a release quiet when its findings only failed the number check", () => {
    ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", releaseNotes: "- Faster start", highlights: [], unverifiedHighlights: [{ text: "3x faster", numbers: ["3x"] }], highlightsAt: 1 } }).run();
    expect(judge(modest).decision).toBe("draft");
  });

  it("drops a stage the sources never state from the digest limitations", () => {
    const digest = (readme: string, extra: object = {}) => {
      ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", readmeForChecks: readme, ...extra } }).run();
      applyResult(ctx, "test", { kind: "digest", digestRevision: DIGEST_REVISION, candidateId: id, model: "t", result: { highlights: ["Adds a flag."], limitations: ["beta 단계입니다.", "systemd timer는 읽지 못합니다."] } });
      return (ctx.db.select().from(schema.candidates).get()!.evidence as { limitations?: string[] }).limitations;
    };
    expect(digest("systemd timer는 아직 읽지 못합니다.")).toEqual(["systemd timer는 읽지 못합니다."]);
    expect(digest("Reads the alpha channel. An experimental flag exists.")).toEqual(["systemd timer는 읽지 못합니다."]);
    expect(digest("This is a beta. systemd timer는 아직 읽지 못합니다.")).toEqual(["beta 단계입니다.", "systemd timer는 읽지 못합니다."]);
    expect(digest("Plain.", { version: "v2.0.0-beta1" })).toEqual(["beta 단계입니다.", "systemd timer는 읽지 못합니다."]);
    expect(digest("Plain.", { version: "v1.0.0-beta.2" })).toEqual(["beta 단계입니다.", "systemd timer는 읽지 못합니다."]);
    // 필터가 생기기 전에 저장된 요약의 한계는 다시 분석하면 바뀐다. README의 한계는 그대로 둔다.
    expect(digest("Plain.", { limitations: ["beta 단계입니다."], limitationsSource: "digest" })).toEqual(["systemd timer는 읽지 못합니다."]);
    expect(digest("Plain.", { limitations: ["No Windows."], limitationsSource: "readme" })).toEqual(["No Windows."]);
  });

  it("leaves the introduction to an existing live introduction draft on another candidate", () => {
    const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "test", repo: "vitejs/vite", title: "Earlier window", type: "release", key: "earlier", evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite" }, status: "drafted", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
    const draft = Number(ctx.db.insert(schema.drafts).values({ ownerId: "test", candidateId: other, channel: "x", lang: "en", version: 1, purpose: "introduction", body: "b", lint: [], status: "proposed", model: "m", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
    expect(introductionJudgment(ctx, "test", "vitejs/vite", id)).toBe(false);
    expect(judge(modest).decision).toBe("defer");
    // 그 소개 초안을 버리면 다시 소개 기준으로 본다.
    ctx.db.update(schema.drafts).set({ status: "dropped" }).where(eq(schema.drafts.id, draft)).run();
    expect(introductionJudgment(ctx, "test", "vitejs/vite", id)).toBe(true);
    // 다른 저장소의 소개 초안은 상관없다.
    expect(introductionJudgment(ctx, "test", "other/repo", id)).toBe(true);
  });

  it("counts a queued introduction draft of another candidate as taking the introduction", () => {
    const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "test", repo: "vitejs/vite", title: "Other window", type: "release", key: "other", evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 }, status: "judged", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
    // 다른 글감의 판단이 먼저 끝나 소개 초안 작업이 대기 중이다(아직 초안은 없다).
    applyResult(ctx, "test", { kind: "judge", candidateId: other, model: "t", result: { scores: modest, reasoning: "r", suggestedChannels: ["x"] } });
    expect(ctx.db.select().from(schema.llmJobs).all().filter((j) => j.kind === "draft")).toHaveLength(1);
    expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(0);
    expect(introductionJudgment(ctx, "test", "vitejs/vite", id)).toBe(false);
    expect(judge(modest).decision).toBe("defer");
    expect(ctx.db.select().from(schema.llmJobs).all().filter((j) => j.kind === "draft")).toHaveLength(1);
    // 그 작업이 실패하면 자리를 비운다.
    ctx.db.update(schema.llmJobs).set({ status: "failed" }).where(eq(schema.llmJobs.kind, "draft")).run();
    expect(introductionJudgment(ctx, "test", "vitejs/vite", id)).toBe(true);
  });

  it("keeps the rubric of the prompt the model saw when another candidate takes the introduction meanwhile (Codex on #92)", () => {
    const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "test", repo: "vitejs/vite", title: "Other window", type: "release", key: "other2", evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds a flag."], highlightsAt: 1 }, status: "judged", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
    // 두 판단 프롬프트가 모두 소개 기준으로 만들어졌다.
    expect(buildPrompt(ctx, "test", "judge", id).draftPurpose).toBe("introduction");
    expect(buildPrompt(ctx, "test", "judge", other).draftPurpose).toBe("introduction");
    const project = { runnable: 2, numbers: 0, lesson: 0, novelty: 2, audience: 2 };
    applyResult(ctx, "test", { kind: "judge", candidateId: other, model: "t", draftPurpose: "introduction", result: { scores: project, reasoning: "r", suggestedChannels: ["x"] } });
    const result = applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", draftPurpose: "introduction", result: { scores: project, reasoning: "r", suggestedChannels: ["x"] } });
    // 소개 기준 점수는 소개 기준으로 계산하고(10점), 소개 초안은 하나만 만든다.
    expect(result).toMatchObject({ decision: "draft", total: 10 });
    expect(ctx.db.select().from(schema.llmJobs).all().filter((j) => j.kind === "draft")).toHaveLength(1);
    const row = ctx.db.select().from(schema.judgments).all().find((j) => j.candidateId === id)!;
    expect(row.purpose).toBe("introduction");
    expect(row.reasoning).toContain("다른 글감이 소개 초안을 맡고");
    // 일반 기준 프롬프트로 판단한 결과는 일반 기준으로 계산한다.
    expect(buildPrompt(ctx, "test", "judge", id).draftPurpose).toBe("update");
    expect(applyResult(ctx, "test", { kind: "judge", candidateId: id, model: "t", draftPurpose: "update", result: { scores: modest, reasoning: "r" } })).toMatchObject({ decision: "defer", total: 4 });
  });

  it("asks the judge for the introduction rubric only when the decision will use it", () => {
    expect(buildPrompt(ctx, "test", "judge", id).user).toContain("## Introducing the project to new readers");
    const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "test", repo: "vitejs/vite", title: "Earlier window", type: "release", key: "earlier2", evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite" }, status: "drafted", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
    ctx.db.insert(schema.drafts).values({ ownerId: "test", candidateId: other, channel: "x", lang: "en", version: 1, purpose: "introduction", body: "b", lint: [], status: "proposed", model: "m", createdAt: 1, updatedAt: 1 }).run();
    expect(buildPrompt(ctx, "test", "judge", id).user).not.toContain("## Introducing the project to new readers");
  });

  it("tells the judge an overridden introduction verdict used the introduction rubric", () => {
    judge(modest);
    ctx.db.update(schema.candidates).set({ status: "judged" }).run();
    setCandidateStatus(ctx, "test", id, "deferred");
    expect(buildPrompt(ctx, "test", "judge", id).user).toContain("you said draft (6.7/10 on the introduction rubric (runnable, novelty, audience only);");
  });
});

it("tells the introduction judge not to lower novelty for a long release history", () => {
  const user = buildPrompt(ctx, "test", "judge", id).user;
  expect(user).toContain("## Introducing the project to new readers");
  expect(user).toContain("A long release history does not lower novelty here.");
});

describe("voice examples keep the best-performing authored post", () => {
  const authored = (n: number, stats?: Record<string, number>) => {
    const draft = Number(ctx.db.insert(schema.drafts).values({ ownerId: "test", candidateId: id, channel: "x", lang: "en", version: n, body: `draft ${n}`, lint: [], status: "copied", model: "m", createdAt: n, updatedAt: n }).run().lastInsertRowid);
    ctx.db.insert(schema.examples).values({ ownerId: "test", channel: "x", lang: "en", body: `post ${n}`, source: "edited", draftId: draft, active: true, createdAt: n }).run();
    if (stats) ctx.db.insert(schema.publications).values({ ownerId: "test", candidateId: id, draftId: draft, channel: "x", url: `https://x.com/me/status/${n}`, publishedAt: n, manualStats: stats }).run();
  };

  it("scores engagement per view when views are recorded, else by reactions", () => {
    expect(engagementScore({ views: 1000, likes: 30, reposts: 10 })).toBe(0.04);
    expect(engagementScore({ likes: 5 })).toBe(5);
    expect(engagementScore({ comments: 3 } as never)).toBeUndefined();
    expect(engagementScore(undefined)).toBeUndefined();
  });

  it("puts an older post with the best engagement in the last slot", () => {
    authored(1, { views: 500, likes: 40 });
    authored(2, { views: 5000, likes: 50 });
    authored(3); authored(4); authored(5);
    expect(examplesFor(ctx, "test", "x", "en", 4).map((e) => e.body)).toEqual(["post 5", "post 4", "post 1"]);
  });

  it("keeps the newest posts when nothing has engagement recorded", () => {
    for (const n of [1, 2, 3, 4]) authored(n);
    expect(examplesFor(ctx, "test", "x", "en", 4).map((e) => e.body)).toEqual(["post 4", "post 3", "post 2"]);
  });
});

it("keeps the source scope of the prompt the model saw when a README arrives before completion (Codex on #97)", () => {
  const pr = { number: 1, title: "Export", body: "Cloud export works only when the export flag is enabled.", url: "https://github.com/vitejs/vite/pull/1" };
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds export."], highlightsAt: 1, mergedPrDetails: [pr] } }).run();
  const jobId = queueStep(ctx, "test", "draft", id, "x", "en", { introduction: true });
  expect(ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, jobId)).get()!.meta?.sourceScope).toBeUndefined();
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds export."], highlightsAt: 1, mergedPrDetails: [pr], readmeForChecks: "# Vite\n\nVite serves files." } }).run();
  applyResult(ctx, "test", { kind: "draft", candidateId: id, channel: "x", lang: "en", model: "t", result: { body: "vite exports notes to the cloud. https://github.com/vitejs/vite" }, draftPurpose: "introduction" });
  const draft = ctx.db.select().from(schema.drafts).get()!;
  expect(draft.sourceScope).toBeNull();
  expect(draft.lint.find((l) => l.rule === "source_conditions_need_review")?.ok).toBe(false);
  // README가 있을 때 만든 기본 소개 프롬프트는 범위를 작업에 남긴다.
  const scoped = queueStep(ctx, "test", "draft", id, "x", "ko", { introduction: true });
  expect(ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, scoped)).get()!.meta?.sourceScope).toBe("readme");
});

it("keeps the stored source scope when a failed introduction draft is retried (Codex on #97)", () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "vitejs/vite", repoUrl: "https://github.com/vitejs/vite", highlights: ["Adds export."], highlightsAt: 1, readmeForChecks: "# Vite\n\nVite serves files." } }).run();
  const jobId = queueStep(ctx, "test", "draft", id, "x", "en", { introduction: true });
  ctx.db.update(schema.llmJobs).set({ status: "failed", error: "temporary", finishedAt: Date.now() }).where(eq(schema.llmJobs.id, jobId)).run();
  const retry = retryGeneration(ctx, "test", jobId);
  expect(ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, retry)).get()!.meta?.sourceScope).toBe("readme");
});
