import { EventEmitter } from "node:events";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import { runLlm, type LlmResult } from "../infra/llm/providers.js";
import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { ASKED_RESERVED_EMPTY_REASON, ASKED_RESERVED_READY_REASON, ASKED_RESERVED_REASON, HELD_REASON, QUIET_REASON, reasonLine, RESERVED_REASON } from "../shared/held.js";
import type { AppContext } from "./context.js";
import { processServerJob } from "./generation-worker.js";
import { claimJob, completeJob, retryGeneration } from "./jobs.js";
import { processNewCandidates, queueStep } from "./pipeline.js";
import { updateSettings } from "./settings.js";

/** 사용자가 직접 누른 "초안 준비"는 판단 점수가 기준보다 낮아도 초안 하나를 만든다. 자동 처리와 "다시 분석하기"의 기준은 그대로다. */
vi.mock("../infra/llm/providers.js", async (original) => ({ ...await original<typeof import("../infra/llm/providers.js")>(), runLlm: vi.fn() }));
let ctx: AppContext, app: ReturnType<typeof createApp>, cid: number, score: number, highlights: string[];
const output = (json: unknown): LlmResult => ({ json, provider: "gemini", model: "test", latencyMs: 1 });
const request = (path: string, body: unknown = {}) => app.request(path, { method: "POST", headers: { Authorization: "Bearer test", "Content-Type": "application/json" }, body: JSON.stringify(body) });
const prepare = () => request("/api/candidates/judge", { ids: [cid], draft: true });
const run = async () => { while (await processServerJob(ctx)); };
const candidate = () => ctx.db.select().from(schema.candidates).where(eq(schema.candidates.id, cid)).get()!;
const drafts = () => ctx.db.select().from(schema.drafts).all().map((d) => `${d.channel}:${d.lang}`);
const decision = () => ctx.db.select().from(schema.judgments).get()?.decision;

beforeEach(() => {
  score = 0;
  highlights = ["Fixes CRLF positions."];
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { introductionEditor: false }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "test" }));
  updateSettings(ctx, "local", { channelLangs: { x: ["ko"], linkedin: [], show_hn: [], show_gn: [] } });
  cid = Number(ctx.db.insert(schema.candidates).values({ ownerId: "local", repo: "a/b", title: "Fix", type: "release", key: "test", evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", releaseNotes: "Fixes CRLF positions." }, status: "new", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
  vi.mocked(runLlm).mockImplementation(async (_config, _prompt, kind) => output(
    kind === "digest" ? { highlights, limitations: [] }
      : kind === "judge" ? { scores: { runnable: score, numbers: score, lesson: score, novelty: score, audience: score }, reasoning: "읽을 사람이 분명하지 않습니다.", suggestedChannels: [], angle: "" }
        : { title: "b", body: "b fixes CRLF positions. https://github.com/a/b" }));
});
afterEach(() => { vi.resetAllMocks(); ctx.db.$client.close(); });

it.each([[0, "ask"], [1, "defer"]])("writes one draft when the user asked for it although the score %i is below the bar (%s)", async (value, expected) => {
  score = value;
  expect((await prepare()).status).toBe(202);
  await run();
  expect(decision()).toBe(expected);
  expect(drafts()).toEqual(["x:ko"]);
  expect(candidate().status).toBe("drafted");
  // 사용자가 판단을 뒤집은 것으로 기록하지 않는다(판단 학습에 쓰인다).
  expect(ctx.db.select().from(schema.judgments).get()!.overriddenDecision).toBeNull();
});

it("does not move the story to deferred while the requested draft is still being written", async () => {
  score = 1;
  await prepare();
  await processServerJob(ctx); // digest
  await processServerJob(ctx); // judge
  expect(decision()).toBe("defer");
  expect(candidate().status).toBe("judged");
});

const setStatus = (status: string) => request(`/api/candidates/${cid}/status`, { status });
/** 분석까지 끝나고 초안만 남은 상태. */
const untilDraft = async () => { await prepare(); await processServerJob(ctx); await processServerJob(ctx); };

it.each([[0, "ask"], [1, "defer"], [2, "draft"]])("keeps the story deferred when a requested draft finishes afterwards (score %i, %s)", async (value, expected) => {
  score = value;
  await untilDraft();
  expect([decision(), candidate().status, drafts()]).toEqual([expected, "judged", []]);
  expect((await setStatus("deferred")).status).toBe(204);
  await run();
  expect([drafts(), candidate().status]).toEqual([["x:ko"], "deferred"]);
});

it("keeps the story deferred after \"write a draft anyway\", and when another draft already exists", async () => {
  score = 1;
  await request("/api/candidates/judge", { ids: [cid] });
  await run();
  const write = (lang: string) => request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang }] });
  await request(`/api/candidates/${cid}/override`, { decision: "draft", reason: "other", note: "manual draft request" });
  expect((await write("ko")).status).toBe(202);
  await setStatus("deferred");
  await run();
  expect([drafts(), candidate().status]).toEqual([["x:ko"], "deferred"]);
  await setStatus("drafted");
  expect((await write("en")).status).toBe(202);
  await setStatus("deferred");
  await run();
  expect([drafts(), candidate().status]).toEqual([["x:ko", "x:en"], "deferred"]);
  // 보류한 뒤 새로 요청한 초안은 검수 대기로 간다.
  expect((await write("ko")).status).toBe(202);
  await run();
  expect(candidate().status).toBe("drafted");
});

