import { DIGEST_REVISION } from "../core/prompts.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import { LlmError, runLlm, type LlmResult } from "../infra/llm/providers.js";
import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { noteRepoVisibility } from "./shared-guard.js";
import type { AppContext } from "./context.js";
import { processServerJob } from "./generation-worker.js";
import { generationStatus, pendingJobs, claimJob, JOB_LEASE_MS, completeJob } from "./jobs.js";
import { processNewCandidates, queueStep } from "./pipeline.js";
import { updateSettings } from "./settings.js";
import { channelSpec, type CustomChannel } from "../core/channels.js";

// 모델을 부르기 직전에 GitHub에 공개 여부를 묻는다. 이 시험의 저장소는 모두 공개다.
vi.mock("./github-access.js", () => ({ githubAccess: async () => ({ gh: { get: async () => ({ private: false }) }, publicOnly: true }) }));

vi.mock("../infra/llm/providers.js", async (original) => ({ ...await original<typeof import("../infra/llm/providers.js")>(), runLlm: vi.fn() }));
let ctx: AppContext, app: ReturnType<typeof createApp>, cid: number;
const headers = { Authorization: "Bearer test", "Content-Type": "application/json" };
const output = (json: unknown): LlmResult => ({ json, provider: "gemini", model: "test", latencyMs: 1 });
const draft = { title: "", body: "b fixes CRLF positions. https://github.com/a/b" };
const request = (path: string, body: unknown = {}) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
const row = (id: number) => ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.id, id)).get()!;
const params = { targets: [{ channel: "x", lang: "en" }] };
beforeEach(() => {
  // 편집 단계는 아래 전용 테스트에서 켠다. 나머지 테스트는 생성·보정 호출 수를 그대로 본다.
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { introductionEditor: false }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  noteRepoVisibility(ctx, "local", "a/b", false);
  app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "test" }));
  cid = Number(ctx.db.insert(schema.candidates).values({ ownerId: "local", repo: "a/b", title: "Fix", type: "release", key: "test", evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", highlights: ["Fixes CRLF positions."], highlightsAt: 1, digestRevision: DIGEST_REVISION }, status: "judged", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
  vi.mocked(runLlm).mockResolvedValue(output(draft));
});
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); ctx.db.$client.close(); });

it("reuses the same source digest after draft creation and two more rewrites", async () => {
  vi.useFakeTimers();
  const initial = ctx.db.select().from(schema.candidates).get()!;
  ctx.db.update(schema.candidates).set({ evidence: { ...initial.evidence, digestRevision: undefined, releaseNotes: "Fixes CRLF positions." } }).run();
  vi.mocked(runLlm).mockImplementation(async (_config, _prompt, kind) => output(kind === "digest" ? { highlights: ["Fixes CRLF positions."], limitations: [] } : draft));
  for (let i = 0; i < 3; i++) {
    vi.advanceTimersByTime(1000);
    const res = await request(`/api/candidates/${cid}/redraft`, { ...params, introduction: false });
    expect(res.status).toBe(202);
    const { jobs } = await res.json();
    expect(row(jobs[0]).kind).toBe(i === 0 ? "digest" : "draft");
    expect(await processServerJob(ctx)).toBe(true);
    if (i === 0) {
      vi.advanceTimersByTime(1000);
      expect(await processServerJob(ctx)).toBe(true);
    }
    expect(await processServerJob(ctx)).toBe(false);
  }
  expect(vi.mocked(runLlm).mock.calls.map((args) => args[2])).toEqual(["digest", "draft", "draft", "draft"]);
  expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(3);
});

it("holds a digest if its sources changed while the model was running", async () => {
  const initial = ctx.db.select().from(schema.candidates).get()!;
  ctx.db.update(schema.candidates).set({ evidence: { ...initial.evidence, digestRevision: undefined, releaseNotes: "Original source" } }).run();
  vi.mocked(runLlm).mockImplementationOnce(async () => {
    const current = ctx.db.select().from(schema.candidates).get()!;
    ctx.db.update(schema.candidates).set({ evidence: { ...current.evidence, releaseNotes: "Changed source with new prerequisites" } }).run();
    return output({ highlights: ["A summary of the old source."], limitations: [] });
  });
  const { jobs } = await (await request(`/api/candidates/${cid}/redraft`, { ...params, introduction: false })).json();
  expect(await processServerJob(ctx)).toBe(true);
  expect(row(jobs[0])).toMatchObject({ status: "failed", resultJson: expect.stringContaining("old source") });
  expect(row(jobs[0]).error).toContain("원자료");
  expect(await processServerJob(ctx)).toBe(false);
  expect(ctx.db.select().from(schema.drafts).all()).toEqual([]);
});

it("keeps source condition review visible without spending a repair call to clear it", async () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", highlights: ["Fixes CRLF positions."], mergedPrDetails: [{ number: 42, title: "Editor fix", body: "Fixes CRLF positions. Requires enabling the editor flag.", url: "https://github.com/a/b/pull/42" }] } }).run();
  queueStep(ctx, "local", "draft", cid, "x", "en", { introduction: false });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledOnce();
  expect(ctx.db.select().from(schema.drafts).get()?.lint).toContainEqual(expect.objectContaining({ rule: "source_conditions_need_review", ok: false }));
  expect(await processServerJob(ctx)).toBe(false);
});

it("acknowledges without calling the model and persists claimed/done states without exposing prompts", async () => {
  const response = await request(`/api/candidates/${cid}/redraft`, params);
  expect(response.status).toBe(202); expect(response.headers.get("Location")).toContain("/api/jobs/status");
  const { jobs } = await response.json();
  expect(runLlm).not.toHaveBeenCalled(); expect(pendingJobs(ctx, "local")).toEqual([]);
  expect(claimJob(ctx, "local", jobs[0], "external").claimed).toBe(false);
  let resolve!: (result: LlmResult) => void;
  vi.mocked(runLlm).mockImplementation(() => new Promise((done) => { resolve = done; }));
  const running = processServerJob(ctx);
  expect(row(jobs[0]).status).toBe("claimed");
  const status = await (await app.request(`/api/jobs/status?candidateId=${cid}`, { headers })).json();
  expect(status[0].status).toBe("claimed");
  for (const field of ["system", "user", "schemaJson", "resultJson", "claimToken"]) expect(status[0]).not.toHaveProperty(field);
  expect(JSON.stringify(status)).not.toContain("claimToken");
  const duplicate = await (await request(`/api/candidates/${cid}/redraft`, params)).json();
  expect(duplicate.jobs).toEqual(jobs);
  resolve(output(draft)); await running;
  expect(row(jobs[0]).status).toBe("done"); expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(1);
  expect(await processServerJob(ctx)).toBe(false);
});

it("isolates status and retry by owner and rejects foreign candidates atomically", async () => {
  queueStep(ctx, "local", "draft", cid, "x", "en");
  expect(generationStatus(ctx, "other")).toEqual([]);
  expect(() => generationStatus(ctx, "other", cid)).toThrow("not found");
  const otherApp = createApp(ctx, loadConfig({ SOMUN_TOKEN: "other", SOMUN_TOKEN_OWNER_ID: "other" }));
  const response = await otherApp.request("/api/jobs/1/retry", { method: "POST", headers: { Authorization: "Bearer other" } });
  expect(response.status).toBe(404);
  expect((await request("/api/candidates/judge", { ids: [cid, 999] })).status).toBe(404);
  expect(ctx.db.select().from(schema.llmJobs).all()).toHaveLength(1);
});

it("persists safe failure text and retries with the original instruction", async () => {
  const response = await request(`/api/candidates/${cid}/redraft`, { ...params, instruction: "Make it shorter" });
  const id = (await response.json()).jobs[0];
  vi.mocked(runLlm).mockRejectedValueOnce(new LlmError("upstream leaked-key", 429, true, "leaked-key"));
  await processServerJob(ctx);
  expect(row(id).status).toBe("failed");
  expect(row(id).error).toContain("429"); expect(row(id).error).not.toContain("leaked-key");
  const retry = await request(`/api/jobs/${id}/retry`); expect(retry.status).toBe(202);
  const next = (await retry.json()).jobs[0]; expect(row(next).user).toContain("Make it shorter");
  await processServerJob(ctx); expect(row(next).status).toBe("done");
  expect(generationStatus(ctx, "local", cid)).toHaveLength(1);
});

it("waits for fresh digest then queues only explicitly requested targets with rewrite instructions", async () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b" } }).run();
  const instruction = "One sentence only\n\n## Preserve\nKeep the rollback steps together.";
  const response = await request(`/api/candidates/${cid}/redraft`, { ...params, instruction });
  expect(response.status).toBe(202);
  vi.mocked(runLlm).mockResolvedValueOnce(output({ highlights: ["CRLF is supported."], limitations: [] }));
  await processServerJob(ctx);
  const pending = pendingJobs(ctx, "local", "server");
  expect(pending).toHaveLength(1); expect(pending[0].kind).toBe("draft");
  expect(pending[0].editorInstruction).toBe(instruction); expect(pending[0].user).toContain(instruction); expect(pending[0].user).toContain("CRLF is supported.");
  await processServerJob(ctx); expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(1);
  expect(ctx.db.select().from(schema.judgments).all()).toHaveLength(0);
});

