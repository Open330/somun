import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import type { AppContext } from "./context.js";
import { processServerJob } from "./generation-worker.js";
import { generationStatus } from "./jobs.js";

// 공급자 코드는 그대로 두고 네트워크만 합성 응답으로 바꿔, 사용자에게 보이는 실패 이유를 본다.
let ctx: AppContext;
beforeEach(() => {
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { introductionEditor: false }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
});
afterEach(() => { vi.unstubAllGlobals(); ctx.db.$client.close(); });

async function failure(provider: "openai" | "anthropic", respond: (init: RequestInit) => Promise<Response>, signal?: AbortSignal) {
  vi.stubGlobal("fetch", vi.fn((_url: unknown, init: RequestInit) => respond(init)));
  const app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "t" })), headers = { Authorization: "Bearer t", "Content-Type": "application/json" };
  expect((await app.request("/api/settings", { method: "PATCH", headers, body: JSON.stringify({ llm: { provider, apiKey: "synthetic" } }) })).status).toBe(200);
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