it.each([[0, 0], [0, 1], [2, 0], [2, 1]])("keeps the story deferred through the remaining steps (score %i, deferred after %i steps)", async (value, steps) => {
  score = value;
  await prepare();
  for (let i = 0; i < steps; i++) await processServerJob(ctx);
  await setStatus("deferred");
  await run();
  expect([drafts(), candidate().status]).toEqual([["x:ko"], "deferred"]);
});

it.each([0, 1, 2])("reviews a draft requested after the deferral, or whose deferral was lifted (score %i)", async (value) => {
  score = value;
  const redraft = () => request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }] });
  await untilDraft();
  await setStatus("deferred");
  await run();
  expect(candidate().status).toBe("deferred");
  await redraft();
  await run();
  expect(candidate().status).toBe("drafted");
  // 쓰는 중에 보류했다가 풀고, 다른 이유로 다시 보류 상태가 되어도 옛 표시를 따르지 않는다.
  await redraft();
  await setStatus("deferred");
  await setStatus("judged");
  ctx.db.update(schema.candidates).set({ status: "deferred" }).run();
  await run();
  expect(candidate().status).toBe("drafted");
  // 쓰는 중에 보류하고 같은 초안을 다시 요청했다.
  await redraft();
  await setStatus("deferred");
  await redraft();
  await run();
  expect(candidate().status).toBe("drafted");
});

it("keeps the draft request when it joins an analysis that was running when the story was deferred", async () => {
  await request("/api/candidates/judge", { ids: [cid] });
  await setStatus("deferred");
  await prepare();
  await run();
  expect([drafts(), candidate().status]).toEqual([["x:ko"], "drafted"]);
});

it("does not hold a draft requested after the deferral when the older analysis picks the same one", async () => {
  score = 2;
  await request("/api/candidates/judge", { ids: [cid] });
  await processServerJob(ctx); // digest
  await setStatus("deferred"); // judge가 대기 중
  const judge = ctx.db.select().from(schema.llmJobs).all().find((j) => j.kind === "judge")!;
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }] });
  const { claimToken } = claimJob(ctx, "local", judge.id, "test", "server");
  expect(completeJob(ctx, "local", judge.id, { claimToken: claimToken!, resultJson: JSON.stringify({ scores: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, reasoning: "r", suggestedChannels: ["x"], angle: "" }) }, "server")).toEqual({ applied: true });
  expect(ctx.db.select().from(schema.llmJobs).all().filter((j) => j.kind === "draft")).toHaveLength(1);
  expect(candidate().status).toBe("deferred");
  await run();
  expect(candidate().status).toBe("drafted");
});

