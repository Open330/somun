import { EventEmitter } from "node:events";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { noteRepoVisibility } from "./shared-guard.js";
import type { AppContext } from "./context.js";
import { processServerJob } from "./generation-worker.js";
import { completeJob, generationStatus, JOB_LEASE_MS, MAX_JOB_ATTEMPTS } from "./jobs.js";
import { AGENT_FAILED_NOTICE } from "../core/agent-errors.js";

// 모델을 부르기 직전에 GitHub에 공개 여부를 묻는다. 이 시험의 저장소는 모두 공개다.
vi.mock("./github-access.js", () => ({ githubAccess: async () => ({ gh: { get: async () => ({ private: false }) }, publicOnly: true }) }));

// 공급자 코드는 그대로 두고 네트워크만 합성 응답으로 바꿔, 사용자에게 보이는 실패 이유를 본다.
let ctx: AppContext;
beforeEach(() => {
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { introductionEditor: false }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  noteRepoVisibility(ctx, "local", "a/b", false);
});
afterEach(() => { vi.unstubAllGlobals(); ctx.db.$client.close(); });

type Provider = "openai" | "anthropic" | "gemini";
async function failure(provider: Provider, respond: (init: RequestInit) => Promise<Response>, signal?: AbortSignal, more: { llm?: Record<string, unknown>; locale?: "ko" | "en" } = {}) {
  vi.stubGlobal("fetch", vi.fn((_url: unknown, init: RequestInit) => respond(init)));
  const app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "t" })), headers = { Authorization: "Bearer t", "Content-Type": "application/json" };
  expect((await app.request("/api/settings", { method: "PATCH", headers, body: JSON.stringify({ llm: { provider, apiKey: "synthetic", ...more.llm }, ...(more.locale ? { ui: { locale: more.locale } } : {}) }) })).status).toBe(200);
  const { id } = ctx.db.insert(schema.candidates).values({ ownerId: "local", repo: "a/b", title: "Fix", type: "release", key: "k", evidence: { repo: "a/b", repoUrl: "https://github.com/a/b", highlights: ["Fixes CRLF positions."] }, createdAt: 1, updatedAt: 1 }).returning().get();
  expect((await app.request(`/api/candidates/${id}/redraft`, { method: "POST", headers, body: JSON.stringify({ targets: [{ channel: "x", lang: "ko" }], introduction: false }) })).status).toBe(202);
  await processServerJob(ctx, signal);
  return generationStatus(ctx, "local", id).find((job) => job.status === "failed")?.error;
}
// x-should-retry: SDK의 자체 재시도(최대 2회)를 기다리지 않는다.
const http = (status: number) => async () => new Response(JSON.stringify({ type: "error", error: { type: "synthetic", message: "synthetic sk-secret" } }), { status, headers: { "Content-Type": "application/json", "x-should-retry": "false" } });
const hang = (init: RequestInit) => new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));

it.each(["openai", "anthropic"] as const)("%s failures say what to do instead of blaming the API key", async (provider) => {
  expect(await failure(provider, http(529))).toBe("모델 서버가 응답하지 못했습니다(HTTP 529). 잠시 뒤 다시 시도하거나 설정에서 다른 모델 또는 로컬 워커를 선택해 주세요.");
});
it.each(["openai", "anthropic"] as const)("%s rate limits keep their HTTP status", async (provider) => {
  expect(await failure(provider, http(429))).toBe("모델 요청 실패 (HTTP 429). 모델 설정과 사용 한도를 확인한 뒤 다시 시도해 주세요.");
});
it.each(["openai", "anthropic"] as const)("%s timeouts are reported as timeouts", async (provider) => {
  expect(await failure(provider, hang, AbortSignal.timeout(50))).toBe("생성 제한 시간을 넘겼거나 서버가 종료되었습니다. 다시 시도해 주세요.");
});

