import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DIGEST_REVISION } from "../core/prompts.js";
import { openDb, schema } from "../infra/db/index.js";
import { runLlm } from "../infra/llm/providers.js";
import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { getCandidateDetail, overrideJudgment } from "./candidates.js";
import type { AppContext } from "./context.js";
import { processServerJob } from "./generation-worker.js";
import { generationStatus, retryGeneration } from "./jobs.js";
import { modelAvailability } from "./keys.js";
import { queueLesson } from "./learning.js";
import { buildPrompt, processNewCandidates, queueStep } from "./pipeline.js";
import { updateSettings } from "./settings.js";
import { checkVisibility, knownVisibility, noteRepoVisibility, noteVisit, refreshVisibility, REGION_MEMORY_MS, regionBlock, regionOf, SharedModelBlockedError, withRegion } from "./shared-guard.js";
import { pickWeekly, prepareWeeklyPicks } from "./weekly-pick.js";

vi.mock("../infra/llm/providers.js", async (original) => ({ ...(await original<typeof import("../infra/llm/providers.js")>()), runLlm: vi.fn() }));

const ME = "me";
let ctx: AppContext;
/** 가짜 GitHub. 값이 없는 저장소는 404. */
let github: Record<string, boolean | "down">;
let asked: string[];
let cid: number;
let logs: string;

const add = (repo: string, over: Partial<typeof schema.candidates.$inferInsert> = {}) => Number(ctx.db.insert(schema.candidates).values({
  ownerId: ME, repo, title: `Work on ${repo}`, type: "release", key: `${repo}-${Math.random()}`, status: "judged", createdAt: Date.now(), updatedAt: Date.now(),
  evidence: { repo, repoUrl: `https://github.com/${repo}`, highlights: ["Fixes CRLF positions."], highlightsAt: Date.now(), digestRevision: DIGEST_REVISION }, ...over,
}).run().lastInsertRowid);
const jobs = () => ctx.db.select().from(schema.llmJobs).all();
const job = (id: number) => ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, id)).get()!;
const drain = async () => { for (let i = 0; i < 20 && (await processServerJob(ctx)); i++); };
const calls = () => vi.mocked(runLlm).mock.calls.length;

beforeEach(() => {
  github = { "me/open": false, "me/closed": true }; asked = []; logs = "";
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const repo = /\/repos\/([^/]+\/[^/?]+)$/.exec(String(input instanceof Request ? input.url : input))?.[1] ?? "";
    asked.push(repo);
    const found = github[repo];
    if (found === "down") throw new TypeError("offline");
    return found === undefined ? new Response("{}", { status: 404 }) : Response.json({ full_name: repo, private: found });
  }));
  vi.mocked(runLlm).mockReset().mockImplementation(async (_cfg, _req, kind) => ({
    provider: "gemini", model: "m", text: "", inputTokens: 1, outputTokens: 1,
    json: kind === "digest" ? { highlights: ["Fixes CRLF positions."], limitations: [] } : kind === "judge" ? { scores: { runnable: 2, numbers: 1, lesson: 1, novelty: 1, audience: 1 }, reasoning: "Useful fix.", angle: "CRLF positions", decision: "draft", suggestedChannels: ["x"] } : { title: "", body: "Fixes CRLF positions. https://github.com/me/open" },
  }) as unknown as Awaited<ReturnType<typeof runLlm>>);
  ctx = { db: openDb(":memory:"), log: pino({ level: "debug" }, { write: (line: string) => { logs += line; } }), env: { githubToken: "synthetic", geminiKeys: JSON.stringify({ "free-1": "synthetic" }), introductionEditor: false, introPipeline: false }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  updateSettings(ctx, ME, { channelLangs: { x: ["ko"], linkedin: [], show_hn: [], show_gn: [] }, ui: { locale: "ko" } });
  cid = add("me/closed");
});
afterEach(() => {
  // 어디에서 접속했는지는 어느 경로로도 로그와 작업 기록에 남지 않는다.
  // 헤더가 한 번도 오지 않았다는 경고는 접속한 사람과 무관하다.
  const kept = logs.replaceAll("without CF-IPCountry", "") + JSON.stringify(ctx.db.select().from(schema.llmJobs).all().map((j) => j.error));
  vi.unstubAllGlobals(); ctx.db.$client.close();
  expect(kept).not.toMatch(/europe|unknown_region|유럽|국가|EEA|country/i);
});