it("records no-evidence and malformed-result failures without producing drafts", async () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b" } }).run();
  const response = await request(`/api/candidates/${cid}/redraft`, params);
  const id = (await response.json()).jobs[0];
  vi.mocked(runLlm).mockResolvedValueOnce(output({ highlights: [], limitations: [] }));
  await processServerJob(ctx); expect(row(id).status).toBe("failed");
  expect(row(id).error).toContain("변경 근거"); expect(pendingJobs(ctx, "local", "server")).toHaveLength(0);
  await request(`/api/jobs/${id}/retry`);
  vi.mocked(runLlm).mockResolvedValueOnce(output({ wrong: "shape" }));
  await processServerJob(ctx);
  expect(generationStatus(ctx, "local", cid)[0].status).toBe("failed");
  expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(0);
});

it("recovers expired server leases and rejects stale completion", async () => {
  vi.useFakeTimers(); const id = queueStep(ctx, "local", "draft", cid, "x", "en");
  const old = claimJob(ctx, "local", id, "server", "server").claimToken!;
  vi.advanceTimersByTime(JOB_LEASE_MS);
  await processServerJob(ctx);
  expect(row(id).status).toBe("done"); expect(row(id).attempts).toBe(2);
  expect(completeJob(ctx, "local", id, { claimToken: old, resultJson: JSON.stringify(draft) }, "server").applied).toBe(false);
  expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(1);
});

it("rejects a different rewrite while one is running instead of silently losing its instruction", async () => {
  await request(`/api/candidates/${cid}/redraft`, { ...params, instruction: "short" });
  expect((await request(`/api/candidates/${cid}/redraft`, { ...params, instruction: "long" })).status).toBe(409);
});

it("keeps local worker tasks out of the server executor", async () => {
  updateSettings(ctx, "local", { llm: { provider: "local-agent" } });
  const id = queueStep(ctx, "local", "draft", cid, "x", "en");
  expect(await processServerJob(ctx)).toBe(false); expect(runLlm).not.toHaveBeenCalled();
  expect(pendingJobs(ctx, "local").map((job) => job.id)).toEqual([id]);
  expect(claimJob(ctx, "local", id, "cli").claimed).toBe(true);
});

it("resumes persisted pending jobs after the database is reopened", async () => {
  const directory = mkdtempSync(join(tmpdir(), "somun-queue-restart-"));
  const candidate = ctx.db.select().from(schema.candidates).get()!;
  ctx.db.$client.close();
  ctx.db = openDb(join(directory, "queue.db"));
  try {
    ctx.db.insert(schema.candidates).values(candidate).run();
    const id = queueStep(ctx, "local", "draft", cid, "x", "en");
    ctx.db.$client.close(); ctx.db = openDb(join(directory, "queue.db"));
    await processServerJob(ctx);
    expect(row(id).status).toBe("done"); expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(1);
  } finally {
    ctx.db.$client.close(); ctx.db = openDb(":memory:"); rmSync(directory, { recursive: true, force: true });
  }
});

it("does not restore an archived candidate when an in-flight generation completes", async () => {
  const id = queueStep(ctx, "local", "draft", cid, "x", "en");
  let resolve!: (result: LlmResult) => void;
  vi.mocked(runLlm).mockImplementation(() => new Promise((done) => { resolve = done; }));
  const running = processServerJob(ctx);
  await vi.waitFor(() => expect(runLlm).toHaveBeenCalled());
  ctx.db.update(schema.candidates).set({ status: "dropped" }).run();
  resolve(output(draft)); await running;
  expect(row(id).status).toBe("failed");
  expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(0);
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("dropped");
  expect((await request(`/api/candidates/${cid}/redraft`, params)).status).toBe(409);
});

it("keeps an automatic sweep moving when a changed candidate already has a queued digest", async () => {
  updateSettings(ctx, "local", { watch: { mode: "auto", recentDays: 30 } });
  ctx.db.update(schema.candidates).set({ status: "new", updatedAt: Date.now() }).run();
  queueStep(ctx, "local", "digest", cid);
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", releaseNotes: "Newly collected changes" } }).run();
  const candidate = ctx.db.select().from(schema.candidates).get()!;
  ctx.db.insert(schema.candidates).values({ ...candidate, id: undefined, key: "second" }).run();
  expect(await processNewCandidates(ctx, "local")).toBe(1);
  expect(pendingJobs(ctx, "local", "server")).toHaveLength(2);
});

it("serves owners in turn so one backlog does not starve another", async () => {
  const job = (ownerId: string, candidateId: number) => ctx.db.insert(schema.llmJobs).values({ ownerId, kind: "lesson", candidateId, draftId: 1, system: "s", user: ownerId, schemaJson: "{}", status: "pending", executor: "server", createdAt: Date.now() }).run();
  const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "b", repo: "b/c", title: "B", type: "release", key: "b", evidence: { repo: "b/c", repoUrl: "https://github.com/b/c" }, status: "judged", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
  for (let i = 0; i < 3; i++) job("local", cid);
  job("b", other);
  vi.mocked(runLlm).mockResolvedValue(output({ rule: "", category: "none" }));
  for (let i = 0; i < 4; i++) await processServerJob(ctx);
  const served = vi.mocked(runLlm).mock.calls.map((call) => call[1].user);
  // b의 작업은 마지막에 들어왔지만 local의 두 번째 작업보다 먼저 처리된다.
  expect(served.slice(0, 2).sort()).toEqual(["b", "local"]);
  expect(served).toHaveLength(4);
});

it("fails a draft request whose digest kept no highlight after the source check, and says why", async () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", releaseNotes: "Fixes CRLF positions." } }).run();
  const { jobs } = await (await request(`/api/candidates/${cid}/redraft`, params)).json();
  vi.mocked(runLlm).mockResolvedValue(output({ highlights: ["Parsing is now 3x faster."], limitations: [] }));
  await processServerJob(ctx);
  expect(row(jobs[0])).toMatchObject({ status: "failed", error: expect.stringContaining("확인되지 않은 숫자") });
  expect(ctx.db.select().from(schema.llmJobs).all()).toHaveLength(1);
});


it.each([undefined, 1])("introduces a service without change highlights (digest timestamp %s)", async (highlightsAt) => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", readmeExcerpt: "A parser for source code.", highlights: [], highlightsAt } }).run();
  const response = await request(`/api/candidates/${cid}/redraft`, { ...params, introduction: true });
  expect(response.status).toBe(202);
  const jobs = pendingJobs(ctx, "local", "server");
  expect(jobs).toHaveLength(1);
  expect(jobs[0].kind).toBe("draft");
  expect(jobs[0].user).toContain("## First introduction");
  expect(jobs[0].user).toContain("A parser for source code.");
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(1);
});

it("preserves the previous draft when introducing a service again", async () => {
  await request(`/api/candidates/${cid}/redraft`, params);
  await processServerJob(ctx);
  const first = ctx.db.select().from(schema.drafts).get()!;
  const response = await request(`/api/candidates/${cid}/redraft`, { ...params, introduction: true });
  expect(response.status).toBe(202);
  await processServerJob(ctx);
  const drafts = ctx.db.select().from(schema.drafts).all();
  expect(drafts).toHaveLength(2);
  expect(drafts.find((item) => item.id === first.id)).toEqual(first);
  expect(drafts.map((item) => item.version).sort()).toEqual([1, 2]);
});

it.each([undefined, 1])("keeps introduction purpose when rewriting without changes (%s)", async (highlightsAt) => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", description: "A parser", highlights: [], highlightsAt } }).run();
  await request(`/api/candidates/${cid}/redraft`, { ...params, introduction: true });
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).get()?.purpose).toBe("introduction");
  // A publication elsewhere must not change this draft's purpose.
  ctx.db.insert(schema.publications).values({ ownerId: "local", candidateId: cid, channel: "linkedin", url: "https://example.test/post", publishedAt: 1 }).run();
  const response = await request(`/api/candidates/${cid}/redraft`, { ...params, instruction: "Shorter" });
  expect(response.status).toBe(202);
  const job = row((await response.json()).jobs[0]);
  expect(job.kind).toBe("draft");
  expect(job.meta?.draftPurpose).toBe("introduction");
  expect(job.user).toContain("## First introduction");
  expect(job.user).toContain("Previous version");
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).all().map((d) => d.purpose)).toEqual(["introduction", "introduction"]);
});

