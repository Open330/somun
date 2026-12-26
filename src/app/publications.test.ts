import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import type { AppContext } from "./context.js";
import { channelResultsForJudge, performanceSummary, registerPublication, removePublication, snapshotMetrics, updatePublicationUrl, updatePublication, listPublicationsWithMetrics } from "./publications.js";
import { learningStats } from "./learning-stats.js";
import { saveDraftEdit } from "./review.js";

let ctx: AppContext, candidateId: number;
const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify({ tweet: { likes: 7, retweets: 1, replies: 2 } }), { status: 200 }));
beforeEach(() => {
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  vi.stubGlobal("fetch", fetchMock);
  const now = Date.now();
  candidateId = Number(ctx.db.insert(schema.candidates).values({ ownerId: "me", type: "release", title: "t", repo: "me/tool", key: "k", evidence: { repo: "me/tool", repoUrl: "https://github.com/me/tool" }, status: "drafted", createdAt: now, updatedAt: now }).run().lastInsertRowid);
  ctx.db.insert(schema.changeLedger).values({ ownerId: "me", repo: "me/tool", text: "Adds --watch.", normalized: "adds watch", candidateId, firstSeenAt: now }).run();
});
afterEach(() => { ctx.db.$client.close(); vi.unstubAllGlobals(); fetchMock.mockClear(); });
const ledger = () => ctx.db.select().from(schema.changeLedger).get()!;

it("undoes the ledger's 'already announced' mark when the only publication is removed", () => {
  ctx.db.insert(schema.drafts).values({ ownerId: "me", candidateId, channel: "x", lang: "en", version: 1, body: "b", lint: [], status: "copied", model: "m", createdAt: 1, updatedAt: 1 }).run();
  const id = registerPublication(ctx, "me", { candidateId, channel: "x", url: "https://x.com/me/status/1" });
  expect(ledger().publishedChannel).toBe("x");
  removePublication(ctx, "me", id);
  expect(ledger()).toMatchObject({ publishedAt: null, publishedChannel: null });
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("drafted");
});

it("keeps the ledger pointing at a remaining publication", () => {
  registerPublication(ctx, "me", { candidateId, channel: "show_hn", url: "https://news.ycombinator.com/item?id=1" });
  const second = registerPublication(ctx, "me", { candidateId, channel: "x", url: "https://x.com/me/status/1" });
  removePublication(ctx, "me", second);
  expect(ledger().publishedChannel).toBe("show_hn");
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("published");
});

it("refetches reactions for the corrected URL even on an old publication", async () => {
  const id = Number(ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "x", url: "https://x.com/me/status/1", publishedAt: Date.now() - 90 * 86_400_000, autoStats: { likes: 1, source: "fxtwitter" } }).run().lastInsertRowid);
  updatePublicationUrl(ctx, "me", id, "https://x.com/me/status/2");
  await vi.waitFor(() => expect(ctx.db.select().from(schema.publications).get()?.autoStats).toMatchObject({ likes: 7 }));
  expect(String(fetchMock.mock.calls.at(-1)?.[0])).toContain("/status/2");
});

it("returns a candidate without drafts to its judged or new stage when its only publication is removed", () => {
  const id = registerPublication(ctx, "me", { candidateId, channel: "x", url: "https://x.com/me/status/1" });
  removePublication(ctx, "me", id);
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("new");
});