it("forgets the deferral when the user overrides the judgment to a draft", async () => {
  await untilDraft();
  await setStatus("deferred");
  await request(`/api/candidates/${cid}/override`, { decision: "draft", reason: "other" });
  ctx.db.update(schema.candidates).set({ status: "deferred" }).run(); // 다른 판단이 점수로 보류했다.
  await run();
  expect(candidate().status).toBe("drafted");
});

it("writes the draft even if the only enabled channel is a launch channel the judge did not suggest", async () => {
  updateSettings(ctx, "local", { channelLangs: { x: [], show_gn: ["ko"] } });
  score = 2;
  await prepare();
  await run();
  expect(drafts()).toEqual(["show_gn:ko"]);
});

it("keeps the score bar for judging without a draft request, re-analysis and automatic processing", async () => {
  score = 1;
  await request("/api/candidates/judge", { ids: [cid] });
  await run();
  expect([drafts(), candidate().status]).toEqual([[], "deferred"]);
  await request(`/api/candidates/${cid}/rejudge`);
  await run();
  queueStep(ctx, "local", "digest", cid, undefined, undefined, { background: true });
  await run();
  expect(drafts()).toEqual([]);
});

it("remembers the request when automatic analysis of the same story is already waiting", async () => {
  queueStep(ctx, "local", "digest", cid, undefined, undefined, { background: true });
  expect((await prepare()).status).toBe(202);
  expect(ctx.db.select().from(schema.llmJobs).all()).toHaveLength(1);
  await run();
  expect(drafts()).toEqual(["x:ko"]);
});

it("remembers the request when a failed step is retried", async () => {
  await prepare();
  await processServerJob(ctx);
  const judge = ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.kind, "judge")).get()!;
  ctx.db.update(schema.llmJobs).set({ status: "failed", error: "x", finishedAt: 1 }).where(eq(schema.llmJobs.id, judge.id)).run();
  retryGeneration(ctx, "local", judge.id);
  await run();
  expect(drafts()).toEqual(["x:ko"]);
});

it("still refuses to write when the digest found nothing to announce", async () => {
  // 이미 알린 저장소의 업데이트인데 변경 근거가 없다. 소개 글로도 쓸 수 없다.
  const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "local", repo: "a/b", title: "Old", type: "release", key: "old", evidence: {}, status: "published", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
  ctx.db.insert(schema.publications).values({ ownerId: "local", candidateId: other, channel: "x", lang: "ko", url: "https://x.com/a/status/1", publishedAt: 2, createdAt: 2 } as typeof schema.publications.$inferInsert).run();
  highlights = [];
  await prepare();
  await run();
  expect([decision(), drafts()]).toEqual(["ask", []]);

  // 화면은 이 값을 보고 거절될 버튼을 숨긴다. 서버의 거절과 어긋나면 안 된다.
  const nothing = async () => ((await (await app.request(`/api/candidates/${cid}`, { headers: { Authorization: "Bearer test" } })).json()) as { nothingToAnnounce?: { rewritable: string[] } }).nothingToAnnounce;
  const write = async (introduction?: boolean) => (await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }], introduction })).status;
  expect([await nothing(), await write(), await write(false), await write(true)]).toEqual([{ rewritable: [] }, 409, 409, 202]);
  // 새 자료가 들어와 요약이 낡으면 다시 분석하므로 버튼이 돌아온다.
  const evidence = candidate().evidence as Record<string, unknown>;
  ctx.db.update(schema.candidates).set({ evidence: { ...evidence, releaseNotes: "Adds a flag." }, updatedAt: Date.now() + 1000 }).where(eq(schema.candidates.id, cid)).run();
  expect([await nothing(), await write()]).toEqual([undefined, 202]);
});

