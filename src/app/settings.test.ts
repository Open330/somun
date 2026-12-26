import { EventEmitter } from "node:events";
import pino from "pino";
import { expect, it } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import type { AppContext } from "./context.js";
import { getSettings, getSettingsView, updateSettings } from "./settings.js";

it("normalizes legacy and newly submitted Gemini model overrides to Flash Lite", () => {
  const ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record() {} } } as unknown as AppContext;
  try {
    ctx.db.insert(schema.settings).values({ ownerId: "old", data: { llm: { provider: "gemini", model: "gemini-3.7-flash", draftModel: "gemini-3.7-flash" } }, updatedAt: 1 }).run();
    expect(getSettings(ctx, "old").llm).toMatchObject({ model: "gemini-3.5-flash-lite", draftModel: "gemini-3.5-flash-lite" });
    expect(updateSettings(ctx, "old", { llm: { provider: "gemini", model: "gemini-3.7-flash", draftModel: "gemini-3.7-flash" } }).llm).toMatchObject({ model: "gemini-3.5-flash-lite", draftModel: "gemini-3.5-flash-lite" });
  } finally { ctx.db.$client.close(); }
});

it("reports model credentials without exposing server keys or confusing providers", () => {
  const ctx: AppContext = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: {} as AppContext["usage"] };
  try {
    expect(getSettingsView(ctx, "a").llm.credentialsConfigured).toBe(false);
    ctx.env.geminiKeys = JSON.stringify({ "paid-1": "paid-secret" });
    expect(getSettingsView(ctx, "a").llm.credentialsConfigured).toBe(false);
    ctx.env.geminiKeys = JSON.stringify({ "free-1": "server-secret" });
    const view = getSettingsView(ctx, "a");
    expect(view.llm.credentialsConfigured).toBe(true);
    expect(view.llm.apiKeySet).toBe(false);
    expect(JSON.stringify(view)).not.toContain("server-secret");
    expect(updateSettings(ctx, "a", { llm: { provider: "openai" } }).llm.credentialsConfigured).toBe(false);
    expect(updateSettings(ctx, "a", { llm: { provider: "anthropic", apiKey: "user-secret" } }).llm.credentialsConfigured).toBe(true);
    expect(updateSettings(ctx, "a", { llm: { provider: "local-agent" } }, false).llm.credentialsConfigured).toBe(true);
  } finally { ctx.db.$client.close(); }
});

it("rejects a defer threshold above the draft threshold", () => {
  const ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record() {} } } as unknown as AppContext;
  expect(() => updateSettings(ctx, "me", { deferThreshold: 7 })).toThrow("보류 기준");
  expect(updateSettings(ctx, "me", { draftThreshold: 8, deferThreshold: 7 }).deferThreshold).toBe(7);
});

it("moves thresholds saved under the old raw weighted scale onto the 10-point scale once", () => {
  const ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record() {} } } as unknown as AppContext;
  ctx.db.insert(schema.settings).values({ ownerId: "old", data: { rubricWeights: { runnable: 2, numbers: 2, lesson: 2, novelty: 2, audience: 2 }, draftThreshold: 12, deferThreshold: 8 }, updatedAt: 1 }).run();
  const s = updateSettings(ctx, "old", { bannedPhrases: ["x"] });
  expect([s.draftThreshold, s.deferThreshold]).toEqual([6, 4]);
  // 한 번 옮긴 값은 다시 옮기지 않는다.
  expect([getSettings(ctx, "old").draftThreshold, getSettings(ctx, "old").deferThreshold]).toEqual([6, 4]);
  // 기본 가중치는 값이 그대로다.
  ctx.db.insert(schema.settings).values({ ownerId: "plain", data: { draftThreshold: 7, deferThreshold: 5 }, updatedAt: 1 }).run();
  expect(getSettings(ctx, "plain").draftThreshold).toBe(7);
});

it("never carries a saved key over to another provider or address", () => {
  const ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record() {} } } as unknown as AppContext;
  try {
    updateSettings(ctx, "a", { llm: { provider: "anthropic", apiKey: "first-key" } });
    // 같은 공급자의 다른 값을 고칠 때는 남긴다.
    updateSettings(ctx, "a", { llm: { provider: "anthropic", model: "m" } });
    expect(getSettings(ctx, "a").llm.apiKey).toBe("first-key");
    updateSettings(ctx, "a", { llm: { provider: "openai", baseUrl: "https://llm.example.com/v1" } });
    expect(getSettings(ctx, "a").llm.apiKey).toBeUndefined();
    // 공급자가 같아도 주소가 바뀌면 남기지 않는다. 끝의 빗금이나 기본 주소를 적은 것은 같은 주소다.
    updateSettings(ctx, "a", { llm: { provider: "openai", apiKey: "openai-key" } });
    updateSettings(ctx, "a", { llm: { provider: "openai", baseUrl: "https://api.openai.com/v1/" } });
    expect(getSettings(ctx, "a").llm.apiKey).toBe("openai-key");
    updateSettings(ctx, "a", { llm: { provider: "openai", baseUrl: "https://llm.example.com/v1" } });
    expect(getSettings(ctx, "a").llm.apiKey).toBeUndefined();
  } finally { ctx.db.$client.close(); }
});

it("starts a new account's posts in the language it signed up in, and leaves accounts with saved channels alone", () => {
  const ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record() {} } } as unknown as AppContext;
  try {
    expect(updateSettings(ctx, "new", { ui: { locale: "en" } }).channelLangs).toEqual({ x: ["en"] });
    // 나중에 화면 언어를 바꿔도 게시 언어는 그대로다.
    expect(updateSettings(ctx, "new", { ui: { locale: "ko" } }).channelLangs).toEqual({ x: ["en"] });
    expect(updateSettings(ctx, "korean", { ui: { locale: "ko" } }).channelLangs).toEqual({ x: ["ko"] });
    // 언어 저장 기능이 생기기 전에 설정을 저장한 계정
    updateSettings(ctx, "older", { draftThreshold: 7 });
    expect(updateSettings(ctx, "older", { ui: { locale: "en" } }).channelLangs).toEqual({ x: ["ko"] });
    ctx.db.insert(schema.settings).values({ ownerId: "legacy", data: { enabledChannels: ["linkedin_ko"] }, updatedAt: 1 }).run();
    expect(updateSettings(ctx, "legacy", { ui: { locale: "en" } }).channelLangs).toEqual({ linkedin: ["ko"] });
    ctx.db.insert(schema.candidates).values({ ownerId: "worker", repo: "a/b", title: "t", type: "release", key: "k", evidence: {}, createdAt: 1, updatedAt: 1 }).run();
    expect(updateSettings(ctx, "worker", { ui: { locale: "en" } }).channelLangs).toEqual({ x: ["ko"] });
    expect(updateSettings(ctx, "picked", { ui: { locale: "en" }, channelLangs: { threads: ["ko"] } }).channelLangs).toEqual({ threads: ["ko"] });
  } finally { ctx.db.$client.close(); }
});
