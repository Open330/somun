import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "../app/context.js";
import { openDb, schema } from "../infra/db/index.js";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { DIGEST_REVISION } from "../core/prompts.js";

describe("HTTP response boundaries", () => {
  let ctx: AppContext;
  let webDir: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    webDir = mkdtempSync(join(tmpdir(), "somun-web-"));
    writeFileSync(join(webDir, "index.html"), "<html>somun test</html>");
    ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: {} as AppContext["usage"] };
    app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "test-token", WEB_DIST: relative(process.cwd(), webDir) }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.db.$client.close();
    rmSync(webDir, { recursive: true, force: true });
  });

  const headers = { Authorization: "Bearer test-token", "Content-Type": "application/json" };

  it("sends the reason a Discord test failed in the field the page shows", async () => {
    ctx.db.insert(schema.settings).values({ ownerId: "local", data: { ui: { locale: "ko" }, notify: { weekly: true, discordWebhookUrl: "https://discord.com/api/webhooks/1/synthetic" } }, updatedAt: 1 }).run();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const res = await app.request("/api/notify/test", { method: "POST", headers });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Discord에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요." });
  });

  it.each([
    { revision: undefined, offset: 0, expected: "digest" },
    { revision: "previous-contract", offset: 0, expected: "digest" },
    { revision: DIGEST_REVISION, offset: -1000, expected: "digest" },
    { revision: DIGEST_REVISION, offset: 0, expected: "draft" },
  ])("redrafts through $expected with revision $revision and source offset $offset", async ({ revision, offset, expected }) => {
    const now = Date.now();
    const candidateId = Number(ctx.db.insert(schema.candidates).values({ ownerId: "local", type: "release", title: "Update", repo: "me/tool", key: "stale-digest", evidence: { repo: "me/tool", repoUrl: "https://github.com/me/tool", releaseNotes: "A revised allowance excludes disabled accounts.", highlights: ["An earlier summary without its exclusion."], highlightsAt: now + offset, digestRevision: revision }, createdAt: now, updatedAt: now }).run().lastInsertRowid);
    ctx.db.insert(schema.drafts).values({ ownerId: "local", candidateId, channel: "threads", lang: "ko", version: 1, body: "Existing draft", lint: [], status: "proposed", model: "fixture", createdAt: now, updatedAt: now }).run();
    const before = ctx.db.select().from(schema.drafts).all();
    const res = await app.request(`/api/candidates/${candidateId}/redraft`, { method: "POST", headers, body: JSON.stringify({ targets: [{ channel: "threads", lang: "ko" }], introduction: false }) });
    expect(res.status).toBe(202);
    const jobs = ctx.db.select().from(schema.llmJobs).all();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].kind).toBe(expected);
    if (expected === "digest") {
      expect(jobs[0].meta?.digestRevision).toBe(DIGEST_REVISION);
      expect(jobs[0].continuation).toMatchObject({ targets: [{ channel: "threads", lang: "ko" }], introduction: false });
      expect(jobs[0].user).toContain("A revised allowance excludes disabled accounts.");
      expect(jobs[0].user).not.toContain("An earlier summary without its exclusion.");
    }
    expect(ctx.db.select().from(schema.drafts).all()).toEqual(before);
  });

  it.each([false, true])("preserves an empty digest while applying current-contract hold: %s", async (current) => {
    const now = Date.now();
    const candidateId = Number(ctx.db.insert(schema.candidates).values({ ownerId: "local", type: "release", title: "Update", repo: "me/tool", key: "empty-digest", evidence: { repo: "me/tool", repoUrl: "https://github.com/me/tool", highlights: [], highlightsAt: now, ...(current ? { digestRevision: DIGEST_REVISION } : {}) }, createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const res = await app.request(`/api/candidates/${candidateId}/redraft`, { method: "POST", headers, body: JSON.stringify({ targets: [{ channel: "threads", lang: "ko" }], introduction: false }) });
    expect(res.status).toBe(current ? 409 : 202);
    expect(ctx.db.select().from(schema.llmJobs).all().map((j) => j.kind)).toEqual(current ? [] : ["digest"]);
    expect(ctx.db.select().from(schema.candidates).get()!.evidence.highlights).toEqual([]);
  });

  it("records a copy only when the clipboard's checked version is still current", async () => {
    const now = Date.now(), body = "xx https://example.test";
    const evidence = { repo: "me/tool", repoUrl: "https://example.test" };
    const candidateId = Number(ctx.db.insert(schema.candidates).values({ ownerId: "local", type: "release", title: "fixture", repo: "me/tool", key: "copy", evidence, createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const id = Number(ctx.db.insert(schema.drafts).values({ ownerId: "local", candidateId, channel: "x", lang: "en", version: 1, body, lint: [], status: "proposed", model: "test", createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const edit = (text: string, stamp?: number) => app.request(`/api/drafts/${id}/edit`, {
      method: "POST", headers, body: JSON.stringify({
        body: text, markCopied: stamp !== undefined, copyIfClean: true,
        base: stamp === undefined ? undefined : { body, updatedAt: stamp },
      }),
    });
    const checked = await (await edit(body)).json();
    expect(checked.status).toBe("proposed");
    expect(checked.copyHeld).toBeUndefined();
    expect(ctx.db.select().from(schema.examples).all()).toHaveLength(0);
    await edit("yy");
    const fresh = await (await edit(body)).json();
    expect(fresh.updatedAt).toBeGreaterThan(checked.updatedAt);
    expect((await edit(body, checked.updatedAt)).status).toBe(409);
    expect(ctx.db.select().from(schema.examples).all()).toHaveLength(0);
    expect((await (await edit(body, fresh.updatedAt)).json()).status).toBe("copied");
  });

  it("shows current source review on legacy drafts without writes and holds unconfirmed copy and learning", async () => {
    const now = Date.now();
    const evidence = { repo: "me/tool", repoUrl: "https://github.com/me/tool", mergedPrDetails: [{ number: 42, title: "Allowance", body: "Free accounts get 150 turns for 24 hours, except operator-disabled accounts.", url: "https://github.com/me/tool/pull/42" }] };
    const candidateId = Number(ctx.db.insert(schema.candidates).values({ ownerId: "local", type: "release", title: "Update", repo: "me/tool", key: "conditions", evidence, createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const body = "tool gives free accounts 150 turns for 24 hours. https://github.com/me/tool";
    const draftId = Number(ctx.db.insert(schema.drafts).values({ ownerId: "local", candidateId, channel: "x", lang: "en", version: 1, body, lint: [{ rule: "length", ok: true }], status: "proposed", model: "fixture", createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const before = ctx.db.select().from(schema.drafts).get();
    const detail = await (await app.request(`/api/candidates/${candidateId}`, { headers })).json();
    expect(detail.drafts[0].lint).toContainEqual(expect.objectContaining({ rule: "source_conditions_need_review", ok: false }));
    expect(ctx.db.select().from(schema.drafts).get()).toEqual(before);
    const send = (copyIfClean: boolean) => app.request(`/api/drafts/${draftId}/edit`, { method: "POST", headers, body: JSON.stringify({ body, markCopied: true, copyIfClean }) });
    const held = await (await send(true)).json();
    expect(held.status).toBe("proposed");
    expect(held.copyHeld).toBe(true);
    expect(ctx.db.select().from(schema.examples).all()).toHaveLength(0);
    const acknowledged = await (await send(false)).json();
    expect(acknowledged.status).toBe("proposed");
    expect(acknowledged.copyHeld).toBe(true);
    const confirmed = await app.request(`/api/drafts/${draftId}/conditions/confirm`, { method: "POST", headers, body: JSON.stringify({ revision: acknowledged.conditionReview.revision }) });
    expect(confirmed.status).toBe(200);
    expect((await (await send(false)).json()).status).toBe("copied");
    expect(acknowledged.lint).toContainEqual(expect.objectContaining({ rule: "source_conditions_need_review", ok: false }));
    expect(ctx.db.select().from(schema.examples).all()).toHaveLength(0);
    expect(ctx.db.select().from(schema.llmJobs).all()).toHaveLength(0);
    const heldAgain = await (await send(true)).json();
    expect(heldAgain.status).toBe("copied");
    expect(heldAgain.copyHeld).toBeUndefined();
  });

  it("accepts a single selected channel, another selection, and deliberately empty channel settings", async () => {
    for (const channelLangs of [{ x: ["en"] }, { threads: ["ko"] }, {}]) {
      const res = await app.request("/api/settings", { method: "PATCH", headers, body: JSON.stringify({ channelLangs }) });
      expect(res.status).toBe(200);
      expect((await res.json()).channelLangs).toEqual(channelLangs);
    }
    expect((await app.request("/api/settings", { method: "PATCH", headers, body: JSON.stringify({ channelLangs: { unknown: ["ko"] } }) })).status).toBe(400);
  });

  it("accepts URL-less confirmation and actual posting time, and validates review checkpoints", async () => {
    const now = Date.now();
    const candidateId = Number(ctx.db.insert(schema.candidates).values({ ownerId: "local", type: "release", title: "t", repo: "me/tool", key: "k", evidence: {}, createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const draftId = Number(ctx.db.insert(schema.drafts).values({ ownerId: "local", candidateId, channel: "x", lang: "ko", version: 1, purpose: "introduction", body: "Body", lint: [], status: "proposed", model: "fixture", createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const send = (method: string, path: string, body: unknown) => app.request(path, { method, headers, body: JSON.stringify(body) });
    const res = await send("POST", "/api/publications", { candidateId, draftId, channel: "x", lang: "ko", publishedAt: now - 86400e3 });
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(ctx.db.select().from(schema.publications).get()).toMatchObject({ id, url: "", publishedAt: now - 86400e3 });
    expect((await send("POST", `/api/publications/${id}/stats`, { visits: 12, installs: 0 })).status).toBe(204);
    expect(ctx.db.select().from(schema.publications).get()?.manualStats).toEqual({ visits: 12, installs: 0 });
    expect((await send("POST", `/api/publications/${id}/stats`, { signups: -1 })).status).toBe(400);
    expect((await send("POST", `/api/publications/${id}/stats`, { visits: 1.5 })).status).toBe(400);
    expect((await send("PATCH", `/api/publications/${id}`, { publishedAt: now - 2 * 86400e3 })).status).toBe(204);
    expect((await send("POST", "/api/publications", { candidateId, channel: "x", publishedAt: now + 86400e3 })).status).toBe(400);
    expect((await send("POST", "/api/publications", { candidateId, draftId, channel: "linkedin" })).status).toBe(400);
    const sessionId = "00000000-0000-4000-8000-000000000001";
    expect((await send("PATCH", `/api/drafts/${draftId}/review`, { sessionId, activeSeconds: 0 })).status).toBe(204);
    expect((await send("PATCH", `/api/drafts/${draftId}/review`, { sessionId, activeSeconds: -1 })).status).toBe(400);
    expect((await send("PATCH", `/api/drafts/${draftId}/review`, { sessionId: "bad", activeSeconds: 0 })).status).toBe(400);
  });

  it("keeps unknown API routes out of the SPA fallback", async () => {
    for (const path of ["/api", "/api/does-not-exist"]) {
      const res = await app.request(path, { headers });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not found" });
    }
    const page = await app.request("/settings");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("somun test");
  });

  it("sends baseline security headers and 404s paths the app does not have", async () => {
    const home = await app.request("/");
    expect(home.headers.get("strict-transport-security")).toContain("max-age=");
    expect(home.headers.get("x-content-type-options")).toBe("nosniff");
    expect(home.headers.get("x-frame-options")).toBe("DENY");
    expect(home.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // 앞단이 끼워 넣는 방문 분석·인라인 스크립트를 막는다. 'unsafe-inline'이나 다른 출처를 더하면 다시 실행된다.
    expect(home.headers.get("content-security-policy")).toMatch(/(^|; )script-src 'self'(;|$)/);
    for (const path of ["/does-not-exist", "/.env", "/favicon.ico"]) expect((await app.request(path)).status).toBe(404);
    for (const path of ["/c/12", "/voice", "/github/pick", "/products", "/products/", "/published/", "/Products/", "/C/12"]) expect((await app.request(path)).status).toBe(200);
    // 자기 Referrer-Policy를 정한 응답은 덮어쓰지 않는다.
    const callback = await app.request("/api/github/app/created?code=x&state=y");
    expect(callback.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("answers check-now with 202 when collection takes longer than the wait limit, and keeps collecting", async () => {
    const slow = createApp(ctx, loadConfig({ SOMUN_TOKEN: "test-token", WEB_DIST: relative(process.cwd(), webDir), COLLECT_WAIT_MS: "20" }));
    ctx.db.insert(schema.sources).values({ ownerId: "local", kind: "blog", targets: ["https://blog.test/feed.xml"], enabled: true }).run();
    let finish: (r: Response) => void = () => {};
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((done) => (finish = done)));
    const res = await slow.request("/api/collect", { method: "POST", headers });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ pending: true });
    finish(new Response("<rss><channel></channel></rss>", { status: 200 }));
    await vi.waitFor(() => expect(ctx.db.select().from(schema.sources).get()?.lastPolledAt).toBeTruthy());
  });

  it("requires authentication and preserves resource-not-found responses", async () => {
    expect((await app.request("/api/me")).status).toBe(401);
    const me = await app.request("/api/me", { headers });
    expect(await me.json()).toEqual({ accountId: "local", ownerId: "local", workspaces: [{ ownerId: "local", primary: true, hasData: true }] });
    const missing = await app.request("/api/candidates/999", { headers });
    expect(missing.status).toBe(404);
  });

  it("returns 400 for malformed JSON and invalid request fields", async () => {
    const malformed = await app.request("/api/sources", { method: "POST", headers, body: "{" });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "invalid JSON" });
    const invalid = await app.request("/api/sources", { method: "POST", headers, body: "{}" });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "invalid request" });
  });

  it("logs unexpected errors without exposing their details to clients", async () => {
    const log = vi.spyOn(ctx.log, "error");
    vi.spyOn(ctx.db, "select").mockImplementation(() => { throw new Error("private database detail"); });
    const res = await app.request("/api/sources", { headers });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal server error" });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ err: "private database detail" }), "unhandled");
  });
});