const offline = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.7:8443"), { code: "ECONNREFUSED" }) }); };
const answer = (text: string) => async () => Response.json({ type: "message", role: "assistant", content: text ? [{ type: "text", text }] : [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, choices: [{ message: { content: text } }] });
const html = async () => new Response("<html>proxy</html>", { headers: { "Content-Type": "text/html" } });
const SECRET = "sk-synthetic-secret", INTERNAL = "http://10.0.0.7:8443/v1";
const TEXT = {
  key: ["모델을 호출할 API 키가 등록되어 있지 않습니다. 설정에서 키를 등록하거나 로컬 워커를 선택해 주세요.", "No API key is set for the model. Add a key in settings, or choose a local worker."],
  offline: ["모델 서버에 연결하지 못했습니다. 잠시 뒤 다시 시도하고, 계속되면 설정에서 다른 모델을 선택해 주세요.", "Could not connect to the model server. Try again later, and if it keeps happening, choose another model in settings."],
  address: ["모델 서버에 연결하지 못했습니다. 서버가 켜져 있는지, 설정의 모델 주소(baseUrl)가 맞는지 확인한 뒤 다시 시도해 주세요.", "Could not connect to the model server. Check that it is running and that the model address (baseUrl) in settings is correct, then try again."],
  output: ["모델의 답이 비었거나 형식이 맞지 않아 쓰지 못했습니다. 다시 시도하고, 계속되면 설정에서 다른 모델을 선택해 주세요.", "The model's answer was empty or malformed, so it could not be used. Try again, and if it keeps happening, choose another model in settings."],
  page: ["설정의 모델 주소(baseUrl)에서 모델 API가 아닌 응답이 왔습니다. 주소가 맞는지, /v1 같은 경로가 빠지지 않았는지 확인해 주세요.", "The model address (baseUrl) in settings did not answer like a model API. Check that the address is correct and that a path such as /v1 is not missing."],
  unreadable: ["모델 서버가 읽을 수 없는 응답을 보냈습니다. 잠시 뒤 다시 시도하고, 계속되면 설정에서 다른 모델을 선택해 주세요.", "The model server sent a response that could not be read. Try again later, and if it keeps happening, choose another model in settings."],
  rejected: ["모델 서버가 API 키를 받아들이지 않았습니다. 설정에서 키가 맞는지, 이 모델을 쓸 권한이 있는지 확인해 주세요.", "The model server did not accept the API key. Check in settings that the key is correct and has access to this model."],
  refused: ["모델이 이 글감에 대한 답을 거절했습니다. 지침을 바꾸거나 설정에서 다른 모델을 선택해 주세요.", "The model declined to answer for this candidate. Change the instructions or choose another model in settings."],
  lost: ["작업이 여러 번 도중에 끊겨 중단했습니다. 로컬 워커를 쓴다면 켜져 있는지 확인한 뒤 다시 시도해 주세요.", "The job was interrupted several times, so it stopped. If you use a local worker, check that it is running, then try again."],
} as const;

it.each([
  ["openai without a key", "openai", offline, { apiKey: "" }, TEXT.key],
  ["anthropic without a key", "anthropic", offline, { apiKey: "" }, TEXT.key],
  ["gemini without any key", "gemini", offline, { apiKey: "" }, TEXT.key],
  ["openai offline", "openai", offline, { apiKey: SECRET }, TEXT.offline],
  ["gemini offline", "gemini", offline, { apiKey: SECRET }, TEXT.offline],
  ["a custom address offline", "openai", offline, { apiKey: SECRET, baseUrl: INTERNAL }, TEXT.address],
  ["an empty answer (openai)", "openai", answer(""), { apiKey: SECRET }, TEXT.output],
  ["an empty answer (anthropic)", "anthropic", answer(""), { apiKey: SECRET }, TEXT.output],
  ["prose instead of JSON", "anthropic", answer("Sorry"), { apiKey: SECRET }, TEXT.output],
  ["cut-off JSON", "openai", answer('{"highlights":["a"'), { apiKey: SECRET }, TEXT.output],
  ["JSON of another shape", "openai", answer('{"foo":1}'), { apiKey: SECRET }, TEXT.output],
  ["a web page instead of an API", "openai", html, { apiKey: SECRET, baseUrl: INTERNAL }, TEXT.page],
  ["a web page from the default address", "openai", html, { apiKey: SECRET }, TEXT.unreadable],
  ["a web page from Claude", "anthropic", html, { apiKey: SECRET }, TEXT.unreadable],
  ["a key OpenAI rejects", "openai", http(401), { apiKey: SECRET }, TEXT.rejected],
  ["a key Claude rejects", "anthropic", http(403), { apiKey: SECRET }, TEXT.rejected],
  ["a key Gemini rejects", "gemini", async () => Response.json([{ error: { code: 400, message: "API key not valid. Please pass a valid API key." } }], { status: 400 }), { apiKey: SECRET }, TEXT.rejected],
  ["an OpenAI refusal", "openai", async () => Response.json({ choices: [{ message: { content: null, refusal: "I cannot help." } }] }), { apiKey: SECRET }, TEXT.refused],
  ["a filtered answer", "openai", async () => Response.json({ choices: [{ finish_reason: "content_filter", message: { content: "{\"high" } }] }), { apiKey: SECRET }, TEXT.refused],
  ["a Claude refusal", "anthropic", async () => Response.json({ type: "message", content: [], stop_reason: "refusal", usage: { input_tokens: 1, output_tokens: 1 } }), { apiKey: SECRET }, TEXT.refused],
] as const)("explains %s in Korean and English without addresses or keys", async (_name, provider, respond, llm, [ko, en]) => {
  for (const [locale, text] of [["ko", ko], ["en", en]] as const) {
    ctx.db.delete(schema.llmJobs).run(); ctx.db.delete(schema.candidates).run();
    const shown = await failure(provider, respond, undefined, { llm, locale });
    expect(shown).toBe(text);
    expect(shown).not.toMatch(/10\.0\.0\.7|8443|sk-|ECONNREFUSED/);
  }
});

it("reports a dropped Claude connection as a connection problem", async () => {
  // SDK는 연결 실패를 두 번 더 시도한다. 그 대기를 건너뛰려고 시간을 앞당긴다.
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
  try { expect(await failure("anthropic", offline)).toBe(TEXT.offline[0]); } finally { vi.useRealTimers(); }
});

it("explains a job whose worker kept disappearing, and errors stored by older versions", async () => {
  await failure("openai", http(500));
  const job = ctx.db.select().from(schema.llmJobs).get()!;
  const show = () => generationStatus(ctx, "local", job.candidateId)[0].error;
  ctx.db.update(schema.llmJobs).set({ status: "claimed", attempts: MAX_JOB_ATTEMPTS, claimedAt: Date.now() - JOB_LEASE_MS - 1, claimToken: "x", error: null, finishedAt: null }).where(eq(schema.llmJobs.id, job.id)).run();
  expect(show()).toBe(TEXT.lost[0]);
  for (const [old, text] of [["invalid job result", TEXT.output], ["no result", TEXT.output], ["worker lease expired; attempt limit reached", TEXT.lost]] as const) {
    ctx.db.update(schema.llmJobs).set({ status: "failed", error: old }).where(eq(schema.llmJobs.id, job.id)).run();
    expect(show()).toBe(text[0]);
  }
});

it("follows the account language after the failure was stored", async () => {
  await failure("openai", offline);
  const { candidateId } = ctx.db.select().from(schema.llmJobs).get()!;
  expect(generationStatus(ctx, "local", candidateId)[0].error).toBe(TEXT.offline[0]);
  await createApp(ctx, loadConfig({ SOMUN_TOKEN: "t" })).request("/api/settings", { method: "PATCH", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify({ ui: { locale: "en" } }) });
  expect(generationStatus(ctx, "local", candidateId)[0].error).toBe(TEXT.offline[1]);
});

it("does not ask to check a key the user never entered", async () => {
  ctx.env.geminiKeys = JSON.stringify({ "free-1": "synthetic" });
  expect(await failure("gemini", http(401), undefined, { llm: { apiKey: "" } })).toBe("모델 요청 실패 (HTTP 401). 모델 설정과 사용 한도를 확인한 뒤 다시 시도해 주세요.");
});

it("classifies raw errors from older local workers, on arrival and in stored rows", async () => {
  await failure("openai", offline);
  const { id, candidateId } = ctx.db.select().from(schema.llmJobs).get()!;
  const show = () => generationStatus(ctx, "local", candidateId)[0].error;
  const stored = () => ctx.db.select().from(schema.llmJobs).get()!.error;
  const claimed = "local worker sentence made by the server";
  for (const [raw, start] of [
    ["claude exited 1: Error: Cannot find module '/Users/alice/app.js'", "로컬 워커가 작업을 끝내지 못했습니다."],
    ["claude exited null: ", "에이전트 CLI가 제한 시간(5분)"],
    ["spawn codex ENOENT", "워커를 실행한 컴퓨터에서 에이전트 CLI를 찾지 못했습니다."],
    ['codex exited 1: {"input_tokens":401,"output_tokens":429}', "로컬 워커가 작업을 끝내지 못했습니다."],
    [`claude exited 1: {"is_error":true,"api_error_status":429}`, "에이전트 CLI의 사용 한도"],
    ["Unexpected token 'S', \"Sorry\" is not valid JSON", "모델의 답이 비었거나"],
  ]) {
    ctx.db.update(schema.llmJobs).set({ executor: "local", status: "failed", error: raw }).where(eq(schema.llmJobs.id, id)).run();
    expect(show()).toMatch(new RegExp(`^${start.replace(/[()]/g, "\\$&")}`));
    ctx.db.update(schema.llmJobs).set({ status: "claimed", claimToken: "x", claimedAt: Date.now(), error: null }).where(eq(schema.llmJobs.id, id)).run();
    completeJob(ctx, "local", id, { claimToken: "x", error: raw });
    expect(stored()).toMatch(/^(?:agent_\w+|bad_output)$/);
  }
  // 서버가 로컬 작업에 남긴 문장은 그대로 보인다.
  ctx.db.update(schema.llmJobs).set({ status: "failed", error: claimed }).where(eq(schema.llmJobs.id, id)).run();
  expect(show()).toBe(claimed);
});

it("shows a general reason for codes this version does not know", async () => {
  await failure("openai", offline);
  const { id, candidateId } = ctx.db.select().from(schema.llmJobs).get()!;
  const show = () => generationStatus(ctx, "local", candidateId)[0].error;
  for (const [executor, text] of [["local", "로컬 워커가 작업을 끝내지 못했습니다."], ["server", "작업을 완료하지 못했습니다."]] as const) {
    ctx.db.update(schema.llmJobs).set({ executor, status: "failed", error: "agent_from_future" }).where(eq(schema.llmJobs.id, id)).run();
    expect(show()).toContain(text);
  }
  // 더 새 워커가 보낸 모르는 코드도 일반 안내로 저장한다.
  ctx.db.update(schema.llmJobs).set({ executor: "local", status: "claimed", claimToken: "x", claimedAt: Date.now(), error: null }).where(eq(schema.llmJobs.id, id)).run();
  completeJob(ctx, "local", id, { claimToken: "x", error: "anything", errorCode: "agent_from_future" });
  expect(ctx.db.select().from(schema.llmJobs).get()!.error).toBe("agent_failed");
});

it("translates the two-language notice an older server stored, once the server is upgraded", async () => {
  await failure("openai", offline);
  const { id, candidateId } = ctx.db.select().from(schema.llmJobs).get()!;
  ctx.db.update(schema.llmJobs).set({ executor: "local", status: "failed", error: AGENT_FAILED_NOTICE }).where(eq(schema.llmJobs.id, id)).run();
  const shown = generationStatus(ctx, "local", candidateId)[0].error!;
  expect(shown).toContain("로컬 워커가 작업을 끝내지 못했습니다.");
  expect(shown).not.toContain("The local worker");
});

const DIGEST = JSON.stringify({ highlights: ["Adds a watch option."], sessionStory: "", releaseSummary: "" });
it.each([
  ["a code without a sentence", { errorCode: "agent_login" }],
  ["a code next to a result", { errorCode: "agent_login", resultJson: "{}" }],
  ["an empty code", { errorCode: "", error: "Not logged in" }],
  ["a null code", { errorCode: null, error: "Not logged in" }],
  ["an overlong code", { errorCode: "x".repeat(101), error: "Not logged in" }],
  ["an empty code next to a result", { errorCode: "", resultJson: DIGEST }, "agent_failed"],
  ["an overlong code next to a result", { errorCode: "x".repeat(101), resultJson: DIGEST }, "agent_failed"],
  ["a code of the wrong type next to a result", { errorCode: 5, resultJson: DIGEST }, "agent_failed"],
] as [string, object, string?][])("records the failure when a worker sends %s", async (_name, sent, stored = "agent_login") => {
  await failure("openai", offline);
  const { id } = ctx.db.select().from(schema.llmJobs).get()!;
  const claimToken = "7a1b8a52-6f0e-4a43-9a53-0d1c2b3a4f5e";
  ctx.db.update(schema.llmJobs).set({ executor: "local", status: "claimed", claimToken, claimedAt: Date.now(), error: null }).where(eq(schema.llmJobs.id, id)).run();
  const res = await createApp(ctx, loadConfig({ SOMUN_TOKEN: "t" })).request(`/api/jobs/${id}/complete`, { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify({ claimToken, ...sent }) });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ applied: false });
  expect(ctx.db.select().from(schema.llmJobs).get()).toMatchObject({ status: "failed", error: stored });
});

it("applies a result that comes with a null code", async () => {
  await failure("openai", offline);
  const { id } = ctx.db.select().from(schema.llmJobs).get()!;
  const claimToken = "7a1b8a52-6f0e-4a43-9a53-0d1c2b3a4f5e";
  ctx.db.update(schema.llmJobs).set({ executor: "local", status: "claimed", claimToken, claimedAt: Date.now(), error: null }).where(eq(schema.llmJobs.id, id)).run();
  const res = await createApp(ctx, loadConfig({ SOMUN_TOKEN: "t" })).request(`/api/jobs/${id}/complete`, { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify({ claimToken, errorCode: null, resultJson: DIGEST }) });
  expect(await res.json()).toEqual({ applied: true });
});