it("keeps purpose on failure retry and completes a draft after another channel is published", async () => {
  await request(`/api/candidates/${cid}/redraft`, { ...params, introduction: true });
  vi.mocked(runLlm).mockRejectedValueOnce(new Error("offline"));
  await processServerJob(ctx);
  const failed = ctx.db.select().from(schema.llmJobs).get()!;
  ctx.db.update(schema.candidates).set({ status: "published" }).run();
  const retry = await request(`/api/jobs/${failed.id}/retry`);
  expect(retry.status).toBe(202);
  const id = (await retry.json()).jobs[0];
  expect(row(id).meta?.draftPurpose).toBe("introduction");
  await processServerJob(ctx);
  expect(row(id).status).toBe("done");
  expect(ctx.db.select().from(schema.drafts).get()?.purpose).toBe("introduction");
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("published");
});

it.each(["gemini", "local-agent"] as const)("generates another channel of a published candidate with %s", async (provider) => {
  updateSettings(ctx, "local", { llm: { provider } });
  ctx.db.update(schema.candidates).set({ status: "published" }).run();
  const response = await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "linkedin", lang: "ko" }], introduction: true });
  expect(response.status).toBe(202);
  const id = (await response.json()).jobs[0];
  if (provider === "local-agent") {
    const claim = claimJob(ctx, "local", id, "cli");
    expect(completeJob(ctx, "local", id, { claimToken: claim.claimToken!, resultJson: JSON.stringify(draft) }).applied).toBe(true);
  } else await processServerJob(ctx);
  expect(row(id).status).toBe("done");
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("published");
});

it("allows the requested digest and update draft after publication, without automatic judging", async () => {
  ctx.db.update(schema.candidates).set({ status: "published", evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", releaseNotes: "Adds watch mode." } }).run();
  const response = await request(`/api/candidates/${cid}/redraft`, { ...params, introduction: false });
  expect(response.status).toBe(202);
  vi.mocked(runLlm).mockResolvedValueOnce(output({ highlights: ["Adds watch mode."], limitations: [] }));
  await processServerJob(ctx);
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).get()?.purpose).toBe("update");
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("published");
  expect(ctx.db.select().from(schema.judgments).all()).toHaveLength(0);
});

it("rewrites a draft once with the failed checks and keeps the repaired version when it is better", async () => {
  await request(`/api/candidates/${cid}/redraft`, params);
  const long = { title: "", body: `${"Fixes CRLF positions in the editor. ".repeat(10)}https://github.com/a/b` };
  const fixed = { title: "", body: "Fixes CRLF positions in the editor. https://github.com/a/b" };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(long)).mockResolvedValueOnce(output(fixed));
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(3); // repair continues while repairable issues remain (REPAIR_ATTEMPTS)
  const repairPrompt = vi.mocked(runLlm).mock.calls[1][1].user;
  expect(repairPrompt).toContain("## Fix these problems");
  expect(repairPrompt).toContain("- length:");
  expect(repairPrompt).toContain(long.body);
  const saved = ctx.db.select().from(schema.drafts).all();
  expect(saved).toHaveLength(1);
  expect(saved[0].body).toBe(fixed.body);
});

it("keeps the first draft when the repair fails or is not better, and skips repair for clean drafts", async () => {
  const long = { title: "", body: `${"Fixes CRLF positions in the editor. ".repeat(10)}https://github.com/a/b` };
  await request(`/api/candidates/${cid}/redraft`, params);
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(long)).mockRejectedValueOnce(new LlmError("quota", 429, true));
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).all().at(-1)!.body).toBe(long.body);

  await request(`/api/candidates/${cid}/redraft`, { ...params, instruction: "again" });
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(long)).mockResolvedValueOnce(output(long));
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).all().at(-1)!.body).toBe(long.body);

  await request(`/api/candidates/${cid}/redraft`, { ...params, instruction: "clean" });
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output({ title: "", body: "Fixes CRLF positions in the editor. https://github.com/a/b" }));
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(1);
});

it("lets a local worker check its draft before submitting, with the same repair prompt and a renewed lease", async () => {
  updateSettings(ctx, "local", { llm: { provider: "local-agent" } } as never);
  await request(`/api/candidates/${cid}/redraft`, params);
  const job = pendingJobs(ctx, "local")[0];
  expect(job.kind).toBe("draft");
  const { claimToken } = await (await request(`/api/jobs/${job.id}/claim`, { runner: "test" })).json();
  const long = JSON.stringify({ title: "", body: `${"Fixes CRLF positions in the editor. ".repeat(10)}https://github.com/a/b` });
  ctx.db.update(schema.llmJobs).set({ claimedAt: Date.now() - 60_000 }).where(eq(schema.llmJobs.id, job.id)).run();
  const check = await (await request(`/api/jobs/${job.id}/check`, { claimToken, resultJson: long })).json();
  expect(check.issues.map((i: { rule: string }) => i.rule)).toContain("length");
  expect(check.repairUser).toContain("## Fix these problems");
  expect(row(job.id).claimedAt).toBeGreaterThan(Date.now() - 5_000);
  const other = await (await request(`/api/jobs/${job.id}/check`, { claimToken: "00000000-0000-4000-8000-000000000000", resultJson: long })).json();
  expect(other).toEqual({ issues: [] });
  const clean = await (await request(`/api/jobs/${job.id}/check`, { claimToken, resultJson: JSON.stringify(draft) })).json();
  expect(clean).toEqual({ issues: [], comparisonText: JSON.stringify({ body: draft.body }) });
  const empty = await (await request(`/api/jobs/${job.id}/check`, { claimToken, resultJson: JSON.stringify({ title: "", body: "" }) })).json();
  expect(empty.issues).toEqual([{ rule: "empty_body" }]);
});

it('keeps the grounded first draft when a shorter repair invents a measurement', async () => {
  updateSettings(ctx, 'local', { channelLangs: {show_gn:['ko']} });
  await request(`/api/candidates/${cid}/redraft`, { targets:[{channel:'show_gn',lang:'ko'}] });
  const first = { title:'Show GN: b', body:`${'Fixes CRLF positions. '.repeat(160)}https://github.com/a/b` };
  const repair = { title:'Show GN: b', body:'무엇이 달라졌나\nCRLF positions are fixed, now 40% faster. https://github.com/a/b' };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(repair));
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(3); // first + 2 attempts; the third returns nothing and the loop stops
  expect(ctx.db.select().from(schema.drafts).all()[0].body).toBe(first.body);
});

it('rejects a redraft in a language the channel does not use', async () => {
  updateSettings(ctx, 'local', { channelLangs: { disquiet: ['ko'] } });
  const response = await request(`/api/candidates/${cid}/redraft`, { introduction: true, targets: [{ channel: 'disquiet', lang: 'en' }] });
  expect(response.status).toBe(400);
  expect(ctx.db.select().from(schema.llmJobs).all()).toHaveLength(0);
  const ok = await request(`/api/candidates/${cid}/redraft`, { introduction: true, targets: [{ channel: 'disquiet', lang: 'ko' }] });
  expect(ok.status).toBe(202);
});

it('rejects prepare-drafts requests without a target before enqueuing model calls', async () => {
  updateSettings(ctx, 'local', {channelLangs:{x:[], linkedin:[], show_hn:[], show_gn:[]}});
  const response=await request('/api/candidates/judge', {ids:[cid]});
  expect(response.status).toBe(400);
  expect((await response.json()).error).toContain('채널과 언어');
  expect(ctx.db.select().from(schema.llmJobs).all()).toHaveLength(0);
});

it("preserves a completed digest when the daily limit blocks its next stage", async () => {
  ctx.env.geminiKeys = JSON.stringify({ "free-1": "fixture" });
  ctx.env.sharedModelDailyLimit = 1;
  const id = queueStep(ctx, "local", "digest", cid);
  vi.mocked(runLlm).mockReset().mockResolvedValue(output({ highlights: ["Fixes CRLF positions."], limitations: [] }));
  await processServerJob(ctx);
  expect(row(id).status).toBe("done");
  expect((ctx.db.select().from(schema.candidates).get()!.evidence as { highlights: string[] }).highlights).toEqual(["Fixes CRLF positions."]);
  const judge = ctx.db.select().from(schema.llmJobs).all().find((job) => job.kind === "judge")!;
  expect(judge.status).toBe("failed");
  expect(judge.error).toContain("공유 모델 실행 한도");
  expect(runLlm).toHaveBeenCalledTimes(1);
});

it("keeps the first draft when automatic repair has no shared execution capacity left", async () => {
  ctx.env.geminiKeys = JSON.stringify({ "free-1": "fixture" });
  ctx.env.sharedModelDailyLimit = 1;
  const long = { title: "", body: `${"Fixes CRLF positions. ".repeat(25)}https://github.com/a/b` };
  await request(`/api/candidates/${cid}/redraft`, params);
  vi.mocked(runLlm).mockReset().mockResolvedValue(output(long));
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe(long.body);
  expect(runLlm).toHaveBeenCalledTimes(1);
  expect(ctx.usage.record).toHaveBeenCalledTimes(1);
});