function purposeDraft(purpose: "introduction" | "update", version = 1, channel = "x") {
  return Number(ctx.db.insert(schema.drafts).values({ ownerId: "me", candidateId, channel, lang: "en", version, purpose, body: purpose === "introduction" ? "A tool for developers." : "Adds --watch.", lint: [], status: "proposed", model: "m", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
}

it("rejects another channel's URL before writing a publication or changing the candidate", () => {
  const draftId = purposeDraft("introduction");
  expect(() => registerPublication(ctx, "me", { candidateId, draftId, channel: "x", url: "https://www.linkedin.com/posts/example" })).toThrow(/LinkedIn/);
  expect(ctx.db.select().from(schema.publications).all()).toHaveLength(0);
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("drafted");
  const id = registerPublication(ctx, "me", { candidateId, draftId, channel: "x", url: "https://x.com/me/status/1" });
  expect(() => updatePublicationUrl(ctx, "me", id, "https://threads.net/@me/post/1")).toThrow(/Threads/);
  expect(ctx.db.select().from(schema.publications).get()?.url).toBe("https://x.com/me/status/1");
});

it("does not infer a copy from a publication, even if a legacy row was marked copied", () => {
  const draftId = purposeDraft("introduction");
  registerPublication(ctx, "me", { candidateId, draftId, channel: "x", url: "https://x.com/me/status/1" });
  expect(ctx.db.select().from(schema.drafts).get()).toMatchObject({ status: "proposed", copiedAt: null });
  ctx.db.update(schema.drafts).set({ status: "copied", editRatio: 0 }).run();
  expect(learningStats(ctx, "me").copied).toBe(0);
  saveDraftEdit(ctx, "me", draftId, { body: "A tool for developers.", markCopied: true });
  expect(learningStats(ctx, "me")).toMatchObject({ copied: 1, unchangedRate: 1 });
  expect(ctx.db.select().from(schema.drafts).get()?.copiedAt).toBeGreaterThan(0);
  saveDraftEdit(ctx, "me", draftId, { body: "An unsaved-for-copy revision.", markCopied: false });
  expect(learningStats(ctx, "me")).toMatchObject({ copied: 1, unchangedRate: 1 });
});

it("does not announce changes when an introduction is posted", () => {
  registerPublication(ctx, "me", { candidateId, draftId: purposeDraft("introduction"), channel: "x", url: "https://x.com/me/status/1" });
  expect(ledger().publishedAt).toBeNull();
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("published");
});

it("clears change marks if only an introduction remains after deleting an update", () => {
  const introduction = registerPublication(ctx, "me", { candidateId, draftId: purposeDraft("introduction"), channel: "x", url: "https://x.com/me/status/1" });
  const update = registerPublication(ctx, "me", { candidateId, draftId: purposeDraft("update", 2, "linkedin"), channel: "linkedin", url: "https://example.test/post" });
  expect(ledger().publishedChannel).toBe("linkedin");
  removePublication(ctx, "me", update);
  expect(ledger().publishedAt).toBeNull();
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("published");
  removePublication(ctx, "me", introduction);
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("drafted");
});

it("keeps the update's change marks when an introduction is posted and removed", () => {
  registerPublication(ctx, "me", { candidateId, draftId: purposeDraft("update", 1, "linkedin"), channel: "linkedin", url: "https://example.test/post" });
  const introduction = registerPublication(ctx, "me", { candidateId, draftId: purposeDraft("introduction", 2), channel: "x", url: "https://x.com/me/status/1" });
  expect(ledger().publishedChannel).toBe("linkedin");
  removePublication(ctx, "me", introduction);
  expect(ledger().publishedChannel).toBe("linkedin");
});

it("does not mark introductions as changes when rebuilding an empty ledger", async () => {
  const { backfillLedger } = await import("./ledger.js");
  ctx.db.delete(schema.changeLedger).run();
  ctx.db.update(schema.candidates).set({ evidence: { repo: "me/tool", repoUrl: "https://github.com/me/tool", highlights: ["Adds --watch."] } }).run();
  registerPublication(ctx, "me", { candidateId, draftId: purposeDraft("introduction"), channel: "x", url: "https://x.com/me/status/1" });
  expect(backfillLedger(ctx)).toBe(1);
  expect(ledger().publishedAt).toBeNull();
});

it("counts only latest live drafts without an exact publication, across channels and languages", async () => {
  const { listInbox, getCandidateDetail } = await import("./candidates.js");
  const count = () => listInbox(ctx, "me").find((c) => c.id === candidateId)!.unpublishedDraftCount;
  const first = purposeDraft("introduction");
  registerPublication(ctx, "me", { candidateId, draftId: first, channel: "x", lang: "en", url: "https://example.test/first" });
  expect(count()).toBe(0);
  const second = purposeDraft("introduction", 2);
  expect(count()).toBe(1);
  const korean = Number(ctx.db.insert(schema.drafts).values({ ownerId: "me", candidateId, channel: "x", lang: "ko", version: 1, body: "Korean", lint: [], status: "copied", model: "m", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
  expect(count()).toBe(2); // Copying is not publishing.
  const secondPost = registerPublication(ctx, "me", { candidateId, draftId: second, channel: "x", lang: "en", url: "https://example.test/second" });
  expect(count()).toBe(1);
  registerPublication(ctx, "me", { candidateId, draftId: korean, channel: "x", lang: "ko", url: "https://example.test/korean" });
  expect(count()).toBe(0);
  const dropped = purposeDraft("update", 3);
  ctx.db.$client.prepare("UPDATE drafts SET status = 'dropped' WHERE id = ?").run(dropped);
  expect(count()).toBe(0);
  removePublication(ctx, "me", secondPost);
  expect(count()).toBe(1);
  expect(getCandidateDetail(ctx, "me", candidateId).unpublishedDraftCount).toBe(1);
  expect(listInbox(ctx, "other")).toEqual([]);
  expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("published");
});

it("keeps the pre-post snapshot when stars arrive after a post instead of overwriting it", () => {
  const t0 = Date.now() - 3 * 3600e3;
  const snap = (stars: number, at: number) => snapshotMetrics(ctx, "me", { repo: "me/tool", stars, forks: 0 }, at);
  snap(100, t0);
  snap(101, t0 + 3600e3); // 같은 날 다시 수집: 덮어쓴다
  expect(ctx.db.select().from(schema.metricSnapshots).all().map((r) => r.stars)).toEqual([101]);
  registerPublication(ctx, "me", { candidateId, channel: "x", url: "https://x.com/me/status/1" });
  snap(130, Date.now() + 1000); // 발행 뒤 star webhook으로 다시 수집
  snap(140, Date.now() + 2000);
  const rows = ctx.db.select().from(schema.metricSnapshots).all().sort((a, b) => a.at - b.at);
  expect(rows.map((r) => r.stars)).toEqual([101, 140]);
  expect(rows[0].at).toBe(t0);
});

it("excludes overlapping same-repository posts from channel star attribution", () => {
  const DAY = 86400e3, at = Date.now() - 9 * DAY;
  for (const [d, stars] of [[-5, 100], [-1, 100], [6.9, 140]] as const) ctx.db.insert(schema.metricSnapshots).values({ ownerId: "me", repo: "me/tool", stars, forks: 0, at: at + d * DAY }).run();
  ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "x", url: "https://x.com/me/status/1", publishedAt: at }).run();
  ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "show_hn", url: "https://news.ycombinator.com/item?id=1", publishedAt: at + 2 * 3600e3 }).run();
  const byChannel = performanceSummary(ctx, "me").byChannel;
  expect(byChannel.map((g) => [g.key, g.avgStarDelta, g.avgExcessStars]).sort()).toEqual([["show_hn", undefined, undefined], ["x", undefined, undefined]]);
  // 채널당 수치 있는 글이 하나뿐이면 판단에 넘기지 않는다.
  expect(channelResultsForJudge(ctx, "me")).toEqual([]);
});

it("does not observe stars for blog posts, and keeps their reactions in the average", () => {
  const day = 86_400_000, at = Date.now() - 9 * day;
  const blog = (key: string) => Number(ctx.db.insert(schema.candidates).values({ ownerId: "me", type: "release", title: key, repo: "blog:blog.example.com", key: `blog:${key}`, evidence: { repo: "blog:blog.example.com", repoUrl: "https://blog.example.com/" }, status: "drafted", createdAt: at, updatedAt: at }).run().lastInsertRowid);
  const add = (id: number, publishedAt: number, likes: number) => ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId: id, channel: "threads", url: "", publishedAt, manualStats: { likes } }).run();
  add(blog("one"), at, 4);
  add(blog("two"), at + day, 8);
  add(blog("three"), Date.now() - day, 100);
  const rows = listPublicationsWithMetrics(ctx, "me");
  expect(rows).toHaveLength(3);
  for (const row of rows) { expect(row.observationStatus).toBeUndefined(); expect(row.sharedWith).toBeUndefined(); }
  // 올린 지 7일이 안 된 글의 반응은 아직 늘고 있어 평균에 넣지 않는다.
  expect(performanceSummary(ctx, "me").byChannel[0]).toMatchObject({ key: "threads", count: 3, repoPosts: 0, measured: 0, pending: 0, unattributed: 0, avgLikes: 6 });
  // 같은 채널의 저장소 글은 관측이 끝나야 반응 평균에 들어간다.
  ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "threads", url: "", publishedAt: at, manualStats: { likes: 90 } }).run();
  expect(performanceSummary(ctx, "me").byChannel[0]).toMatchObject({ count: 4, repoPosts: 1, avgLikes: 6 });
});

