import { EventEmitter } from "node:events";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OWN_CHECK_SYSTEM, OWN_WRITER_CALLS, OWN_WRITER_RECORD, OWN_WRITER_SYSTEM } from "../core/own-writer.js";
import { DIGEST_REVISION } from "../core/prompts.js";
import { isBetterRepair } from "../core/draft-repair.js";
import { openDb, schema } from "../infra/db/index.js";
import { LlmError, runLlm, type LlmRequest, type LlmResult } from "../infra/llm/providers.js";
import { noteRepoVisibility } from "./shared-guard.js";
import type { AppContext } from "./context.js";
import { checkLocalResult } from "./draft-repair.js";
import { processServerJob } from "./generation-worker.js";
import { claimJob, completeJob, retryGeneration } from "./jobs.js";
import { buildPrompt, queueStep } from "./pipeline.js";
import { saveDraftEdit } from "./review.js";
import { updateSettings } from "./settings.js";

vi.mock("./github-access.js", () => ({ githubAccess: async () => ({ gh: { get: async () => ({ private: false }) }, publicOnly: true }) }));
vi.mock("../infra/llm/providers.js", async (original) => ({ ...await original<typeof import("../infra/llm/providers.js")>(), runLlm: vi.fn() }));

const ME = "me", LINK = "https://github.com/syn/cronpeek";
const POST = `02:58과 03:00에 시작하는 백업 둘을 놓쳤습니다.\n\n그래서 crontab을 읽어 겹치는 작업을 보여 주는 cronpeek에 --within 옵션을 넣었습니다.\n\n${LINK}`;
const out = (json: unknown): LlmResult => ({ json, provider: "anthropic", model: "claude-opus-5", latencyMs: 1 });
const post = (body: string, title = "") => out({ title, body });
const clean = out({ problems: [] });
let ctx: AppContext, cid: number;
const requests = () => vi.mocked(runLlm).mock.calls.map((args) => args[1] as LlmRequest);
const drafts = () => ctx.db.select().from(schema.drafts).all();
const job = (id: number) => ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, id)).get()!;
/** 쓰기와 다시 읽기에는 post를, 자료 대조에는 problems를 차례로 돌려준다. */
const answer = (posts: LlmResult[], checks: LlmResult[]) => vi.mocked(runLlm).mockImplementation(async (_config, req) => (req.system === OWN_CHECK_SYSTEM ? checks.shift() ?? clean : posts.length > 1 ? posts.shift()! : posts[0]!));

beforeEach(() => {
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  noteRepoVisibility(ctx, ME, "syn/cronpeek", false);
  cid = Number(ctx.db.insert(schema.candidates).values({ ownerId: ME, repo: "syn/cronpeek", title: "v0.3.0", type: "release", key: "k", status: "judged", createdAt: 1, updatedAt: 1, evidence: {
    repo: "syn/cronpeek", repoUrl: LINK, version: "v0.3.0", description: "crontab을 읽어 겹치는 작업을 보여 주는 도구", releaseNotes: "- overlap: 겹쳐 도는 작업을 찾아 줍니다",
    readmeForChecks: "# cronpeek\n\n백업 작업 두 개가 새벽 3시에 함께 돌다가 디스크가 꽉 찬 뒤에 만들었습니다.", highlights: ["겹치는 작업 찾기"], highlightsAt: 1, digestRevision: DIGEST_REVISION,
    mergedPrDetails: [{ number: 7, title: "겹치는 작업 찾기", url: `${LINK}/pull/7`, body: "02:58과 03:00에 시작하는 백업 둘을 놓쳐서 --within 옵션을 넣었습니다." }],
  } }).run().lastInsertRowid);
  updateSettings(ctx, ME, { llm: { provider: "anthropic", apiKey: "own-key" } });
});
afterEach(() => { vi.resetAllMocks(); ctx.db.$client.close(); });