it("releases the completed stage's queue slot before admitting its follow-up", async () => {
  ctx.env.geminiKeys = JSON.stringify({ "free-1": "fixture" });
  ctx.env.sharedModelPendingLimit = 1;
  const id = queueStep(ctx, "local", "digest", cid);
  vi.mocked(runLlm).mockReset().mockResolvedValue(output({ highlights: ["Fixes CRLF positions."], limitations: [] }));
  await processServerJob(ctx);
  expect(row(id).status).toBe("done");
  expect(ctx.db.select().from(schema.llmJobs).all().find((job) => job.kind === "judge")!.status).toBe("pending");
});

it("charges repair against the actual shared model config even if settings change during generation", async () => {
  ctx.env.geminiKeys = JSON.stringify({ "free-1": "fixture" });
  ctx.env.sharedModelDailyLimit = 1;
  const long = { title: "", body: `${"Fixes CRLF positions. ".repeat(25)}https://github.com/a/b` };
  await request(`/api/candidates/${cid}/redraft`, params);
  vi.mocked(runLlm).mockReset().mockImplementation(async () => {
    updateSettings(ctx, "local", { llm: { provider: "local-agent" } });
    return output(long);
  });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(1);
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe(long.body);
  expect(ctx.usage.record).toHaveBeenCalledTimes(1);
});


it("repairs an owned custom-channel sentence overflow before saving the draft", async () => {
  const preset: CustomChannel = { ...channelSpec("threads"), id: "custom_short", label: "Short", maxSentences: 3, identity: { audience: "Developers", purpose: "Get feedback", tone: "Conversational", structure: "Task, operation, question" } };
  updateSettings(ctx, "local", { customChannels: [preset], channelLangs: { [preset.id]: ["en"] } });
  const first = { title: "", body: "Fixes CRLF positions. Reads the source. Needs review. Which files do you use?" };
  const repaired = { title: "", body: "Fixes CRLF positions. Which files do you use?" };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(repaired));
  const response = await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: preset.id, lang: "en" }] });
  expect(response.status).toBe(202);
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(2);
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("sentence_count");
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe(repaired.body);
  expect(saved.lint.find((r) => r.rule === "sentence_count")?.ok).toBe(true);
});


it("automatically removes unsupported praise even when the original draft passes format checks", async () => {
  const first = { title: "", body: "Fixes CRLF positions. It would be really useful for developers." };
  const repaired = { title: "", body: "Fixes CRLF positions. Which files do you use?" };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(repaired));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "en" }] });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(3); // repair continues while repairable issues remain (REPAIR_ATTEMPTS)
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("endorsement_need_review");
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe(repaired.body);
  expect(saved.lint.find((r) => r.rule === "endorsement_need_review")?.ok).toBe(true);
});

it("keeps the endorsement warning when a bounded automatic repair fails", async () => {
  const first = { title: "", body: "Fixes CRLF positions. I recommend this tool." };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockRejectedValueOnce(new Error("upstream failure"));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "en" }] });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(2);
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe(first.body);
  expect(saved.lint.find((r) => r.rule === "endorsement_need_review")?.ok).toBe(false);
});


it("preserves required 해요체 when an endorsement repair returns formal endings", async () => {
  const first = { title: "", body: "CRLF 위치를 수정해요. 정말 유용할 것 같아요." };
  const changedTone = { title: "", body: "CRLF 위치를 수정합니다." };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(changedTone));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "ko" }] });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(3); // repair continues while repairable issues remain (REPAIR_ATTEMPTS)
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe("CRLF 위치를 수정해요.");
  expect(saved.lint.find((r) => r.rule === "endorsement_need_review")?.ok).toBe(true);
  expect(JSON.parse(ctx.db.select().from(schema.llmJobs).get()!.resultJson!).body).toBe(changedTone.body);
});


it("automatically rewrites a generic Threads trial question into a concrete workflow question", async () => {
  const first = { title: "", body: "Fixes CRLF positions. Have you tried this tool?" };
  const revised = { title: "", body: "Fixes CRLF positions. Which line endings do you use?" };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(revised));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "en" }] });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(3); // repair continues while repairable issues remain (REPAIR_ATTEMPTS)
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("question_specificity");
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe(revised.body);
});


it("repairs and adopts the required Korean channel register once, even with a conflicting general voice guide", async () => {
  updateSettings(ctx, "local", { voice: { preset: "plain", guide: "한국어는 합니다체로 작성합니다.", useExamples: false } });
  vi.mocked(runLlm).mockResolvedValueOnce(output({ title: "", body: "a/b는 CRLF 위치를 수정합니다." })).mockResolvedValueOnce(output({ title: "", body: "a/b는 CRLF 위치를 수정해요." }));
  queueStep(ctx, "local", "draft", cid, "threads", "ko", { introduction: false });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(2);
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("For register_mismatch");
  expect(ctx.db.select().from(schema.drafts).get()?.body).toBe("a/b는 CRLF 위치를 수정해요.");
  expect(ctx.db.select().from(schema.drafts).get()?.lint).toContainEqual({ rule: "register_mismatch", ok: true });
  expect(await processServerJob(ctx)).toBe(false);
});

it("keeps explicit formal editor instructions above the channel register", async () => {
  vi.mocked(runLlm).mockResolvedValue(output({ title: "", body: "a/b는 CRLF 위치를 수정합니다." }));
  queueStep(ctx, "local", "draft", cid, "threads", "ko", { introduction: false, instruction: "합니다체로 써주세요." });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledOnce();
  expect(ctx.db.select().from(schema.drafts).get()?.lint?.some(l => l.rule === "register_mismatch")).toBe(false);
});


it("repairs sentence overflow using the same expanded introduction budget", async () => {
  const first = { title: "", body: "Reads source code. Opens the file. Reads the lines. Finds the positions. Handles CRLF. Shows the output. Lists the locations." };
  const repaired = { title: "", body: "Reads source code. Fixes CRLF positions. Shows the source locations." };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(repaired));
  const response = await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "en" }], introduction: true });
  expect(response.status).toBe(202);
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(3); // repair continues while repairable issues remain (REPAIR_ATTEMPTS)
  const repair = vi.mocked(runLlm).mock.calls[1][1].user;
  expect(repair).toContain("sentence_count");
  expect(repair).toContain("Maximum 6 sentences");
  expect(repair).not.toContain("Maximum 2 sentences");
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe(repaired.body);
  expect(saved.purpose).toBe("introduction");
  expect(saved.lint.find((r) => r.rule === "sentence_count")?.ok).toBe(true);
  expect(saved.lint.find((r) => r.rule === "introduction_habit_question")?.ok).toBe(true);
});


it.each(["평소 써보셨나요?", "어떻게 생각하시나요?"])("keeps introduction question repairs consistent: %s", async (question) => {
  const first = { title: "", body: `소스 위치를 표시해요. ${question}` };
  const repaired = { title: "", body: "소스 위치를 표시해요." };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(repaired));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "ko" }], introduction: true });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(3); // repair continues while repairable issues remain (REPAIR_ATTEMPTS)
  const repair = vi.mocked(runLlm).mock.calls[1][1].user;
  expect(repair).toContain("For question_specificity: delete the generic closing question");
  expect(repair).not.toContain("then one concrete question about the reader");
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe(repaired.body);
});


it("attempts bounded repairs for an introduction habit question and keeps the warning if they fail", async () => {
  const first = { title: "", body: "Reads source code. How do you usually read code?" };
  vi.mocked(runLlm).mockReset().mockResolvedValue(output(first));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "en" }], introduction: true });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(4); // first + REPAIR_ATTEMPTS attempts, none better
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe(first.body);
  expect(saved.lint.find((r) => r.rule === "introduction_habit_question")?.ok).toBe(false);
  const edited = await request(`/api/drafts/${saved.id}/edit`, { body: "Reads source code.", markCopied: false });
  expect(edited.status).toBe(200);
  expect(ctx.db.select().from(schema.drafts).get()!.lint.find((r) => r.rule === "introduction_habit_question")?.ok).toBe(true);
  expect(runLlm).toHaveBeenCalledTimes(4); // saving an edit makes no model call
});

it("repairs duplicate introduction sentences while preserving the source and product context", async () => {
  const first = { title: "", body: "b is a tool. Reads source code. Reads source code." };
  const repaired = { title: "", body: "Read source code with b to find CRLF positions." };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(repaired));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "en" }], introduction: true });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(2);
  const original = vi.mocked(runLlm).mock.calls[0][1].user;
  const repair = vi.mocked(runLlm).mock.calls[1][1].user;
  const source = original.slice(original.indexOf("\n## Facts\n"), original.indexOf("\n## Selected channel contract\n"));
  expect(repair).toContain(source);
  expect(repair).not.toContain("introduction_definition_opening");
  expect(repair).toContain("preserving its source-backed product identity");
  expect(repair).toContain("introduction_repeated_sentence");
  expect(repair).not.toContain("## First introduction\n");
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe(repaired.body);
});