it("does not add a second introduction when the user asks for another low-score story of the same repository, and says why first", async () => {
  await prepare();
  await run();
  const first = ctx.db.select().from(schema.candidates).get()!;
  const second = Number(ctx.db.insert(schema.candidates).values({ ...first, id: undefined, key: "second", title: "Other", status: "new", latestJudgmentId: null, evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", releaseNotes: "Fixes CRLF positions." } }).run().lastInsertRowid);
  await request("/api/candidates/judge", { ids: [second], draft: true });
  await run();
  expect(drafts()).toEqual(["x:ko"]);
  const judgment = () => ctx.db.select().from(schema.judgments).where(eq(schema.judgments.candidateId, second)).all().at(-1)!;
  expect(judgment().reasoning.split("\n")[0]).toMatch(/소개 초안이 이미 있습니다|already has an introduction draft/);
  // 기준을 넘은 글감은 예전처럼 쓴다.
  score = 2;
  await request("/api/candidates/judge", { ids: [second], draft: true });
  await run();
  expect(drafts()).toHaveLength(2);
});

it("tells the page exactly which drafts can be rewritten when there is nothing to announce", async () => {
  updateSettings(ctx, "local", { channelLangs: { x: ["ko", "en"], linkedin: ["ko"], show_hn: [], show_gn: [] } });
  highlights = [];
  await prepare();
  await run();
  // 처음 알리는 저장소라 소개 초안 하나가 생긴다. 그 채널·언어만 다시 쓸 수 있다.
  expect(drafts()).toHaveLength(1);
  const own = drafts()[0];
  const rewritable = async () => ((await (await app.request(`/api/candidates/${cid}`, { headers: { Authorization: "Bearer test" } })).json()) as { nothingToAnnounce?: { rewritable: string[] } }).nothingToAnnounce?.rewritable;
  const check = async (expected: string[]) => {
    expect(await rewritable()).toEqual(expected);
    // 화면이 보이는 것과 서버가 받는 것이 같아야 한다.
    for (const key of ["x:ko", "x:en", "linkedin:ko"]) {
      const [channel, lang] = key.split(":");
      expect([key, (await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel, lang }] })).status]).toEqual([key, expected.includes(key) ? 202 : 409]);
    }
    ctx.db.delete(schema.llmJobs).where(eq(schema.llmJobs.kind, "draft")).run();
  };
  for (const status of ["new", "judged", "drafted", "deferred", "published", "dropped"]) {
    ctx.db.update(schema.candidates).set({ status }).where(eq(schema.candidates.id, cid)).run();
    await check(status === "dropped" ? [] : [own]);
  }
  ctx.db.update(schema.candidates).set({ status: "drafted" }).where(eq(schema.candidates.id, cid)).run();
  const draft = ctx.db.select().from(schema.drafts).get()!;
  ctx.db.update(schema.drafts).set({ status: "dropped" }).run();
  await check([]);
  ctx.db.update(schema.drafts).set({ status: "proposed" }).run();
  ctx.db.insert(schema.publications).values({ ownerId: "local", candidateId: cid, draftId: draft.id, channel: draft.channel, lang: draft.lang, url: "https://x.com/a/status/1", publishedAt: Date.now(), createdAt: Date.now() } as typeof schema.publications.$inferInsert).run();
  await check([]);
});

it("names the introduction button when the story whose turn was taken has no change to announce", async () => {
  highlights = [];
  score = 2;
  const second = Number(ctx.db.insert(schema.candidates).values({ ...candidate(), id: undefined, key: "second" }).run().lastInsertRowid);
  await request("/api/candidates/judge", { ids: [cid, second], draft: true });
  await run();
  expect(drafts()).toEqual(["x:ko"]);
  const held = ctx.db.select().from(schema.judgments).all().filter((j) => (ASKED_RESERVED_EMPTY_REASON as readonly string[]).includes(j.reasoning.split("\n")[0]));
  expect(held).toHaveLength(1);
  expect((await request(`/api/candidates/${held[0].candidateId}/redraft`, { targets: [{ channel: "x", lang: "ko" }], introduction: true })).status).toBe(202);
});

