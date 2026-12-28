import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import { runLlm } from "../infra/llm/providers.js";
import { noteRepoVisibility } from "./shared-guard.js";
import type { AppContext } from "./context.js";
import { processServerJob } from "./generation-worker.js";
import { modelAvailability } from "./keys.js";
import { llmCallOptions } from "./llm-gateway.js";
import { queueStep } from "./pipeline.js";
import { getSettingsView, updateSettings } from "./settings.js";

// 모델을 부르기 직전에 GitHub에 공개 여부를 묻는다. 이 시험의 저장소는 모두 공개다.
vi.mock("./github-access.js", () => ({ githubAccess: async () => ({ gh: { get: async () => ({ private: false }) }, publicOnly: true }) }));

const OWNER = "https://api.jiun.dev|665f00000000000000000001";
const GATEWAY = { url: "http://jiun-api.test:3100/v1", key: "gw-key" };
const prompt = { system: "s", user: "u", schema: {}, schemaName: "t" };
let ctx: AppContext, cid: number, record: ReturnType<typeof vi.fn>;

beforeEach(() => {
  record = vi.fn();
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { llmGateway: GATEWAY, introductionEditor: false }, bus: new EventEmitter(), usage: { record } as unknown as AppContext["usage"] };
  noteRepoVisibility(ctx, OWNER, "a/b", false);
  cid = Number(ctx.db.insert(schema.candidates).values({ ownerId: OWNER, repo: "a/b", title: "Fix", type: "release", key: "k", evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", highlights: ["Fixes CRLF positions."], highlightsAt: 1 }, status: "judged", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
});
afterEach(() => { vi.unstubAllGlobals(); ctx.db.$client.close(); });

const answer = (model: string) => new Response(JSON.stringify({ choices: [{ message: { content: '{"title":"","body":"b fixes CRLF positions. https://github.com/a/b"}' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { "X-Jiun-Model": model, "X-Jiun-Key-Label": "free-2" } });

it("leaves the direct Gemini path unchanged when the gateway is not configured", async () => {
  const fetchMock = vi.fn(async () => answer("gemini-3.5-flash-lite"));
  vi.stubGlobal("fetch", fetchMock);
  await runLlm({ provider: "gemini" }, prompt, "judge", undefined, '{"free-1":"k"}', new AbortController().signal, {});
  expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("generativelanguage.googleapis.com");
});

it("sends one request to the gateway with the service key and user, and reports no usage itself", async () => {
  const fetchMock = vi.fn(async () => answer("gemini-3.5-flash-lite"));
  vi.stubGlobal("fetch", fetchMock);
  queueStep(ctx, OWNER, "draft", cid, "x", "en");
  await processServerJob(ctx);
  // 보정 호출 없이 한 번(린트 통과 초안). 서버 무료 키도, 재시도 라운드도 쓰지 않는다.
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("http://jiun-api.test:3100/v1/chat/completions");
  const h = init.headers as Record<string, string>;
  expect(h.Authorization).toBe("Bearer gw-key");
  expect(h["X-Jiun-User"]).toBe("665f00000000000000000001");
  expect(h["X-Jiun-Deadline-Ms"]).toBe("150000");
  expect(h["X-Jiun-Attempt-Timeout-Ms"]).toBe("60000");
  // 실제 고정 모델 ID를 보내고 응답 모델은 X-Jiun-Model에서 읽는다.
  expect(JSON.parse(String(init.body)).model).toBe("gemini-3.5-flash-lite");
  expect(ctx.db.select().from(schema.drafts).get()?.model).toContain("gemini-3.5-flash-lite");
  expect(record).not.toHaveBeenCalled();
});

it("does not save a draft if the gateway responds with a different model", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => answer("gemini-3.7-flash")));
  const id = queueStep(ctx, OWNER, "draft", cid, "x", "en");
  await processServerJob(ctx);
  expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(0);
  expect(ctx.db.select().from(schema.llmJobs).all().find(j => j.id === id)!.status).toBe("failed");
  expect(record).not.toHaveBeenCalled();
});

it("honours Retry-After on a gateway 429 without retrying, and shows the model as waiting until then", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: "pool_exhausted", message: "busy" } }), { status: 429, headers: { "Retry-After": "120" } }));
  vi.stubGlobal("fetch", fetchMock);
  const id = queueStep(ctx, OWNER, "draft", cid, "x", "en");
  const before = Date.now();
  await processServerJob(ctx);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const job = ctx.db.select().from(schema.llmJobs).all().find((j) => j.id === id)!;
  expect(job.status).toBe("failed");
  expect(job.error).toContain("pool_exhausted");
  expect(record).not.toHaveBeenCalled();
  const draft = modelAvailability(ctx, OWNER).models.find((m) => m.purpose === "draft")!;
  expect(draft.state).toBe("waiting");
  expect(draft.retryAt! - before).toBeGreaterThanOrEqual(119_000);
});