it.each(["server", "local"] as const)("prepares generated introductions consistently for %s while preserving the original response", async executor => {
  if (executor === "local") updateSettings(ctx, "local", { llm: { provider: "local-agent", agentCli: "codex" } });
  const first = "b는 Windows와 Mac에서 파일 창을 엽니다.";
  const next = "파일 창에서 SSH로 원격 폴더를 열고 항목을 복사합니다.";
  const link = "\nhttps://github.com/a/b";
  const raw = { title: "", body: `${first} ${next}${link}` };
  const id = queueStep(ctx, "local", "draft", cid, "x", "ko", { introduction: true });
  if (executor === "server") {
    vi.mocked(runLlm).mockResolvedValueOnce(output(raw));
    await processServerJob(ctx);
    expect(runLlm).toHaveBeenCalledOnce();
  } else {
    const claim = claimJob(ctx, "local", id, "test-agent");
    const checked = await (await request(`/api/jobs/${id}/check`, { claimToken: claim.claimToken, resultJson: JSON.stringify(raw) })).json();
    expect(checked.comparisonText).toBe(JSON.stringify({ body: raw.body }));
    expect(checked.issues).toEqual([]);
    completeJob(ctx, "local", id, { claimToken: claim.claimToken!, resultJson: JSON.stringify(raw), model: "fixture" });
  }
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe(raw.body);
  expect(JSON.parse(row(id).resultJson!).body).toBe(raw.body);
  const edited = await request(`/api/drafts/${saved.id}/edit`, { body: raw.body, markCopied: false });
  expect(edited.status).toBe(200);
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe(raw.body);
});

it.each(["server", "local"] as const)("preserves configured banned phrases through %s introduction preparation", async executor => {
  updateSettings(ctx, "local", { bannedPhrases: ["소개합니다"], ...(executor === "local" ? { llm: { provider: "local-agent" } } : {}) });
  const raw = { title: "", body: "파일 창에서 원격 폴더를 여는 b를 소개합니다." };
  const id = queueStep(ctx, "local", "draft", cid, "threads", "ko", { introduction: true });
  if (executor === "server") {
    vi.mocked(runLlm).mockResolvedValue(output(raw));
    await processServerJob(ctx);
  } else {
    const claim = claimJob(ctx, "local", id, "test-agent");
    const checked = await (await request(`/api/jobs/${id}/check`, { claimToken: claim.claimToken, resultJson: JSON.stringify(raw) })).json();
    expect(checked.issues).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "banned_phrases", detail: "소개합니다" })]));
    expect(checked.comparisonText).toBe(JSON.stringify({ body: raw.body }));
    completeJob(ctx, "local", id, { claimToken: claim.claimToken!, resultJson: JSON.stringify(raw), model: "fixture" });
  }
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe(raw.body);
  expect(saved.lint).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "banned_phrases", ok: false, detail: "소개합니다" })]));
});


it("does not repair or reorder an accurate product category introduction", async () => {
  const body = "b는 원격 기기의 화면을 조작하고 파일을 복사하는 소프트웨어입니다. 파일 창에서 다른 기기의 폴더를 엽니다. https://github.com/a/b";
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output({ title: "", body }));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }], introduction: true });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledOnce();
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe(body);
});


it.each([true, false])("repairs a Korean X body that exceeds the weighted limit (introduction=%s)", async introduction => {
  const id = queueStep(ctx, "local", "draft", cid, "x", "ko", { introduction });
  const long = { title: "", body: `b ${"가".repeat(128)} https://github.com/a/b` };
  const fixed = { title: "", body: "b는 저장한 로그를 검색하는 CLI입니다. https://github.com/a/b" };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(long)).mockResolvedValueOnce(output(fixed));
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(2);
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("282/280");
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("Korean/CJK characters count as 2");
  if (introduction) {
    const edit = vi.mocked(runLlm).mock.calls[1][1].user;
    expect(edit).toContain("Do not choose a different FAQ");
  }
  expect(row(id).status).toBe("done");
  expect(ctx.db.select().from(schema.drafts).get()?.body).toBe(fixed.body);
});


it("repairs a default introduction whose public name appears only in its URL", async () => {
  const first = { title: "", body: "Fixes CRLF positions. https://github.com/a/b" };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(draft));
  queueStep(ctx, "local", "draft", cid, "x", "en", { introduction: true });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(2);
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("introduction_name_missing");
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("제품명 b");
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.body).toBe(draft.body);
  expect(saved.lint.find(r => r.rule === "introduction_name_missing")?.ok).toBe(true);
});

it("keeps the missing-name warning when every bounded repair still omits it", async () => {
  const first = { title: "", body: "Fixes CRLF positions. https://github.com/a/b" };
  vi.mocked(runLlm).mockReset().mockResolvedValue(output(first));
  queueStep(ctx, "local", "draft", cid, "threads", "en", { introduction: true });
  await processServerJob(ctx);
  expect(runLlm).toHaveBeenCalledTimes(4); // first + REPAIR_ATTEMPTS attempts, none better
  expect(ctx.db.select().from(schema.drafts).get()!.lint).toContainEqual(expect.objectContaining({ rule: "introduction_name_missing", ok: false }));
});

it("keeps repairing up to the attempt limit while each rewrite is better, then stops (REPAIR_ATTEMPTS)", async () => {
  await request(`/api/candidates/${cid}/redraft`, { ...params, introduction: false });
  const longest = { title: "", body: `${"Fixes CRLF positions in the editor. ".repeat(12)}https://github.com/a/b` };
  const longer = { title: "", body: `${"Fixes CRLF positions in the editor. ".repeat(9)}https://github.com/a/b` };
  const fixed = { title: "", body: "Fixes CRLF positions in the editor. https://github.com/a/b" };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(longest)).mockResolvedValueOnce(output(longer)).mockResolvedValueOnce(output(fixed));
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe(fixed.body);
});

it("asks the judge again when its reasoning has broken Korean, and keeps the clean answer", async () => {
  const broken = { scores: { runnable: 2, numbers: 0, lesson: 0, novelty: 2, audience: 2 }, reasoning: "여러 코딩 아젠트를 다루는 도구입니다.", suggestedChannels: ["x"], angle: "b를 소개합니다." };
  const clean = { ...broken, reasoning: "여러 코딩 에이전트를 다루는 도구입니다.", angle: "b는 기다리는 에이전트를 알려 줍니다." };
  queueStep(ctx, "local", "judge", cid);
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(broken)).mockResolvedValueOnce(output(clean));
  await processServerJob(ctx);
  expect(vi.mocked(runLlm).mock.calls[1][1].user).toContain("## Fix before returning");
  const j = ctx.db.select().from(schema.judgments).get()!;
  expect(j.reasoning).toBe(clean.reasoning);
  expect(j.angle).toBe(clean.angle);
});

it("critiques an introduction against the sources, fixes the quoted problems, and keeps the fix only when checks do not get worse", async () => {
  ctx.env.introductionEditor = true;
  const first = { title: "", body: "b는 파일 창을 엽니다. https://github.com/a/b" };
  const fixed = { title: "", body: "b는 원격 폴더를 파일 창으로 엽니다. https://github.com/a/b" };
  const worse = { title: "", body: "지금 바로 b를 사용해 보세요! https://github.com/a/b" };
  const problem = { publishable: false, problems: ["\"파일 창\"만으로는 무엇을 여는지 알 수 없습니다(원문: 원격 폴더)."] };
  queueStep(ctx, "local", "draft", cid, "x", "ko", { introduction: true });
  // 한국어 초안은 일반 비평 뒤 한국어 표현 비평을 한 번 더 거친다. 인용이 초안에 있는 지적만 편집에 넘긴다.
  const korean = { problems: [{ quote: "창을 엽니다", why: "무엇을 여는지 모호합니다", fix: "폴더를 엽니다" }, { quote: "초안에 없는 인용구", why: "x", fix: "y" }] };
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(problem)).mockResolvedValueOnce(output(korean)).mockResolvedValueOnce(output(fixed)).mockResolvedValueOnce(output({ publishable: true, problems: [] })).mockResolvedValueOnce(output({ problems: [] }));
  await processServerJob(ctx);
  const calls = vi.mocked(runLlm).mock.calls;
  expect(calls[1][1].system).toContain("strict independent editor");
  expect(calls[2][1].system).toContain("한국어 원어민 교정자");
  expect(calls[3][1].user).toContain("원격 폴더");
  expect(calls[3][1].user).toContain("폴더를 엽니다");
  expect(calls[3][1].user).not.toContain("초안에 없는 인용구");
  expect(calls).toHaveLength(6);
  expect(ctx.db.select().from(schema.drafts).all().at(-1)!.body).toBe(fixed.body);
  queueStep(ctx, "local", "draft", cid, "x", "ko", { introduction: true, instruction: "다시" });
  vi.mocked(runLlm).mockReset().mockResolvedValueOnce(output(first)).mockResolvedValueOnce(output(problem)).mockResolvedValueOnce(output({ problems: [] })).mockResolvedValueOnce(output(worse));
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).all().at(-1)!.body).toBe(first.body);
});