it("preserves the actual posting time when registered late and keeps URL-less confirmation editable", () => {
  const posted = Date.now() - 3 * 86400e3;
  const id = registerPublication(ctx, "me", { candidateId, draftId: purposeDraft("update"), channel: "x", publishedAt: posted });
  expect(ctx.db.select().from(schema.publications).get()).toMatchObject({ id, url: "", publishedAt: posted });
  expect(ledger().publishedAt).toBe(posted);
  const corrected = posted - 86400e3;
  updatePublication(ctx, "me", id, { url: "https://x.com/me/status/3", publishedAt: corrected });
  expect(ctx.db.select().from(schema.publications).get()).toMatchObject({ url: "https://x.com/me/status/3", publishedAt: corrected });
  expect(ledger().publishedAt).toBe(corrected);
  expect(() => updatePublication(ctx, "other", id, { publishedAt: posted })).toThrow("publication");
  expect(() => registerPublication(ctx, "me", { candidateId, channel: "x", publishedAt: Date.now() + 86400e3 })).toThrow();
});

it("does not recommend with incomplete, stale, or overlapping observations", () => {
  const day = 86400e3, now = Date.now();
  const post = (at: number) => ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "x", url: "", publishedAt: at }).run();
  const point = (at: number, stars: number) => ctx.db.insert(schema.metricSnapshots).values({ ownerId: "me", repo: "me/tool", at, stars, forks: 0 }).run();
  post(now - day);
  point(now - 2 * day, 10); point(now, 20);
  expect(listPublicationsWithMetrics(ctx, "me")[0].observationStatus).toBe("pending");
  expect(listPublicationsWithMetrics(ctx, "me")[0].starDelta7d).toBeUndefined();
  expect(performanceSummary(ctx, "me").byChannel[0]).toMatchObject({ measured: 0, pending: 1 });
  ctx.db.delete(schema.publications).run(); ctx.db.delete(schema.metricSnapshots).run();
  post(now - 9 * day);
  point(now - 10 * day, 10); point(now - 8 * day, 20);
  expect(listPublicationsWithMetrics(ctx, "me")[0].observationStatus).toBe("insufficient");
  point(now - 2.1 * day, 30);
  expect(listPublicationsWithMetrics(ctx, "me")[0]).toMatchObject({ observationStatus: "complete", starDelta7d: 20 });
  post(now - 9 * day + 3600e3);
  expect(performanceSummary(ctx, "me").byChannel[0]).toMatchObject({ measured: 0, unattributed: 2 });
  expect(channelResultsForJudge(ctx, "me")).toEqual([]);
});