it("writes from the reasons recorded in the repository, only for accounts with their own Claude", () => {
  const own = () => buildPrompt(ctx, ME, "draft", cid, "x", "ko", { introduction: false });
  expect(own()).toMatchObject({ ownWriter: true, system: OWN_WRITER_SYSTEM, draftPurpose: "update" });
  expect(own().user).toContain("02:58과 03:00에 시작하는 백업 둘을 놓쳐서");
  expect(own().user).toContain(`마지막 줄에 이 주소만 쓴다: ${LINK}`);
  expect(buildPrompt(ctx, ME, "draft", cid, "threads", "ko").user).not.toContain("이 주소만 쓴다");
  // 다른 언어, 다른 채널, 편집 지시가 있는 요청은 전과 같다.
  expect(buildPrompt(ctx, ME, "draft", cid, "x", "en").ownWriter).toBeUndefined();
  expect(buildPrompt(ctx, ME, "draft", cid, "linkedin", "ko").ownWriter).toBeUndefined();
  expect(buildPrompt(ctx, ME, "draft", cid, "x", "ko", { instruction: "짧게" }).ownWriter).toBeUndefined();
  updateSettings(ctx, ME, { llm: { provider: "local-agent" } });
  expect(own().ownWriter).toBe(true);
  for (const llm of [{ provider: "local-agent", agentCli: "codex" }, { provider: "gemini" }, { provider: "openai", apiKey: "k" }] as const) {
    updateSettings(ctx, ME, { llm });
    expect(own().ownWriter).toBeUndefined();
  }
});

it("does not present a change merged after the latest release as usable", () => {
  const signal = (kind: string, title: string, at: number, payload: Record<string, unknown> = {}) => ctx.db.insert(schema.signals).values({ ownerId: ME, sourceId: 1, repo: "syn/cronpeek", kind, ref: title, title, payload, occurredAt: at, candidateId: cid }).run();
  signal("release", "v0.3.0", 10, { tag: "v0.3.0" });
  signal("pr_merged", "겹치는 작업 찾기", 20);
  const { user } = buildPrompt(ctx, ME, "draft", cid, "x", "ko", { introduction: false });
  expect(user).toContain("## 지금 릴리스에서 쓸 수 없는 것(되는 것처럼 쓰지 않는다)\n- 겹치는 작업 찾기");
  expect(user).not.toContain("백업 둘을 놓쳐서");
});

it("rereads the post, fixes the sentence the source check reported, and checks the fix", async () => {
  const claim = `cronpeek이 백업 사고를 막아 줍니다.\n\n${LINK}`;
  answer([post(claim), post(claim), post(POST)], [out({ problems: [{ sentence: "cronpeek이 백업 사고를 막아 줍니다.", why: "자료에는 겹침을 보여 준다고만 있다." }] }), clean]);
  queueStep(ctx, ME, "draft", cid, "x", "ko", { introduction: false });
  await processServerJob(ctx);
  expect(requests()).toHaveLength(5);
  expect(requests()[3]!.user).toContain("자료에는 겹침을 보여 준다고만 있다.");
  expect(drafts()).toHaveLength(1);
  expect(drafts()[0]!.body).toBe(POST);
  expect(drafts()[0]!.lint).toContainEqual({ rule: OWN_WRITER_RECORD, ok: true });
  expect(drafts()[0]!.lint.filter((l) => l.rule === "source_gap")).toEqual([]);
});

it("never exceeds the announced number of calls, and marks a sentence it could not support", async () => {
  const problem = () => out({ problems: [{ sentence: "02:58과 03:00에 시작하는 백업 둘을 놓쳤습니다.", why: "누가 놓쳤는지 없다." }, { sentence: "글에 없는 문장입니다.", why: "" }] });
  answer([post(POST)], Array.from({ length: 10 }, problem));
  queueStep(ctx, ME, "draft", cid, "x", "ko", { introduction: false });
  await processServerJob(ctx);
  expect(requests()).toHaveLength(OWN_WRITER_CALLS.server);
  expect(requests().at(-1)!.system).toBe(OWN_CHECK_SYSTEM);
  const gap = () => drafts()[0]!.lint.find((l) => l.rule === "source_gap");
  expect(gap()).toMatchObject({ ok: false, args: { sentences: JSON.stringify(["02:58과 03:00에 시작하는 백업 둘을 놓쳤습니다."]) } });
  // 경고가 있는 글은 복사 전에 한 번 더 묻고, 그 문장을 지우면 경고도 사라진다.
  const d = drafts()[0]!;
  expect(saveDraftEdit(ctx, ME, d.id, { body: d.body, markCopied: true, copyIfClean: true }).copyHeld).toBe(true);
  saveDraftEdit(ctx, ME, d.id, { body: d.body.replace("02:58과 03:00에 시작하는 백업 둘을 놓쳤습니다.\n\n", ""), markCopied: false });
  expect(gap()).toBeUndefined();
  expect(drafts()[0]!.lint).toContainEqual({ rule: OWN_WRITER_RECORD, ok: true });
});