it("lints a queued introduction against the approved line it was asked to keep", async () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", homepage: "https://b.dev", readmeExcerpt: "b fixes CRLF positions.", highlights: [], highlightsAt: 1 } }).run();
  ctx.db.insert(schema.repoProfiles).values({ ownerId: "local", repo: "a/b", readmeHash: "h", profile: { what: "b", audience: "", why: "", claims: [], stage: "stable", limitations: [], naming: "b", avoid: [] }, edits: { oneLinerKo: "b는 줄바꿈 위치를 바로잡아 줍니다." }, model: "m", generatedAt: 1, createdAt: 1, updatedAt: 1 }).run();
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }], introduction: true });
  // 작업이 기다리는 사이 승인 문장이 바뀌었다.
  ctx.db.update(schema.repoProfiles).set({ edits: { oneLinerKo: "b는 새 문장입니다." } }).run();
  vi.mocked(runLlm).mockResolvedValue(output({ title: "", body: "b는 줄바꿈 위치를 바로잡아 줍니다.\nhttps://b.dev" }));
  await processServerJob(ctx);
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.lint.filter((l) => !l.ok).map((l) => l.rule)).not.toContain("approved_oneliner_changed");
});

it("adds the authorship sentence to the Show GN opening only after the owner marks the product", async () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", homepage: "https://b.dev", readmeExcerpt: "b fixes CRLF positions.", highlights: [], highlightsAt: 1 } }).run();
  ctx.db.insert(schema.repoProfiles).values({ ownerId: "local", repo: "a/b", readmeHash: "h", profile: { what: "b", audience: "", why: "", claims: [], stage: "stable", limitations: [], naming: "b", avoid: [], authored: true }, edits: { oneLinerKo: "b는 줄바꿈 위치를 바로잡아 줍니다." }, model: "m", generatedAt: 1, createdAt: 1, updatedAt: 1 }).run();
  // 모델이 만든 프로필에 섞여 온 표시는 받지 않는다.
  expect((await (await app.request("/api/profiles/a/b", { headers })).json()).profile.authored).toBe(false);
  expect((await app.request("/api/profiles/a/b", { method: "PATCH", headers, body: JSON.stringify({ authored: true }) })).status).toBe(200);
  const opening = "b는 줄바꿈 위치를 바로잡아 줍니다. 제가 만든 도구입니다.";
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "show_gn", lang: "ko" }], introduction: true });
  expect(ctx.db.select().from(schema.llmJobs).all().at(-1)!.meta?.approvedLine).toBe(opening);
  vi.mocked(runLlm).mockResolvedValue(output({ title: "b - 줄바꿈 위치를 바로잡는 도구", body: `${opening}\n\nhttps://b.dev` }));
  await processServerJob(ctx);
  const saved = ctx.db.select().from(schema.drafts).get()!;
  expect(saved.lint.filter((l) => !l.ok).map((l) => l.rule)).not.toContain("approved_oneliner_changed");
  expect(saved.lint.find((l) => l.rule === "approved_line")?.detail).toBe(opening);
});

it("does not require an approved line that was added after the job was queued", async () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", homepage: "https://b.dev", readmeExcerpt: "b fixes CRLF positions.", highlights: [], highlightsAt: 1 } }).run();
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }], introduction: true });
  ctx.db.insert(schema.repoProfiles).values({ ownerId: "local", repo: "a/b", readmeHash: "h", profile: { what: "b", audience: "", why: "", claims: [], stage: "stable", limitations: [], naming: "b", avoid: [] }, edits: { oneLinerKo: "b는 새로 승인한 문장입니다." }, model: "m", generatedAt: 1, createdAt: 1, updatedAt: 1 }).run();
  vi.mocked(runLlm).mockResolvedValue(output({ title: "", body: "b는 줄바꿈 위치를 바로잡아 줍니다.\nhttps://b.dev" }));
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).get()!.lint.filter((l) => !l.ok).map((l) => l.rule)).not.toContain("approved_oneliner_changed");
});

it("skips the final introduction edit when the approved line is the post", async () => {
  ctx.env.introductionEditor = undefined;
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", homepage: "https://b.dev", readmeExcerpt: "b fixes CRLF positions.", highlights: [], highlightsAt: 1 } }).run();
  ctx.db.insert(schema.repoProfiles).values({ ownerId: "local", repo: "a/b", readmeHash: "h", profile: { what: "b", audience: "", why: "", claims: [], stage: "stable", limitations: [], naming: "b", avoid: [] }, edits: { oneLinerKo: "b는 줄바꿈 위치를 바로잡아 줍니다." }, model: "m", generatedAt: 1, createdAt: 1, updatedAt: 1 }).run();
  vi.mocked(runLlm).mockResolvedValue(output({ title: "", body: "b는 줄바꿈 위치를 바로잡아 줍니다." }));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "ko" }], introduction: true });
  await processServerJob(ctx);
  // 비평·편집 단계를 부르지 않는다(사실 추출과 생성만).
  const { INTRODUCTION_CRITIC_SYSTEM, INTRODUCTION_EDITOR_SYSTEM } = await import("../core/introduction-editor.js");
  const systems = vi.mocked(runLlm).mock.calls.map((c) => c[1].system);
  expect(systems).not.toContain(INTRODUCTION_CRITIC_SYSTEM);
  expect(systems).not.toContain(INTRODUCTION_EDITOR_SYSTEM);
  expect(ctx.db.select().from(schema.drafts).get()!.body).toBe("b는 줄바꿈 위치를 바로잡아 줍니다.");
});

it("keeps approved introductions out of candidate comparison", async () => {
  ctx.env.introductionEditor = undefined;
  ctx.env.introCandidates = 3;
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", homepage: "https://b.dev", readmeForChecks: "# b\nb fixes CRLF positions.", readmeTruncated: false, highlights: [], highlightsAt: 1 } }).run();
  ctx.db.insert(schema.repoProfiles).values({ ownerId: "local", repo: "a/b", readmeHash: "h", profile: { what: "b", audience: "", why: "", claims: [], stage: "stable", limitations: [], naming: "b", avoid: [] }, edits: { oneLinerKo: "b는 줄바꿈 위치를 바로잡아 줍니다." }, model: "m", generatedAt: 1, createdAt: 1, updatedAt: 1 }).run();
  vi.mocked(runLlm).mockResolvedValue(output({ title: "", body: "b는 줄바꿈 위치를 바로잡아 줍니다." }));
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "ko" }], introduction: true });
  await processServerJob(ctx);
  const { INTRODUCTION_CRITIC_SYSTEM } = await import("../core/introduction-editor.js");
  expect(vi.mocked(runLlm).mock.calls.map((c) => c[1].system)).not.toContain(INTRODUCTION_CRITIC_SYSTEM);
});

it("uses the queued approved line as evidence for the number check", async () => {
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", homepage: "https://b.dev", readmeExcerpt: "b fixes CRLF positions.", highlights: [], highlightsAt: 1 } }).run();
  ctx.db.insert(schema.repoProfiles).values({ ownerId: "local", repo: "a/b", readmeHash: "h", profile: { what: "b", audience: "", why: "", claims: [], stage: "stable", limitations: [], naming: "b", avoid: [] }, edits: { oneLinerKo: "b는 줄바꿈 37곳을 바로잡아 줍니다." }, model: "m", generatedAt: 1, createdAt: 1, updatedAt: 1 }).run();
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }], introduction: true });
  ctx.db.update(schema.repoProfiles).set({ edits: { oneLinerKo: "b는 새 문장입니다." } }).run();
  vi.mocked(runLlm).mockResolvedValue(output({ title: "", body: "b는 줄바꿈 37곳을 바로잡아 줍니다.\nhttps://b.dev" }));
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).get()!.lint.filter((l) => !l.ok).map((l) => l.rule)).not.toContain("numbers_need_review");
});