it("uses completed non-overlapping observations as reference, without claiming causality", () => {
  const day = 86400e3, now = Date.now();
  for (const ago of [30, 10]) {
    const at = now - ago * day;
    ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "x", url: "", publishedAt: at }).run();
    for (const [d, stars] of [[-7, 10], [0, 20], [6.9, 40]]) ctx.db.insert(schema.metricSnapshots).values({ ownerId: "me", repo: "me/tool", at: at + d * day, stars, forks: 0 }).run();
  }
  expect(performanceSummary(ctx, "me").byChannel[0]).toMatchObject({ measured: 2, avgStarDelta: 20 });
  expect(channelResultsForJudge(ctx, "me")[0]).toContain("observational, not causal attribution");
});

it("keeps completed historical observations when more than 60 newer snapshots exist", () => {
  const day = 86400e3, now = Date.now();
  ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "x", url: "", publishedAt: now - 90 * day }).run();
  for (let i = 120; i >= 0; i--) ctx.db.insert(schema.metricSnapshots).values({ ownerId: "me", repo: "me/tool", at: now - i * day, stars: 120 - i, forks: 0 }).run();
  expect(listPublicationsWithMetrics(ctx, "me")[0]).toMatchObject({ observationStatus: "complete", starDelta7d: 7 });
});