it("puts the reason first when two stories of one repository are asked for at once", async () => {
  const second = Number(ctx.db.insert(schema.candidates).values({ ...candidate(), id: undefined, key: "second" }).run().lastInsertRowid);
  await request("/api/candidates/judge", { ids: [cid, second], draft: true });
  await run();
  expect(drafts()).toEqual(["x:ko"]);
  // 직접 눌렀으므로 "자동으로 만들지 않았다"고 하지 않고 다음에 할 일을 알린다.
  const firstLines = () => ctx.db.select().from(schema.judgments).all().map((j) => j.reasoning.split("\n")[0]);
  expect(firstLines().filter((line) => (ASKED_RESERVED_REASON as readonly string[]).includes(line))).toHaveLength(1);
  expect(firstLines().join()).not.toMatch(/자동으로 만들지|created automatically/);
});

it("names the button that story really has when its own score is over the bar", async () => {
  score = 2;
  const second = Number(ctx.db.insert(schema.candidates).values({ ...candidate(), id: undefined, key: "second" }).run().lastInsertRowid);
  await request("/api/candidates/judge", { ids: [cid, second], draft: true });
  await run();
  expect(drafts()).toEqual(["x:ko"]);
  // 판단이 "초안"이면 글감 화면에 '그래도 초안 쓰기'가 나오지 않는다.
  const held = ctx.db.select().from(schema.judgments).all().filter((j) => (ASKED_RESERVED_READY_REASON as readonly string[]).includes(j.reasoning.split("\n")[0]));
  expect(held.map((j) => j.decision)).toEqual(["draft"]);
});

it("keeps the automatic wording when nobody asked for the draft", async () => {
  score = 2;
  const second = Number(ctx.db.insert(schema.candidates).values({ ...candidate(), id: undefined, key: "second" }).run().lastInsertRowid);
  await request("/api/candidates/judge", { ids: [cid, second] });
  await run();
  expect(drafts()).toEqual(["x:ko"]);
  expect(ctx.db.select().from(schema.judgments).all().filter((j) => (RESERVED_REASON as readonly string[]).includes(j.reasoning.split("\n")[0]))).toHaveLength(1);
});

it("keeps the request when the automatic sweep retries the failed step", async () => {
  updateSettings(ctx, "local", { watch: { mode: "auto" } } as Parameters<typeof updateSettings>[2]);
  ctx.db.update(schema.candidates).set({ createdAt: Date.now(), updatedAt: Date.now() }).run();
  await prepare();
  ctx.db.update(schema.llmJobs).set({ status: "failed", error: "x", finishedAt: 1 }).run();
  expect(await processNewCandidates(ctx, "local")).toBe(1);
  await run();
  expect(drafts()).toEqual(["x:ko"]);
});

it("does not carry an old request into later automatic processing, but keeps it when the retry starts from another step", async () => {
  updateSettings(ctx, "local", { watch: { mode: "auto" } } as Parameters<typeof updateSettings>[2]);
  const reopen = () => ctx.db.update(schema.candidates).set({ status: "new", createdAt: Date.now(), updatedAt: Date.now() }).run();
  const job = (kind: "digest" | "judge", status: "failed" | "done", requested: boolean) => ctx.db.insert(schema.llmJobs).values({ ownerId: "local", kind, candidateId: cid, system: "", user: "", schemaJson: "{}", meta: requested ? { requested } : null, status, createdAt: 1, finishedAt: 1 }).run();
  // 요청한 판단이 실패한 뒤 근거가 바뀌어 요약부터 다시 한다.
  reopen();
  job("judge", "failed", true);
  expect(await processNewCandidates(ctx, "local")).toBe(1);
  await run();
  expect(drafts()).toEqual(["x:ko"]);
  // 실패했던 요청이 나중에 끝났다. 새 신호로 다시 열려도 자동 처리의 기준을 따른다.
  ctx.db.delete(schema.drafts).run();
  ctx.db.delete(schema.llmJobs).run();
  job("digest", "failed", true);
  job("digest", "done", true);
  job("judge", "done", true);
  reopen();
  expect(await processNewCandidates(ctx, "local")).toBe(1);
  await run();
  expect(drafts()).toEqual([]);
});