it("treats the gateway as the house model when no free Gemini keys are configured", () => {
  expect(getSettingsView(ctx, OWNER).llm.credentialsConfigured).toBe(true);
  expect(modelAvailability(ctx, OWNER).mode).toBe("shared");
});

it("distinguishes an observed substitute from recovery and expires observations to unknown", () => {
  const draft = (at = Date.now()) => modelAvailability(ctx, OWNER, at).models.find((m) => m.purpose === "draft")!;
  const note = llmCallOptions(ctx, OWNER).onGateway!;
  expect(draft().state).toBe("unknown");
  note({ model: "gemini-3.5-flash-lite", ok: true, answeredBy: "gemini-3.7-flash" });
  expect(draft()).toMatchObject({ state: "substituted", answeredBy: "gemini-3.7-flash", observedAt: expect.any(Number) });
  note({ model: "gemini-3.7-flash", ok: true, answeredBy: "gemini-3.5-flash-lite" });
  expect(draft().state).toBe("substituted");
  note({ model: "gemini-3.5-flash-lite", ok: true, answeredBy: "gemini-3.5-flash-lite" });
  expect(draft().state).toBe("ready");
  expect(draft(Date.now() + 10 * 60_000 + 1).state).toBe("unknown");
  note({ model: "gemini-3.5-flash-lite", ok: false, status: 503 });
  expect(draft()).toMatchObject({ state: "degraded", lastStatus: 503 });
  note({ model: "gemini-3.5-flash-lite", ok: false, status: 429, retryAt: Date.now() + 60_000 });
  expect(draft().state).toBe("waiting");
  expect(draft(Date.now() + 61_000).state).toBe("unknown");
  note({ model: "gemini-3.5-flash-lite", ok: true });
  expect(draft().state).toBe("unknown");
});

it("does not treat a requested alias as proof of the responding model when response metadata is absent", async () => {
  const response = JSON.stringify({ choices: [{ message: { content: '{"title":"","body":"A source-backed post."}' } }] });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(response)));
  await runLlm({ provider: "gemini" }, prompt, "draft", undefined, undefined, new AbortController().signal, llmCallOptions(ctx, OWNER));
  expect(modelAvailability(ctx, OWNER).models.find((m) => m.purpose === "draft")!.state).toBe("unknown");
  expect(record).not.toHaveBeenCalled();
});

it("keeps account quota waiting ahead of a recent substitute without inventing a provider reset time", async () => {
  const { reserveSharedExecution } = await import("./shared-quota.js");
  ctx.env.sharedModelDailyLimit = 1;
  reserveSharedExecution(ctx, OWNER, Date.now());
  llmCallOptions(ctx, OWNER).onGateway!({ model: "gemini-3.5-flash-lite", ok: true, answeredBy: "gemini-3.5-flash-lite" });
  const availability = modelAvailability(ctx, OWNER);
  expect(availability.models.find((m) => m.purpose === "draft")).toMatchObject({ state: "waiting", retryAt: availability.sharedUsage!.resetAt });
});

it("ignores legacy model names on the house path and always sends the fixed real model ID", async () => {
  const fetchMock = vi.fn(async () => answer("gemini-3.5-flash-lite"));
  vi.stubGlobal("fetch", fetchMock);
  updateSettings(ctx, OWNER, { llm: { provider: "gemini", model: "gpt-5", draftModel: "gemini-3.7-flash" } });
  queueStep(ctx, OWNER, "draft", cid, "x", "en");
  await processServerJob(ctx);
  const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
  expect(JSON.parse(String(init.body)).model).toBe("gemini-3.5-flash-lite");
  expect(record).not.toHaveBeenCalled();
});