it("keeps the first post when a later call fails or the rewrite breaks the format", async () => {
  vi.mocked(runLlm).mockResolvedValueOnce(post(POST)).mockRejectedValue(new LlmError("429", 429, true));
  queueStep(ctx, ME, "draft", cid, "x", "ko", { introduction: false });
  await processServerJob(ctx);
  expect(drafts()[0]!.body).toBe(POST);
  answer([post(POST), post("링크를 빠뜨린 글입니다!")], [clean]);
  queueStep(ctx, ME, "draft", cid, "x", "ko", { introduction: false });
  await processServerJob(ctx);
  expect(drafts()[1]!.body).toBe(POST);
});

it("judges the post by its own shape, also after an edit", async () => {
  const story = "02:58과 03:00에 시작하는 백업 둘을 놓쳤어요. 그래서 --within 옵션을 넣었어요. cronpeek은 crontab을 읽어 겹치는 작업을 보여 줘요. 시작 시각만 봐요.";
  answer([post(story)], [clean]);
  queueStep(ctx, ME, "draft", cid, "threads", "ko", { introduction: false });
  await processServerJob(ctx);
  const count = () => drafts()[0]!.lint.find((l) => l.rule === "sentence_count")?.ok;
  expect(count()).toBe(true);
  saveDraftEdit(ctx, ME, drafts()[0]!.id, { body: `${story} 설치는 README에 있어요.`, markCopied: false });
  expect(count()).toBe(true);
  answer([post(`${POST.replace(`\n\n${LINK}`, "")}\n\n설치는 README에 있습니다.\n\n${LINK}`, "cronpeek - 겹치는 작업 찾기")], [clean]);
  queueStep(ctx, ME, "draft", cid, "show_gn", "ko", { introduction: false });
  // 고친 글에서 배우는 작업이 먼저 돈다.
  while (await processServerJob(ctx));
  expect(drafts()[1]!.lint.filter((l) => !l.ok && ["sections", "paragraphs"].includes(l.rule))).toEqual([]);
});

it("asks a local Claude Code worker to reread once, within two runs", () => {
  updateSettings(ctx, ME, { llm: { provider: "local-agent" } });
  const id = queueStep(ctx, ME, "draft", cid, "x", "ko", { introduction: false });
  const { claimToken } = claimJob(ctx, ME, id, "claude@test");
  const check = (body: string) => checkLocalResult(ctx, ME, id, { claimToken: claimToken!, resultJson: JSON.stringify({ title: "", body }) });
  const first = check(POST);
  expect(first.issues).toEqual([{ rule: "own_reread" }]);
  expect(first.repairUser).toContain("## 앞서 쓴 글");
  const better = POST.replace("놓쳤습니다", "찾지 못했습니다"), second = check(better);
  expect(second).toMatchObject({ issues: [] });
  expect(second.repairUser).toBeUndefined();
  expect(isBetterRepair(first.issues, second.issues, { before: first.comparisonText!, after: second.comparisonText! })).toBe(true);
  expect(completeJob(ctx, ME, id, { claimToken: claimToken!, resultJson: JSON.stringify({ title: "", body: better }) }).applied).toBe(true);
  expect(drafts()[0]!.lint).toContainEqual({ rule: OWN_WRITER_RECORD, ok: true });
});

it("goes back to the shared model's request when the owner disconnected Claude before a retry", async () => {
  vi.mocked(runLlm).mockRejectedValue(new LlmError("500", 500, true));
  const id = queueStep(ctx, ME, "draft", cid, "x", "ko", { introduction: true });
  await processServerJob(ctx);
  expect(job(id)).toMatchObject({ status: "failed", meta: { ownWriter: {}, draftPurpose: "introduction" } });
  updateSettings(ctx, ME, { llm: { provider: "openai", apiKey: "k" } });
  const again = job(retryGeneration(ctx, ME, id));
  expect(again.meta?.ownWriter).toBeUndefined();
  expect(again.meta?.draftPurpose).toBe("introduction");
  expect(again.system).not.toBe(OWN_WRITER_SYSTEM);
});