it.each([[true, []], [false, ["x:ko"]], ["true", ["x:ko"]]])("rests through the real job path only when the digest says upkeepOnly=%s", async (upkeepOnly, expected) => {
  vi.mocked(runLlm).mockImplementation(async (_config, _prompt, kind) => output(
    kind === "digest" ? { highlights: [], dropped: "", limitations: [], upkeepOnly }
      : kind === "judge" ? { scores: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, reasoning: "r", suggestedChannels: ["x"], angle: "" }
        : { title: "b", body: "b fixes CRLF positions. https://github.com/a/b" }));
  await request("/api/candidates/judge", { ids: [cid] });
  await run();
  expect(drafts()).toEqual(expected);
  expect(ctx.db.select().from(schema.judgments).get()!.reasoning === QUIET_REASON[0]).toBe(upkeepOnly === true);
  // 쉬는 글감도 직접 시키면 쓴다.
  if (upkeepOnly === true) { await prepare(); await run(); expect(drafts()).toEqual(["x:ko"]); }
});

it("skips the reason for not writing once a draft exists", () => {
  for (const reason of [...RESERVED_REASON, ...HELD_REASON, ...ASKED_RESERVED_REASON, ...ASKED_RESERVED_READY_REASON, ...QUIET_REASON]) {
    expect(reasonLine(`${reason}\n\nUseful.`, false)).toBe(reason);
    expect(reasonLine(`${reason}\n\nUseful.`, true)).toBe("Useful.");
  }
  // 쉬는 이유는 한 줄뿐이다. 초안이 생기면 비우고, 목록은 글이 있다고 알린다.
  expect(reasonLine(QUIET_REASON[0], true)).toBe("");
  expect([reasonLine("Useful.\nMore", true), reasonLine(undefined, true)]).toEqual(["Useful.", ""]);
});

it("keeps the score but drops a judgment sentence about similar tools that nothing in the material shows", async () => {
  vi.mocked(runLlm).mockImplementation(async (_config, _prompt, kind) => output(kind === "digest" ? { highlights, limitations: [] } : { scores: { runnable: 1, numbers: 0, lesson: 0, novelty: 1, audience: 1 }, reasoning: "작은 수정입니다. 이미 유사한 도구가 많아 관심을 끌기 어렵습니다.", suggestedChannels: [], angle: "" }));
  await request("/api/candidates/judge", { ids: [cid] });
  await run();
  const saved = ctx.db.select().from(schema.judgments).get()!;
  expect(saved.reasoning).toBe("작은 수정입니다.");
  expect(saved.scores).toMatchObject({ runnable: 1, novelty: 1, audience: 1 });
});

it("says why the reason is missing when its only sentence was about unseen tools", async () => {
  vi.mocked(runLlm).mockImplementation(async (_config, _prompt, kind) => output(kind === "digest" ? { highlights, limitations: [] } : { scores: { runnable: 1, numbers: 0, lesson: 0, novelty: 1, audience: 1 }, reasoning: "작은 수정이며 유사한 도구가 이미 많아 알릴 가치가 낮습니다.", suggestedChannels: [], angle: "" }));
  await request("/api/candidates/judge", { ids: [cid] });
  await run();
  expect(ctx.db.select().from(schema.judgments).get()!.reasoning).toMatch(/자료에서 확인되지 않아 지웠습니다|could not be confirmed/);
});

it("still skips a held notice saved with the earlier wording once a draft exists", () => {
  for (const old of [
    "같은 저장소의 다른 글감에 소개 초안이 이미 있습니다. 그 초안을 먼저 확인해 주세요. 이 글감으로도 쓰려면 글감을 열어 ‘그래도 초안 쓰기’를 눌러 주세요.",
    "Another story from this repository already has an introduction draft. Check that draft first. To write from this story too, open it and choose “Write draft anyway”.",
  ]) {
    expect(reasonLine(`${old}\n읽을 만합니다.`, true)).toBe("읽을 만합니다.");
    expect(reasonLine(`${old}\n읽을 만합니다.`, false)).toBe(old);
  }
});