it("calls a model from one place only", () => {
  const importers = readdirSync("src/app").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && /import \{[^}]*\brunLlm\b/.test(readFileSync(`src/app/${f}`, "utf8")));
  expect(importers).toEqual(["model-call.ts"]);
});

describe("private repositories", () => {
  it.each([["private", "me/closed", "shared_private"], ["missing or hidden", "me/gone", "shared_unknown_repo"], ["unreachable", "me/down", "shared_unknown_repo"], ["not a repository name", "somewhere", "shared_unknown_repo"]])("stops right before the call when the repository is %s", async (_name, repo, error) => {
    github["me/down"] = "down";
    const id = queueStep(ctx, ME, "draft", add(repo), "x", "ko");
    await drain();
    expect(job(id)).toMatchObject({ status: "failed", error });
    expect(calls()).toBe(0);
    expect(ctx.usage.record).not.toHaveBeenCalled();
    expect(ctx.db.select().from(schema.appState).all().filter((r) => r.key.startsWith("shared_quota:"))).toEqual([]);
  });

  it("calls the model for a repository GitHub says is public", async () => {
    const id = queueStep(ctx, ME, "draft", add("me/open"), "x", "ko");
    await drain();
    expect(job(id).status).toBe("done");
    expect(calls()).toBeGreaterThan(0);
  });

  it("stops a waiting job when the repository turned private, and keeps what was already saved", async () => {
    const open = add("me/open");
    queueStep(ctx, ME, "draft", open, "x", "ko");
    await drain();
    const before = calls();
    const id = queueStep(ctx, ME, "draft", open, "x", "ko");
    github["me/open"] = true;
    await drain();
    expect(job(id).error).toBe("shared_private");
    expect(calls()).toBe(before);
    const detail = getCandidateDetail(ctx, ME, open);
    expect(detail.sharedBlocked).toBe("private");
    expect(detail.drafts).toHaveLength(1);
    // 이제 아는 이유로는 작업을 만들지 않는다.
    expect(() => queueStep(ctx, ME, "draft", open, "x", "ko")).toThrow(SharedModelBlockedError);
    expect(() => retryGeneration(ctx, ME, id)).toThrow(expect.objectContaining({ message: "shared_private", shown: expect.stringContaining("비공개 저장소") }));
    expect(generationStatus(ctx, ME, open)[0].error).toContain("본인 AI 키");
  });

  it("does not run jobs that were queued without the check, and rebuilds them on retry", async () => {
    const open = add("me/open");
    const id = queueStep(ctx, ME, "draft", open, "x", "ko");
    ctx.db.update(schema.llmJobs).set({ meta: null, user: "old prompt with someone else's private example" }).run();
    await drain();
    expect(job(id).error).toBe("shared_recheck");
    expect(calls()).toBe(0);
    const again = retryGeneration(ctx, ME, id);
    expect(job(again).user).not.toContain("private example");
    await drain();
    expect(job(again).status).toBe("done");
  });

  it("leaves other repositories' content out unless they are known to be public", async () => {
    const open = add("me/open"), example = (repo: string, body: string) => {
      const candidateId = add(repo);
      const draftId = Number(ctx.db.insert(schema.drafts).values({ ownerId: ME, candidateId, channel: "x", lang: "ko", version: 1, body, lint: [], status: "copied", model: "t", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
      ctx.db.insert(schema.examples).values({ ownerId: ME, channel: "x", lang: "ko", body, draftId, source: "edited", createdAt: 1 } as typeof schema.examples.$inferInsert).run();
    };
    example("me/closed", "SECRET-EXAMPLE"); example("me/other", "OTHER-EXAMPLE"); example("me/unseen", "UNSEEN-EXAMPLE");
    github["me/other"] = false;
    noteRepoVisibility(ctx, ME, "me/closed", true); noteRepoVisibility(ctx, ME, "me/other", false);
    const prompt = buildPrompt(ctx, ME, "draft", open, "x", "ko");
    expect(prompt.user + prompt.system).toContain("OTHER-EXAMPLE");
    expect(prompt.user + prompt.system).not.toMatch(/SECRET-EXAMPLE|UNSEEN-EXAMPLE/);
    // 넣은 뒤 그 저장소가 비공개가 되면 호출 직전에 멈춘다.
    const id = queueStep(ctx, ME, "draft", open, "x", "ko");
    expect(job(id).meta?.shared?.repos).toEqual(["me/other"]);
    github["me/other"] = true;
    await drain();
    expect(job(id).error).toBe("shared_recheck");
    expect(calls()).toBe(0);
    // 본인 키를 쓰면 전부 쓴다.
    updateSettings(ctx, ME, { llm: { provider: "gemini", apiKey: "own" } });
    expect(buildPrompt(ctx, ME, "draft", open, "x", "ko").user).toContain("SECRET-EXAMPLE");
  });

  it("treats examples saved before their origin was recorded as private until the story proves otherwise", () => {
    const open = add("me/open"), closed = add("me/closed"), other = add("me/other");
    noteRepoVisibility(ctx, ME, "me/closed", true); noteRepoVisibility(ctx, ME, "me/other", false);
    const example = (body: string, over: Partial<typeof schema.examples.$inferInsert>) => ctx.db.insert(schema.examples).values({ ownerId: ME, channel: "x", lang: "ko", body, source: "edited", active: true, createdAt: Date.UTC(2026, 8, 1), ...over }).run();
    const text = () => buildPrompt(ctx, ME, "draft", open, "x", "ko");
    example("OLD-NOTED", { note: `candidate ${closed} v2` });
    example("OLD-UNNOTED", { source: "approved" });
    example("DELETED-STORY", { note: "candidate 9999 v1", createdAt: Date.now() });
    expect(text().user).not.toMatch(/OLD-|DELETED/);
    example("OLD-PUBLIC", { note: `candidate ${other} v1` });
    example("HAND-WRITTEN", { source: "approved", createdAt: Date.now() });
    expect(text().user).toContain("OLD-PUBLIC");
    expect(text().user).toContain("HAND-WRITTEN");
    expect(text().otherRepos).toEqual(["me/other"]);
    ctx.db.delete(schema.examples).where(eq(schema.examples.body, "OLD-PUBLIC")).run();
    updateSettings(ctx, ME, { llm: { provider: "gemini", apiKey: "own" } });
    ctx.db.delete(schema.examples).where(eq(schema.examples.body, "HAND-WRITTEN")).run();
    expect(text().user).toContain("OLD-UNNOTED");
  });

  it("checks only the repositories whose content is in the prompt", async () => {
    const open = add("me/open");
    for (let i = 1; i <= 12; i++) {
      github[`me/r${i}`] = false; noteRepoVisibility(ctx, ME, `me/r${i}`, false);
      const candidateId = add(`me/r${i}`);
      const draftId = Number(ctx.db.insert(schema.drafts).values({ ownerId: ME, candidateId, channel: "x", lang: "ko", version: 1, body: "b", lint: [], status: "copied", model: "t", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
      ctx.db.insert(schema.examples).values({ ownerId: ME, channel: "x", lang: "ko", body: `BODY-${i}-`, draftId, source: "edited", active: true, createdAt: i }).run();
    }
    const id = queueStep(ctx, ME, "draft", open, "x", "ko");
    expect(job(id).meta?.shared?.repos).toEqual(["me/r12", "me/r11", "me/r10"]);
    expect(job(id).user).not.toContain("BODY-9-");
    delete github["me/r1"];
    await drain();
    expect(job(id).status).toBe("done");
    expect(asked).not.toContain("me/r1");
  });

  it("does not use an override note whose number belongs to another story's judgment", () => {
    const open = add("me/open"), fresh = add("me/closed");
    noteRepoVisibility(ctx, ME, "me/open", false); noteRepoVisibility(ctx, ME, "me/closed", true);
    const judge = (id: number, why: string | null) => ctx.db.insert(schema.judgments).values({ id, ownerId: ME, candidateId: open, scores: {}, total: 1, reasoning: "r", decision: "ask", suggestedChannels: [], model: "t", overriddenDecision: why ? "draft" : null, overrideReason: why, createdAt: 1 } as typeof schema.judgments.$inferInsert).run();
    judge(fresh, "another reason"); judge(fresh + 100, "PUBLIC-NOTE");
    ctx.db.insert(schema.feedback).values({ ownerId: ME, targetType: "judgment", targetId: String(fresh + 100), reason: "other", note: "PUBLIC-NOTE", createdAt: 1 }).run();
    overrideJudgment(ctx, ME, fresh, "draft", "other", "SECRET-NOTE"); // 판단이 없어 글감 번호로 남는다
    const text = () => buildPrompt(ctx, ME, "judge", open).user;
    expect(text()).toContain("PUBLIC-NOTE");
    expect(text()).not.toContain("SECRET-NOTE");
    updateSettings(ctx, ME, { llm: { provider: "gemini", apiKey: "own" } });
    expect(text()).toContain("SECRET-NOTE");
  });

  it("reads every account's stories again while another account waits for GitHub", async () => {
    ctx.db.delete(schema.candidates).run();
    const own = "own"; for (const id of [ME, own]) updateSettings(ctx, id, { watch: { mode: "auto", recentDays: 30 }, channelLangs: { x: ["ko"] } });
    updateSettings(ctx, own, { llm: { provider: "gemini", apiKey: "own" } });
    add("me/open", { status: "new" }); const moved = add("me/closed", { ownerId: own, status: "new" });
    const sweep = processNewCandidates(ctx);
    ctx.db.update(schema.candidates).set({ status: "drafted" }).where(eq(schema.candidates.id, moved)).run();
    expect(await sweep).toBe(1);
    expect(jobs().map((j) => j.ownerId)).toEqual([ME]);
  });

  it("reads the story and settings again after asking GitHub", async () => {
    updateSettings(ctx, ME, { watch: { mode: "auto", recentDays: 30 } });
    ctx.db.delete(schema.candidates).run();
    for (const change of [() => { ctx.db.update(schema.candidates).set({ status: "drafted" }).run(); }, () => { updateSettings(ctx, ME, { watch: { mode: "manual", recentDays: 30 } }); }]) {
      ctx.db.delete(schema.candidates).run();
      const repo = `me/open${Math.random().toString(36).slice(2)}`; github[repo] = false; add(repo, { status: "new" });
      const sweep = processNewCandidates(ctx); // GitHub의 답을 기다리는 동안
      change();
      expect(await sweep).toBe(0);
      expect(asked).toContain(repo);
      expect(jobs()).toEqual([]);
    }
  });

  it("keeps private titles out of the judge prompt", () => {
    const open = add("me/open"), closed = add("me/closed", { title: "SECRET-TITLE" });
    ctx.db.insert(schema.publications).values({ ownerId: ME, candidateId: closed, channel: "x", url: "https://x.com/a/1", publishedAt: Date.now() } as typeof schema.publications.$inferInsert).run();
    const jid = Number(ctx.db.insert(schema.judgments).values({ ownerId: ME, candidateId: closed, scores: {}, total: 1, reasoning: "r", decision: "ask", suggestedChannels: [], model: "t", overriddenDecision: "draft", overrideReason: "SECRET-WHY", createdAt: 1 } as typeof schema.judgments.$inferInsert).run().lastInsertRowid);
    ctx.db.insert(schema.feedback).values({ ownerId: ME, targetType: "judgment", targetId: String(jid), reason: "other", note: "SECRET-NOTE", createdAt: 1 } as unknown as typeof schema.feedback.$inferInsert).run();
    const text = () => { const p = buildPrompt(ctx, ME, "judge", open); return p.user + p.system; };
    expect(text()).not.toContain("SECRET");
    noteRepoVisibility(ctx, ME, "me/closed", false);
    expect(text()).toContain("SECRET-TITLE");
  });

  it("does not queue scheduled work or weekly drafts for them, and picks up again with the owner's key", async () => {
    updateSettings(ctx, ME, { watch: { mode: "auto", recentDays: 30 } });
    ctx.db.update(schema.candidates).set({ status: "new" }).run();
    expect(await processNewCandidates(ctx)).toBe(0);
    pickWeekly(ctx, ME, { background: true });
    expect(prepareWeeklyPicks(ctx)).toBe(0);
    await drain();
    expect(jobs()).toEqual([]);
    expect(calls()).toBe(0);
    updateSettings(ctx, ME, { llm: { provider: "gemini", apiKey: "own" } });
    expect(await processNewCandidates(ctx)).toBe(1);
    await drain();
    expect(calls()).toBeGreaterThan(0);
  });

  it("applies to single-user servers too, and never to the owner's key or the local agent", async () => {
    updateSettings(ctx, ME, { llm: { provider: "gemini", apiKey: "own" } });
    const id = queueStep(ctx, ME, "draft", cid, "x", "ko");
    await drain();
    expect(job(id).status).toBe("done");
    expect(asked).toEqual([]);
    updateSettings(ctx, ME, { llm: { provider: "local-agent" } });
    expect(job(queueStep(ctx, ME, "draft", cid, "x", "ko"))).toMatchObject({ executor: "local", status: "pending" });
  });

  it("keeps blog material usable without asking GitHub", async () => {
    expect(await checkVisibility(ctx, ME, "blog:example.com")).toBe("public");
    expect(await checkVisibility(ctx, ME, undefined)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("learns the visibility of known repositories ahead of time", async () => {
    await refreshVisibility(ctx);
    expect(knownVisibility(ctx, ME, "Me/Closed")).toBe("private");
  });
});

describe("regions", () => {
  beforeEach(() => { ctx.env.publicService = true; updateSettings(ctx, ME, { sharedModelAdultAt: 1 }); cid = add("me/open"); });

  it("reads the country code", () => {
    expect(["DE", "is", "LI", "NO", "GB", "CH", "GR", "RE"].map(regionOf)).toEqual(Array(8).fill("europe"));
    expect(["KR", "US", "TR", "UA", "RS"].map(regionOf)).toEqual(Array(5).fill("ok"));
    expect([undefined, "", "XX", "T1", "KOR"].map(regionOf)).toEqual(Array(5).fill("unknown_region"));
  });

  it("refuses requests from Europe and from unknown places, and says so before asking", () => {
    for (const region of ["europe", "unknown_region"] as const) withRegion(region, () => {
      expect(() => queueStep(ctx, ME, "draft", cid, "x", "ko")).toThrow(SharedModelBlockedError);
      expect(modelAvailability(ctx, ME).blocked).toBe(region);
    });
    withRegion("ok", () => expect(modelAvailability(ctx, ME).blocked).toBeUndefined());
    updateSettings(ctx, ME, { llm: { provider: "gemini", apiKey: "own" } });
    withRegion("europe", () => { expect(modelAvailability(ctx, ME).blocked).toBeUndefined(); queueStep(ctx, ME, "draft", cid, "x", "ko"); });
  });

  it("finishes the whole chain of a request made from an allowed place", async () => {
    ctx.db.update(schema.candidates).set({ status: "new" }).run();
    withRegion("ok", () => queueStep(ctx, ME, "digest", cid, undefined, undefined, { continuation: { targets: [{ channel: "x", lang: "ko" }] } }));
    await drain();
    expect(jobs().map((j) => j.error)).toEqual(jobs().map(() => null));
    expect(jobs().map((j) => j.kind)).toContain("draft");
  });

  it("runs scheduled work only while the last visit allowed it", async () => {
    updateSettings(ctx, ME, { watch: { mode: "auto", recentDays: 30 } });
    ctx.db.update(schema.candidates).set({ status: "new" }).run();
    expect(await processNewCandidates(ctx)).toBe(0);
    const now = Date.now();
    expect(noteVisit(ctx, ME, "ok", now)).toBe(true);
    expect(noteVisit(ctx, ME, "ok", now)).toBe(false);
    expect(noteVisit(ctx, ME, "unknown_region", now)).toBe(false);
    expect(regionBlock(ctx, ME, now + REGION_MEMORY_MS)).toBeUndefined();
    expect(regionBlock(ctx, ME, now + REGION_MEMORY_MS + 1)).toBe("unknown_region");
    expect(await processNewCandidates(ctx)).toBe(1);
    noteVisit(ctx, ME, "europe", now);
    await drain();
    // 넣은 뒤 유럽에서 접속했다. 예약 작업은 부르기 직전에 다시 확인한다.
    expect(jobs()[0]).toMatchObject({ meta: { background: true }, error: "shared_region" });
    expect(calls()).toBe(0);
  });

  it("checks the region again at every stage of scheduled work and never stores which one it was", async () => {
    updateSettings(ctx, ME, { watch: { mode: "auto", recentDays: 30 } });
    ctx.db.update(schema.candidates).set({ status: "new" }).run();
    noteVisit(ctx, ME, "ok");
    expect(await processNewCandidates(ctx, ME)).toBe(1);
    await processServerJob(ctx);
    expect(jobs().map((j) => [j.kind, j.status])).toEqual([["judge", "done"], ["draft", "pending"]]);
    const sent = calls();
    noteVisit(ctx, ME, "europe");
    await drain();
    expect(calls()).toBe(sent);
    expect(jobs().at(-1)).toMatchObject({ kind: "draft", status: "failed", error: "shared_region" });
    // 다시 시도는 이용자의 요청이다. 그때의 접속으로 확인하고, 화면에 보이는 이유도 저장한 코드에서 나라를 알 수 없다.
    const shown = generationStatus(ctx, ME, cid).map((j) => j.error).filter(Boolean).join();
    expect(shown).toContain("다시 시도하면");
    expect(shown).not.toMatch(/유럽|국가/);
    const retried = withRegion("ok", () => retryGeneration(ctx, ME, jobs().at(-1)!.id));
    expect(job(retried).meta?.shared?.scheduled).toBeUndefined();
    await drain();
    expect(calls()).toBeGreaterThan(sent);
    expect(jobs().at(-1)).toMatchObject({ kind: "draft", status: "done" });
  });

  it("logs a neutral reason when an edit made from Europe is not studied", () => {
    const draftId = Number(ctx.db.insert(schema.drafts).values({ ownerId: ME, candidateId: cid, channel: "x", lang: "ko", version: 1, body: "b", lint: [], status: "copied", model: "t", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
    withRegion("europe", () => expect(queueLesson(ctx, ME, { draftId, candidateId: cid, channel: "x", lang: "ko", before: "before", after: "after" })).toBeUndefined());
    expect(logs).toContain("shared_region");
    expect(jobs()).toEqual([]);
  });

  it("asks for the age check before any use of the shared model, scheduled work included", async () => {
    const id = withRegion("ok", () => queueStep(ctx, ME, "draft", cid, "x", "ko"));
    updateSettings(ctx, ME, { sharedModelAdultAt: undefined, watch: { mode: "auto", recentDays: 30 } });
    noteVisit(ctx, ME, "ok");
    expect(modelAvailability(ctx, ME).blocked).toBe("age");
    withRegion("europe", () => expect(modelAvailability(ctx, ME).blocked).toBe("europe"));
    ctx.db.update(schema.candidates).set({ status: "new" }).run();
    await drain();
    expect(job(id).error).toBe("shared_age");
    ctx.db.delete(schema.llmJobs).run();
    expect(await processNewCandidates(ctx)).toBe(0);
    pickWeekly(ctx, ME, { background: true }); prepareWeeklyPicks(ctx);
    await drain();
    expect(calls()).toBe(0);
    updateSettings(ctx, ME, { llm: { provider: "gemini", apiKey: "own" } });
    expect(modelAvailability(ctx, ME).blocked).toBeUndefined();
    queueStep(ctx, ME, "draft", cid, "x", "ko");
    await drain();
    expect(calls()).toBeGreaterThan(0);
  });

  it("does not restrict single-user servers", () => { ctx.env.publicService = false; withRegion("europe", () => expect(regionBlock(ctx, ME)).toBeUndefined()); });
});

it("answers over HTTP with the reason, using only the country header", async () => {
  ctx.env.publicService = true;
  const app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "t", SOMUN_TOKEN_OWNER_ID: ME })), open = add("me/open");
  const draft = (country?: string) => app.request(`/api/candidates/${open}/redraft`, { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json", ...(country ? { "CF-IPCountry": country } : {}) }, body: JSON.stringify({ targets: [{ channel: "x", lang: "ko" }] }) });
  for (const [country, text] of [["FR", "유럽 경제 지역"], ["T1", "국가를 확인하지 못해"], [undefined, "국가를 확인하지 못해"]] as const) {
    const res = await draft(country);
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toContain(text);
  }
  // 나이를 확인하기 전에는 허용된 나라에서도 막는다. 값을 바꿔 보내거나 일반 설정 저장으로는 확인할 수 없다.
  const send = (path: string, method: string, data: unknown, country = "KR") => app.request(path, { method, headers: { Authorization: "Bearer t", "Content-Type": "application/json", "CF-IPCountry": country }, body: JSON.stringify(data) });
  const young = await draft("KR");
  expect(young.status).toBe(409);
  expect((await young.json() as { error: string }).error).toContain("만 18세");
  expect((await send("/api/shared-model/adult", "POST", { confirmed: false })).status).toBe(400);
  await send("/api/settings", "PATCH", { sharedModelAdultAt: 1 });
  expect((await draft("KR")).status).toBe(409);
  await drain();
  expect(calls()).toBe(0);
  expect((await send("/api/shared-model/adult", "POST", { confirmed: true })).status).toBe(200);
  expect((await draft("KR")).status).toBe(202);
  await drain();
  expect(calls()).toBeGreaterThan(0);
  expect(JSON.stringify([ctx.db.select().from(schema.appState).all(), ctx.db.select().from(schema.settings).all()])).not.toMatch(/"(FR|KR|T1)"/);
});