it("reads an HTTP-date Retry-After, defaults a bare 429 to a minute, and never self-reports gateway failures", async () => {
  const until = new Date(Date.now() + 300_000).toUTCString();
  vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":{"code":"gateway_busy"}}', { status: 429, headers: { "Retry-After": until } })));
  const e1 = await runLlm({ provider: "gemini" }, prompt, "judge", undefined, undefined, new AbortController().signal, { gateway: GATEWAY }).catch((e) => e);
  expect(Math.abs(e1.retryAt - Date.parse(until))).toBeLessThan(1000);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429 })));
  const e2 = await runLlm({ provider: "gemini" }, prompt, "judge", undefined, undefined, new AbortController().signal, { gateway: GATEWAY }).catch((e) => e);
  expect(e2.retryAt - Date.now()).toBeGreaterThan(50_000);
  // 게이트웨이가 답했지만 내용이 JSON이 아닌 경우, 네트워크 오류도 reported로 표시된다.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "not json" } }] }), { status: 200 })));
  const e3 = await runLlm({ provider: "gemini" }, prompt, "judge", undefined, undefined, new AbortController().signal, { gateway: GATEWAY }).catch((e) => e);
  expect(e3.reported).toBe(true);
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
  const e4 = await runLlm({ provider: "gemini" }, prompt, "judge", undefined, undefined, new AbortController().signal, { gateway: GATEWAY }).catch((e) => e);
  expect(e4.reported).toBe(true);
});


it.each(["ko", "en"])("keeps a previous draft and shows the full retry date on pool exhaustion (%s)", async (locale) => {
  const retry = "2026-10-18T07:00:00.000Z";
  updateSettings(ctx, OWNER, { ui: { locale: locale as "ko" | "en" } });
  const existing = ctx.db.insert(schema.drafts).values({ ownerId: OWNER, candidateId: cid, channel: "x", lang: "en", title: "", body: "Existing draft", version: 1, model: "test", lint: [], createdAt: 1, updatedAt: 1 }).returning().get();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: "pool_exhausted" } }), { status: 429, headers: { "Retry-After": new Date(retry).toUTCString() } }));
  vi.stubGlobal("fetch", fetchMock);
  queueStep(ctx, OWNER, "draft", cid, "x", "en");
  await processServerJob(ctx);
  const job = ctx.db.select().from(schema.llmJobs).get()!;
  expect(job.status).toBe("failed");
  expect(job.error).toContain("2026-10-18 07:00 UTC");
  expect(job.error).toContain(locale === "ko" ? "선택한 공유 모델" : "selected shared model");
  expect(job.error).toContain(locale === "ko" ? "로컬 워커" : "local worker");
  expect(job.error).not.toMatch(/몰려|busy/);
  expect(ctx.db.select().from(schema.drafts).all()).toEqual([existing]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(record).not.toHaveBeenCalled();
});

it.each(["ko", "en"])("explains upstream 503 without blaming credentials or quota (%s)", async (locale) => {
  updateSettings(ctx, OWNER, { ui: { locale: locale as "ko" | "en" } });
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: "upstream_unavailable" } }), { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
  queueStep(ctx, OWNER, "draft", cid, "x", "en");
  await processServerJob(ctx);
  const job = ctx.db.select().from(schema.llmJobs).get()!;
  expect(job.status).toBe("failed");
  expect(job.error).toContain("HTTP 503");
  expect(job.error).toContain(locale === "ko" ? "모델 서버" : "model server");
  expect(job.error).toContain(locale === "ko" ? "로컬 워커" : "local worker");
  expect(job.error).not.toMatch(/API 키|사용 한도|usage limits|API key/);
  expect(ctx.db.select().from(schema.drafts).all()).toHaveLength(0);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(record).not.toHaveBeenCalled();
});


it.each(["ko", "en"])("keeps the upstream cause when a 503 also includes Retry-After (%s)", async (locale) => {
  updateSettings(ctx, OWNER, { ui: { locale: locale as "ko" | "en" } });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "upstream_unavailable" } }), { status: 503, headers: { "Retry-After": "Sun, 18 Oct 2026 07:00:00 GMT" } })));
  queueStep(ctx, OWNER, "draft", cid, "x", "en");
  await processServerJob(ctx);
  const job = ctx.db.select().from(schema.llmJobs).get()!;
  expect(job.status).toBe("failed");
  expect(job.error).toContain(locale === "ko" ? "모델 서버" : "model server");
  expect(job.error).toContain("2026-10-18 07:00 UTC");
  expect(job.error).not.toMatch(/요청이 제한|requests are temporarily limited/);
  expect(record).not.toHaveBeenCalled();
});