it("retitles a published blog post from the supplied text and saves the candidates as a blog draft", async () => {
  const post = "# 카카오톡 대화 분석 서비스를 하루 만에 배포한 이야기\n\n톡까는 카카오톡 대화 내보내기 파일로 대화 패턴과 성격, 관계를 분석합니다. 하루 만에 만들어 배포했고, 만들고 보니 AI 제품에서 어려운 건 AI가 아니었습니다. 프롬프트보다 파일 형식과 개인정보 처리가 더 오래 걸렸습니다.\n\n글 끝에는 바로 써 볼 수 있는 톡까 링크가 있습니다. 내보내기 파일을 올리면 대화 패턴과 관계를 분석한 결과를 보여 줍니다. 분석이 끝난 파일은 서버에 남기지 않습니다.";
  const brief = { url: "https://jiun.dev/posts/tokka-kakaotalk-analysis/", title: "카카오톡 대화 분석 서비스를 하루 만에 배포한 이야기", description: "톡까를 하루 만에 만들어 배포했습니다.", body: post, queries: [{ query: "카톡 대화 분석 프롬프트", impressions: 87, position: 9.1 }], frontTerms: ["카톡 대화 분석", "카카오톡 대화 분석"], avoid: ["브랜든"] };
  const res = await request("/api/blog-posts/retitle", brief);
  expect(res.status).toBe(202);
  const { candidateId } = await res.json() as { candidateId: number };
  // 요청마다 자기 글감을 만든다(다른 요청의 검색어·금지어가 이 초안 검사에 섞이지 않는다). 자동 처리 대상(new)이 아니다.
  const second = (await (await request("/api/blog-posts/retitle", { ...brief, avoid: ["톡까"] })).json() as { candidateId: number }).candidateId;
  expect(second).not.toBe(candidateId);
  expect(ctx.db.select().from(schema.candidates).all().filter((c) => c.id === candidateId || c.id === second).map((c) => c.status)).toEqual(["drafted", "drafted"]);
  expect((await request("/api/blog-posts/retitle", { ...brief, url: "http://jiun.dev/x" })).status).toBe(400);
  const body = [
    "카톡 대화 분석 서비스 톡까를 하루 만에 만들어 배포한 과정 — '카톡 대화 분석' 검색어와 글의 개발기 부분에 맞춥니다.",
    "카카오톡 대화 분석을 AI로 해 보고 배운 것, 톡까 개발기 — '카카오톡 대화 분석' 검색어와 글의 결론 부분에 맞춥니다.",
    "카톡 대화 분석 프롬프트보다 어려웠던 것, 톡까를 만들며 — '카톡 대화 분석 프롬프트' 검색어와 글의 문제의식에 맞춥니다.",
  ].join("\n");
  vi.mocked(runLlm).mockResolvedValue(output({ title: "", body }));
  while (await processServerJob(ctx)) { /* 두 요청의 작업을 모두 처리한다 */ }
  // 보정 단계를 부르지 않는다(작업마다 생성 한 번).
  expect(vi.mocked(runLlm).mock.calls).toHaveLength(2);
  const drafts = ctx.db.select().from(schema.drafts).all();
  // 두 번째 요청의 금지어("톡까")는 그 요청의 초안에만 걸린다.
  expect(drafts.find((d) => d.candidateId === second)!.lint.filter((l) => !l.ok).map((l) => l.rule)).toContain("retitle_avoid");
  const saved = drafts.filter((d) => d.candidateId === candidateId).at(-1)!;
  expect(saved.channel).toBe("blog");
  expect(saved.purpose).toBe("retitle");
  expect(saved.body).toBe(body);
  expect(saved.lint.filter((l) => !l.ok).map((l) => l.rule)).toEqual([]);
  expect(vi.mocked(runLlm).mock.calls[0]![1].user).toContain("프롬프트보다 파일 형식과 개인정보 처리가");
  // 다시 쓰기는 분석을 거치지 않고 같은 요청으로 제목 후보를 다시 만든다.
  expect((await request(`/api/candidates/${candidateId}/redraft`, { targets: [{ channel: "blog", lang: "ko" }], instruction: "더 짧게" })).status).toBe(202);
  const job = ctx.db.select().from(schema.llmJobs).all().at(-1)!;
  expect(job.kind).toBe("draft");
  expect(job.user.startsWith("## Retitle an already published post\n")).toBe(true);
  expect(job.user).toContain("더 짧게");
  expect(job.user).toContain(`## Previous candidates\n${body}`);
  // 제목 후보 목록을 복사해도 블로그 개요의 문체 예시로 저장하지 않는다.
  expect((await app.request(`/api/drafts/${saved.id}/edit`, { method: "POST", headers, body: JSON.stringify({ body, markCopied: true }) })).status).toBe(200);
  expect(ctx.db.select().from(schema.examples).all().filter((e) => e.channel === "blog")).toHaveLength(0);
  // 다른 채널 글·재분석은 만들지 않는다. 복사한 목록은 게시 대기로 세지 않고, 게시로 기록할 수도 없다.
  expect((await request(`/api/candidates/${candidateId}/redraft`, { targets: [{ channel: "x", lang: "ko" }] })).status).toBe(409);
  expect((await request(`/api/candidates/${candidateId}/rejudge`)).status).toBe(409);
  const { awaitingPublication } = await import("./candidates.js");
  expect(awaitingPublication(ctx, "local").map((a) => a.candidateId)).not.toContain(candidateId);
  const { registerPublication } = await import("./publications.js");
  expect(() => registerPublication(ctx, "local", { candidateId, draftId: saved.id, channel: "blog", url: "https://jiun.dev/posts/tokka-kakaotalk-analysis/" })).toThrow();
  // 시작 때 옛 글감 병합이 제목 요청 글감을 합치거나 지우지 않는다. 주간 고르기에도 오르지 않는다.
  const { migrateLegacyCandidates } = await import("./candidates.js");
  migrateLegacyCandidates(ctx);
  expect(ctx.db.select().from(schema.candidates).all().filter((c) => c.id === candidateId || c.id === second)).toHaveLength(2);
  const { rankForPick } = await import("./weekly-pick.js");
  expect(rankForPick(ctx, "local").map((r) => r.id)).not.toContain(candidateId);
  expect(job.meta?.draftPurpose).toBe("retitle");
});

const STORY_README = "# b\n\nb는 crontab을 읽어 겹치는 작업을 보여 줍니다. 백업 작업 두 개가 새벽 3시에 함께 돌다가 디스크가 꽉 찬 뒤에 만들었습니다.";
const STORY_ORIGIN = "백업 작업 두 개가 새벽 3시에 함께 돌다가 디스크가 꽉 찬 뒤에 만들었습니다.";
const STORY_PLAIN = "b는 crontab을 읽어 겹치는 작업을 보여 줍니다.\n\nhttps://github.com/a/b";
const STORY_TOLD = "b는 crontab을 읽어 겹치는 작업을 보여 줍니다. 새벽 3시에 백업 작업 두 개가 함께 돌아 디스크가 꽉 찬 일이 계기였습니다.\n\nhttps://github.com/a/b";
/** 요청한 스키마로 어느 단계인지 가려 답한다. */
const storyModel = (answers: { story: unknown; draft: string; edited: string }) => vi.mocked(runLlm).mockImplementation(async (_config, prompt) => {
  const props = Object.keys((prompt.schema as { properties: object }).properties);
  if (props.includes("origin")) { if (answers.story instanceof Error) throw answers.story; return output(answers.story); }
  if (props.includes("prerequisites")) return output({ prerequisites: [], actions: [] });
  if (props.includes("publishable")) return output({ publishable: false, problems: ["계기 문장을 빼세요."] });
  if (props.includes("problems")) return output({ problems: [] });
  return output({ title: "", body: prompt.user.includes("## Draft to edit") ? answers.edited : answers.draft });
});
const storyDraft = async (targets = [{ channel: "x", lang: "ko" }]) => {
  ctx.env.introductionEditor = undefined;
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", description: "겹치는 작업을 보여 주는 도구", readmeForChecks: STORY_README, readmeTruncated: false } }).run();
  await request(`/api/candidates/${cid}/redraft`, { targets, introduction: true });
  while (await processServerJob(ctx));
  return ctx.db.select().from(schema.drafts).all().map((d) => d.body);
};

it("keeps a story quoted from the README when the editing round removes it", async () => {
  storyModel({ story: { origin: STORY_ORIGIN, lesson: "", measured: "" }, draft: STORY_TOLD, edited: STORY_PLAIN });
  expect(await storyDraft()).toEqual([STORY_TOLD]);
  expect(vi.mocked(runLlm).mock.calls.some(([, prompt]) => prompt.user.includes(`Why it exists: "${STORY_ORIGIN}"`))).toBe(true);
});

it("finds the story once and shares it between channels", async () => {
  storyModel({ story: { origin: STORY_ORIGIN, lesson: "", measured: "" }, draft: STORY_TOLD, edited: STORY_TOLD });
  await storyDraft([{ channel: "x", lang: "ko" }, { channel: "linkedin", lang: "ko" }]);
  const asked = vi.mocked(runLlm).mock.calls.filter(([, prompt]) => "origin" in (prompt.schema as { properties: object }).properties);
  expect(asked).toHaveLength(1);
  expect(vi.mocked(runLlm).mock.calls.filter(([, prompt]) => prompt.user.includes("## Story (quoted")).length).toBeGreaterThan(1);
});

it.each([
  ["an invented quote", { origin: "장애로 밤을 새운 뒤에 만들었습니다.", lesson: "", measured: "" }],
  ["a failed lookup", new Error("offline")],
])("drafts without a story after %s", async (_name, story) => {
  storyModel({ story, draft: STORY_PLAIN, edited: STORY_PLAIN });
  expect(await storyDraft()).toEqual([STORY_PLAIN]);
  expect(vi.mocked(runLlm).mock.calls.some(([, prompt]) => prompt.user.includes("## Story (quoted"))).toBe(false);
});