it("keeps the latest actual posting time when an earlier post is registered later", () => {
  const now = Date.now(), day = 86400e3;
  registerPublication(ctx, "me", { candidateId, channel: "x", publishedAt: now - day });
  registerPublication(ctx, "me", { candidateId, channel: "linkedin", publishedAt: now - 3 * day });
  expect(ledger()).toMatchObject({ publishedAt: now - day, publishedChannel: "x" });
});

describe("posting accounts", () => {
  it("reads the handle from X and Threads links, prefers an explicit account, and groups results by account", async () => {
    const { accountFromUrl } = await import("./publications.js");
    expect(accountFromUrl("x", "https://x.com/open330dev/status/123")).toBe("@open330dev");
    expect(accountFromUrl("x", "https://twitter.com/baejiun/status/9")).toBe("@baejiun");
    expect(accountFromUrl("x", "https://x.com/i/status/9")).toBeUndefined();
    expect(accountFromUrl("threads", "https://www.threads.net/@open330/post/abc")).toBe("@open330");
    expect(accountFromUrl("linkedin", "https://www.linkedin.com/posts/x")).toBeUndefined();
    const a = registerPublication(ctx, "me", { candidateId, channel: "x", url: "https://x.com/open330dev/status/1" });
    const b = registerPublication(ctx, "me", { candidateId, channel: "x", url: "https://example.com/short", account: "baejiun" });
    const rows = ctx.db.select().from(schema.publications).all();
    expect(rows.find((r) => r.id === a)!.account).toBe("@open330dev");
    expect(rows.find((r) => r.id === b)!.account).toBe("@baejiun");
    updatePublication(ctx, "me", b, { url: "https://x.com/other/status/2" });
    expect(ctx.db.select().from(schema.publications).all().find((r) => r.id === b)!.account).toBe("@baejiun");
    expect(performanceSummary(ctx, "me").byAccount?.map((g) => g.key).sort()).toEqual(["x @baejiun", "x @open330dev"]);
    // 링크에서 읽은 계정은 링크를 바꾸면 새 링크로 다시 읽는다(Codex on #98).
    updatePublication(ctx, "me", a, { url: "https://x.com/second/status/456" });
    expect(ctx.db.select().from(schema.publications).all().find((r) => r.id === a)!.account).toBe("@second");
    // 직접 적은 계정이 옛 링크의 핸들과 같아도 직접 적은 값이다(링크를 바꿔도 둔다).
    const c = registerPublication(ctx, "me", { candidateId, channel: "x", url: "https://x.com/first/status/5", account: "first" });
    updatePublication(ctx, "me", c, { url: "https://x.com/second/status/6" });
    expect(ctx.db.select().from(schema.publications).all().find((r) => r.id === c)!.account).toBe("@first");
  });
});

it("still edits the time of an older publication whose URL is now detected as another channel", () => {
  const id = Number(ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "blog", url: "https://disquiet.io/@maker/products/tool", publishedAt: Date.now() - 86_400_000 }).run().lastInsertRowid);
  const corrected = Date.now() - 2 * 86_400_000;
  expect(() => updatePublication(ctx, "me", id, { publishedAt: corrected })).not.toThrow();
  expect(ctx.db.select().from(schema.publications).get()?.publishedAt).toBe(corrected);
  expect(() => updatePublicationUrl(ctx, "me", id, "https://disquiet.io/@maker/products/other")).toThrow(/디스콰이엇|Disquiet/);
});