it("keeps the quoted change under review after edits, and leaves other drafts' confirmations alone", async () => {
  const pr = { number: 11, title: "겹침", body: "02:58과 03:00에 시작하는 백업 둘을 놓쳐서 --within 옵션을 넣었습니다. 설정이 활성화된 경우에만 동작합니다.", url: "https://github.com/a/b/pull/11" };
  const lesson = "02:58과 03:00에 시작하는 백업 둘을 놓쳐서 --within 옵션을 넣었습니다.";
  storyModel({ story: { origin: "", lesson, measured: "" }, draft: `b는 crontab을 읽어 겹치는 작업을 보여 줍니다. ${lesson}\n\nhttps://github.com/a/b`, edited: STORY_PLAIN });
  ctx.env.introductionEditor = undefined;
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: "# b\n\nb는 crontab을 읽어 겹치는 작업을 보여 줍니다.", readmeTruncated: false, mergedPrDetails: [pr] } }).run();
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }], introduction: true });
  // 초안을 쓰는 사이 수집이 새 PR을 붙여도 요청에 넣은 인용은 남는다.
  const model = vi.mocked(runLlm).getMockImplementation()!;
  vi.mocked(runLlm).mockImplementation(async (...args) => {
    const now = ctx.db.select().from(schema.candidates).get()!, ev = now.evidence as { mergedPrDetails: unknown[] };
    if (ev.mergedPrDetails.length === 1 && args[1].user.includes("## Story (quoted")) ctx.db.update(schema.candidates).set({ evidence: { ...now.evidence, mergedPrDetails: [pr, { ...pr, number: 12, title: "새 변경", body: "새로 붙은 변경입니다." }] } }).run();
    return model(...args);
  });
  while (await processServerJob(ctx));
  const kinds = async () => (await (await app.request(`/api/candidates/${cid}`, { headers })).json()).drafts[0].conditionReview.sources.map((s: { ref: string }) => s.ref);
  expect(await kinds()).toContain("#11 겹침");
  const saved = ctx.db.select().from(schema.drafts).get()!;
  await app.request(`/api/drafts/${saved.id}`, { method: "PATCH", headers, body: JSON.stringify({ body: `${saved.body} ` , markCopied: false }) });
  // 글감의 이야기가 다른 것으로 바뀌어도 이 초안이 인용한 PR은 남는다.
  const row = ctx.db.select().from(schema.candidates).get()!;
  ctx.db.update(schema.candidates).set({ evidence: { ...row.evidence, story: { hash: "other", story: {} } } }).run();
  expect(await kinds()).toContain("#11 겹침");
});

it("does not look for a story in changes merged after the latest release", async () => {
  storyModel({ story: { origin: "", lesson: "", measured: "" }, draft: STORY_PLAIN, edited: STORY_PLAIN });
  const sourceId = Number(ctx.db.insert(schema.sources).values({ ownerId: "local", kind: "github", targets: ["a/b"], enabled: true }).run().lastInsertRowid);
  const signal = (kind: "release" | "pr_merged", title: string, occurredAt: number) => ctx.db.insert(schema.signals).values({ ownerId: "local", candidateId: cid, kind, repo: "a/b", title, sourceId, ref: title, payload: {}, occurredAt }).run();
  signal("release", "a/b v1", 10); signal("pr_merged", "Old", 5); signal("pr_merged", "New", 20);
  const details = ["Old", "New"].map((title, i) => ({ number: i + 1, title, body: `${title} body text`, url: "https://github.com/a/b" }));
  ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: STORY_README, readmeTruncated: false, mergedPrDetails: details } }).run();
  await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "x", lang: "ko" }], introduction: true });
  while (await processServerJob(ctx));
  const asked = vi.mocked(runLlm).mock.calls.find(([, prompt]) => "origin" in (prompt.schema as { properties: object }).properties)![1].user;
  expect(asked).toContain("Old body text");
  expect(asked).not.toContain("New body text");
});

describe("retelling an introduction that has a story", () => {
  const SCENE = "새벽 3시에 백업 작업 두 개가 함께 돌아 디스크가 꽉 찼습니다.", RETOLD = `${SCENE} 그래서 겹치는 작업을 보여 주는 b를 만들었습니다.\n\nhttps://github.com/a/b`;
  const retell = (parts: unknown, checks: unknown[]) => {
    storyModel({ story: { origin: STORY_ORIGIN, lesson: "", measured: "" }, draft: STORY_TOLD, edited: STORY_TOLD });
    const model = vi.mocked(runLlm).getMockImplementation()!;
    vi.mocked(runLlm).mockImplementation(async (...args) => {
      if ("scene" in (args[1].schema as { properties: object }).properties) return output(parts);
      if (args[1].system.startsWith("You compare a post")) return output(checks.shift());
      return model(...args);
    });
  };
  const ok = { scene: SCENE, product: "그래서 겹치는 작업을 보여 주는 b를 만들었습니다." };
  it("uses the retold post when it passes the format and source checks", async () => {
    retell(ok, [{ problems: [] }]);
    expect(await storyDraft()).toEqual([RETOLD]);
  });
  it("tries again with the reported sentence, then keeps the original draft", async () => {
    const bad = { problems: [{ quote: SCENE, why: "원문과 다름" }] };
    retell(ok, [bad, bad]);
    expect(await storyDraft()).toEqual([STORY_TOLD]);
    expect(vi.mocked(runLlm).mock.calls.some(([, prompt]) => prompt.user.includes("Your last version failed") && prompt.user.includes("원문과 다름"))).toBe(true);
  });
  const asked = (kind: "scene" | "check") => vi.mocked(runLlm).mock.calls.filter(([, p]) => kind === "scene" ? "scene" in (p.schema as { properties: object }).properties : p.system.startsWith("You compare a post"));
  it.each([["an empty part", { scene: SCENE, product: "" }, 0], ["a number the sources do not have", { ...ok, product: "그래서 겹치는 작업을 보여 주는 b를 만들었고 시간이 87% 줄었습니다." }, 0], ["an unreadable check", ok, 2]])("keeps the original draft after %s", async (_name, parts, checked) => {
    // 형식 점검에서 떨어진 글은 대조까지 가지 않는다. 대조가 통과라고 답해도 쓰지 않아야 한다.
    retell(parts, checked ? [{}, {}] : [{ problems: [] }, { problems: [] }]);
    expect(await storyDraft()).toEqual([STORY_TOLD]);
    expect([asked("scene").length, asked("check").length]).toEqual([2, checked]);
  });
  it("leaves a draft in another language alone", async () => {
    retell(ok, [{ problems: [] }]);
    await storyDraft([{ channel: "x", lang: "ja" }]);
    expect(asked("scene")).toHaveLength(0);
  });
  it("passes hidden features and the author's voice, and drops a story whose change has a hidden title", async () => {
    const lesson = "02:58과 03:00에 시작하는 백업 둘을 놓쳐서 기준을 바꿨습니다.";
    ctx.db.insert(schema.repoProfiles).values({ ownerId: "local", repo: "a/b", profile: { what: "", audience: "", claims: [], stage: "", limitations: [], naming: "", avoid: [] }, edits: { unreleased: ["팀 공유 모드"] }, model: "test", readmeHash: "h", createdAt: Date.now(), updatedAt: Date.now() }).run();
    retell(ok, [{ problems: [] }]);
    const model = vi.mocked(runLlm).getMockImplementation()!;
    vi.mocked(runLlm).mockImplementation(async (...args) => "origin" in (args[1].schema as { properties: object }).properties ? output({ origin: STORY_ORIGIN, lesson, measured: "" }) : model(...args));
    ctx.env.introductionEditor = undefined;
    ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: STORY_README, readmeTruncated: false, mergedPrDetails: [{ number: 3, title: "팀 공유 모드", body: lesson, url: "https://github.com/a/b/pull/3" }] } }).run();
    await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "ko" }], introduction: true });
    while (await processServerJob(ctx));
    const prompt = asked("scene")[0]![1].user;
    expect(prompt).toMatch(/Never mention[^\n]*\n- 팀 공유 모드/);
    expect(prompt).not.toContain(lesson);
  });
  it("keeps a story from an English-titled change when an unrelated Korean fact is marked wrong", async () => {
    const lesson = "02:58과 03:00에 시작하는 백업 둘을 놓쳐서 기준을 바꿨습니다.";
    ctx.db.insert(schema.changeLedger).values({ ownerId: "local", repo: "a/b", text: "주간 통계를 이메일로 보내는 기능을 추가했습니다.", normalized: "주간 통계", disputedAt: Date.now(), firstSeenAt: Date.now(), lastSeenAt: Date.now() } as never).run();
    storyModel({ story: { origin: "", lesson, measured: "" }, draft: STORY_PLAIN, edited: STORY_PLAIN });
    ctx.env.introductionEditor = undefined;
    ctx.db.update(schema.candidates).set({ evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: STORY_README, readmeTruncated: false, mergedPrDetails: [{ number: 3, title: "Add overlap window", body: lesson, url: "https://github.com/a/b/pull/3" }] } }).run();
    await request(`/api/candidates/${cid}/redraft`, { targets: [{ channel: "threads", lang: "ko" }], introduction: true });
    while (await processServerJob(ctx));
    expect(vi.mocked(runLlm).mock.calls.some(([, prompt]) => prompt.user.includes("## Story (quoted") && prompt.user.includes(lesson))).toBe(true);
  });
});