describe("a publication stays tied to the draft it records", () => {
  it("rejects another channel, language, candidate or owner without writing anything", () => {
    const draftId = purposeDraft("introduction");
    const other = Number(ctx.db.insert(schema.candidates).values({ ownerId: "me", type: "release", title: "t2", repo: "me/tool", key: "k2", evidence: { repo: "me/tool" }, status: "drafted", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
    expect(() => registerPublication(ctx, "me", { candidateId, draftId, channel: "linkedin", lang: "en" })).toThrow();
    expect(() => registerPublication(ctx, "me", { candidateId, draftId, channel: "x", lang: "ko" })).toThrow();
    expect(() => registerPublication(ctx, "me", { candidateId: other, draftId, channel: "x", lang: "en" })).toThrow(/draft/);
    expect(() => registerPublication(ctx, "you", { candidateId, draftId, channel: "x", lang: "en" })).toThrow(/candidate/);
    expect(ctx.db.select().from(schema.publications).all()).toHaveLength(0);
    expect(ctx.db.select().from(schema.candidates).get()?.status).toBe("drafted");
  });

  it("records the draft's language when the language is left out or empty", () => {
    const draftId = purposeDraft("introduction");
    registerPublication(ctx, "me", { candidateId, draftId, channel: "x", url: "https://x.com/me/status/1" });
    registerPublication(ctx, "me", { candidateId, draftId, channel: "x", lang: "", url: "https://x.com/me/status/2" });
    expect(ctx.db.select().from(schema.publications).all().map((p) => p.lang)).toEqual(["en", "en"]);
  });

  it("returns the first record when the same post is sent again", () => {
    const draftId = purposeDraft("introduction");
    const first = registerPublication(ctx, "me", { candidateId, draftId, channel: "x", lang: "en", url: "https://x.com/me/status/1" });
    expect(registerPublication(ctx, "me", { candidateId, draftId, channel: "x", lang: "en", url: " https://x.com/me/status/1 " })).toBe(first);
    expect(ctx.db.select().from(schema.publications).all()).toHaveLength(1);
    expect(performanceSummary(ctx, "me").byChannel[0]).toMatchObject({ key: "x", count: 1 });
    // 링크 없는 기록과 다른 링크는 별개의 게시다.
    registerPublication(ctx, "me", { candidateId, draftId, channel: "x", lang: "en" });
    registerPublication(ctx, "me", { candidateId, draftId, channel: "x", lang: "en" });
    registerPublication(ctx, "me", { candidateId, draftId, channel: "x", lang: "en", url: "https://x.com/me/status/2" });
    expect(ctx.db.select().from(schema.publications).all()).toHaveLength(4);
  });
});

describe("legacy publication language", () => {
  const link = "https://example.test/x";

  it("fills the language on retry using the linked draft and preserves the original posting details", async () => {
    const draftId = purposeDraft("introduction");
    const legacy = { ownerId: "me", candidateId, draftId, channel: "x", url: link, publishedAt: 1, account: "@x" };
    const original = Number(ctx.db.insert(schema.publications).values(legacy).run().lastInsertRowid);
    const emit = vi.spyOn(ctx.bus, "emit");
    expect(registerPublication(ctx, "me", { candidateId, draftId, channel: "x", url: link, account: "@y" })).toBe(original);
    expect(ctx.db.select().from(schema.publications).all()).toMatchObject([{ ...legacy, id: original, lang: "en" }]);
    expect(emit).toHaveBeenCalledWith("change", { ownerId: "me", resource: "publications", id: original });
    expect(emit).toHaveBeenCalledWith("change", { ownerId: "me", resource: "candidates", id: candidateId });
    emit.mockClear();
    expect(registerPublication(ctx, "me", { candidateId, draftId, channel: "x", url: link })).toBe(original);
    expect(emit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the language of an unlinked manual record unset on retry", () => {
    const original = Number(ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId, channel: "x", url: link, publishedAt: 1 }).run().lastInsertRowid);
    expect(registerPublication(ctx, "me", { candidateId, channel: "x", lang: "en", url: link })).toBe(original);
    expect(ctx.db.select().from(schema.publications).all()).toMatchObject([{ id: original, draftId: null, lang: null }]);
  });
});
