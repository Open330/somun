import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import type { AppContext } from "./context.js";
import { getCandidateDetail, listInbox, refreshEvidence } from "./candidates.js";
import type { CandidateStatus } from "../shared/types.js";

let ctx: AppContext;
beforeEach(() => {
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: {} as AppContext["usage"] };
});
afterEach(() => { vi.restoreAllMocks(); ctx.db.$client.close(); });
let sequence = 0;
function candidate(status: CandidateStatus, updatedAt: number, ownerId = "a") {
  return Number(ctx.db.insert(schema.candidates).values({ ownerId, repo: "a/repo", type: "release", title: "Candidate", key: String(++sequence), evidence: { repo: "a/repo", repoUrl: "https://example.test" }, status, createdAt: 1, updatedAt }).run().lastInsertRowid);
}
function draft(candidateId: number, version = 1, status = "proposed") {
  return Number(ctx.db.insert(schema.drafts).values({ ownerId: "a", candidateId, channel: "x", lang: "en", version, body: "Draft", status, lint: [], model: "test", createdAt: 1, updatedAt: 1 }).run().lastInsertRowid);
}
function publish(candidateId: number, draftId: number) {
  ctx.db.insert(schema.publications).values({ ownerId: "a", candidateId, draftId, channel: "x", lang: "en", url: "https://example.test/post", publishedAt: 1 }).run();
}

it("keeps complete review sources in the owner detail while excluding large bodies from inbox lists", () => {
  const id = candidate("new", Date.now());
  const evidence = { repo: "a/repo", repoUrl: "https://github.com/a/repo", homepage: "https://tool.example/", homepageSource: { url: "https://tool.example/", collectedAt: 1, status: "ok", text: "Homepage source", truncated: false }, readmeExcerpt: "Excerpt", readmeForChecks: "Full source with conditions", mergedPrDetails: [{ number: 1, title: "Change", body: "Default off", url: "https://github.com/a/repo/pull/1" }] };
  ctx.db.update(schema.candidates).set({ evidence }).run();
  expect(listInbox(ctx, "a")[0].evidence.mergedPrDetails).toBeUndefined();
  expect(listInbox(ctx, "a")[0].evidence.readmeForChecks).toBeUndefined();
  expect(listInbox(ctx, "a")[0].evidence.homepageSource).toBeUndefined();
  expect(getCandidateDetail(ctx, "a", id).candidate.evidence).toEqual(evidence);
  expect(() => getCandidateDetail(ctx, "b", id)).toThrow();
});

it("keeps old actionable candidates behind 200 newer completed items and caps only completed items", () => {
  const active = [candidate("new", 1), candidate("judged", 2), candidate("drafted", 3)];
  const judgmentId = Number(ctx.db.insert(schema.judgments).values({ ownerId: "a", candidateId: active[1], scores: { runnable: 1, numbers: 1, lesson: 1, novelty: 1, audience: 1 }, total: 5, reasoning: "Needs review", decision: "draft", suggestedChannels: ["x"], model: "test", createdAt: 1 }).run().lastInsertRowid);
  ctx.db.$client.prepare("UPDATE candidates SET latest_judgment_id = ? WHERE id = ?").run(judgmentId, active[1]);
  const republished = candidate("published", 4);
  publish(republished, draft(republished));
  draft(republished, 2);
  active.push(republished);
  const excluded = [candidate("dropped", 5), candidate("deferred", 6), candidate("published", 7)];
  draft(excluded[0]); draft(excluded[1]); // 명시적으로 보류·보관한 글감은 미게시 초안이 있어도 제한 대상.
  publish(excluded[2], draft(excluded[2]));
  const completed = Array.from({ length: 200 }, (_, i) => candidate((["published", "dropped", "deferred"] as const)[i % 3], 100 + i));
  const otherOwner = candidate("new", 1000, "b");
  const rows = listInbox(ctx, "a");
  expect(rows).toHaveLength(204);
  expect(rows.find((r) => r.id === active[1])?.judgment).toMatchObject({ id: judgmentId, reasoning: "Needs review" });
  expect(rows.map((r) => r.id)).toEqual([...completed].reverse().concat([...active].reverse()));
  expect(rows.some((r) => excluded.includes(r.id) || r.id === otherOwner)).toBe(false);
  expect(rows.find((r) => r.id === republished)?.unpublishedDraftCount).toBe(1);
});

it("uses the latest non-dropped version to distinguish completed and actionable published candidates", () => {
  const completed = candidate("published", 1);
  draft(completed); publish(completed, draft(completed, 2));
  const review = candidate("published", 2);
  publish(review, draft(review)); draft(review, 2); draft(review, 3, "dropped");
  for (let i = 0; i < 200; i++) candidate("published", i + 10);
  const rows = listInbox(ctx, "a");
  expect(rows.find((r) => r.id === completed)).toBeUndefined();
  expect(rows.find((r) => r.id === review)?.unpublishedDraftCount).toBe(1);
});

it("shows the start of the newest unpublished post, without the link line or code marks", () => {
  const written = candidate("drafted", 1), posted = candidate("published", 2), titles = candidate("drafted", 3);
  const set = (id: number, body: string, purpose: string | null = null) => ctx.db.$client.prepare("UPDATE drafts SET body = ?, purpose = ? WHERE id = ?").run(body, purpose, id);
  set(draft(written), "처음 쓴 글입니다.");
  set(draft(written, 2), "백업 둘이 함께 돌았습니다.\n\n`--within`으로 찾습니다.\n\nhttps://github.com/syn/cronpeek");
  publish(posted, draft(posted));
  set(draft(titles), "제목 후보", "retitle");
  const rows = listInbox(ctx, "a");
  expect(rows.find((r) => r.id === written)?.draftPreview).toEqual({ channel: "x", text: "백업 둘이 함께 돌았습니다. --within으로 찾습니다." });
  expect(rows.find((r) => r.id === posted)?.draftPreview).toBeUndefined();
  expect(rows.find((r) => r.id === titles)?.draftPreview).toBeUndefined();
});

it("returns over 200 actionable candidates with a constant number of database queries", () => {
  const initial = candidate("drafted", 1); draft(initial);
  const prepare = vi.spyOn(ctx.db.$client, "prepare");
  listInbox(ctx, "a");
  const smallCount = prepare.mock.calls.length;
  prepare.mockClear();
  for (let i = 0; i < 220; i++) draft(candidate("drafted", i + 2));
  prepare.mockClear();
  expect(listInbox(ctx, "a")).toHaveLength(221);
  expect(prepare.mock.calls.length).toBe(smallCount);
  expect(smallCount).toBe(4);
});

it("returns an empty array for an owner without candidates", () => {
  candidate("new", 1, "b");
  expect(listInbox(ctx, "a")).toEqual([]);
});

it("refreshes the current window's version but keeps a past window's own release", () => {
  const now = Date.now();
  const insert = (key: string, createdAt: number, version: string) => Number(ctx.db.insert(schema.candidates).values({ ownerId: "a", repo: "a/repo", type: "release", title: `a/repo ${version}`, key, evidence: { repo: "a/repo", repoUrl: "u", version, releaseNotes: `${version} notes` }, status: "judged", createdAt, updatedAt: createdAt }).run().lastInsertRowid);
  const old = insert("old", now - 20 * 86400e3, "v1.0");
  const cur = insert("cur", now - 86400e3, "v1.0");
  refreshEvidence(ctx, "a", "a/repo", { repo: "a/repo", repoUrl: "u", version: "v1.1", releaseNotes: "v1.1 notes", stars: 9 });
  const ev = (id: number) => ctx.db.select().from(schema.candidates).all().find((c) => c.id === id)?.evidence as { version?: string; releaseNotes?: string; stars?: number };
  expect(ev(old)).toMatchObject({ version: "v1.0", releaseNotes: "v1.0 notes", stars: 9 });
  expect(ev(cur)).toMatchObject({ version: "v1.1", releaseNotes: "v1.1 notes" });
});

it("clears previous homepage bodies when collection fails or the homepage is removed", () => {
  const id = candidate("new", Date.now());
  const evidence = { repo: "a/repo", repoUrl: "u", homepage: "https://old.example/", homepageSource: { url: "https://old.example/", collectedAt: 1, status: "ok", text: "Old content", truncated: false } };
  ctx.db.update(schema.candidates).set({ evidence }).run();
  refreshEvidence(ctx, "a", "a/repo", { repo: "a/repo", repoUrl: "u", homepage: "https://new.example/", homepageSource: { url: "https://new.example/", collectedAt: 2, status: "failed", truncated: false } });
  expect(getCandidateDetail(ctx, "a", id).candidate.evidence.homepageSource).toMatchObject({ status: "failed" });
  refreshEvidence(ctx, "a", "a/repo", { repo: "a/repo", repoUrl: "u" });
  expect(getCandidateDetail(ctx, "a", id).candidate.evidence.homepageSource).toBeUndefined();
  expect(getCandidateDetail(ctx, "a", id).candidate.evidence.homepage).toBeUndefined();
});

it("resolves a legacy publication's language from its linked draft in candidate detail", () => {
  const id = candidate("published", 1);
  const draftId = draft(id);
  const link = "https://example.test";
  const base = { ownerId: "a", candidateId: id, channel: "x", publishedAt: 1 };
  const en = Number(ctx.db.insert(schema.publications).values({ ...base, draftId, url: link + "/x" }).run().lastInsertRowid);
  const manual = Number(ctx.db.insert(schema.publications).values({ ...base, url: link + "/y" }).run().lastInsertRowid);
  const explicit = Number(ctx.db.insert(schema.publications).values({ ...base, draftId, lang: "ko", url: link + "/z" }).run().lastInsertRowid);
  const rows = getCandidateDetail(ctx, "a", id).publications;
  expect(rows.find((p) => p.id === en)?.lang).toBe("en");
  expect(rows.find((p) => p.id === manual)?.lang).toBeUndefined();
  expect(rows.find((p) => p.id === explicit)?.lang).toBe("ko");
  expect(ctx.db.select().from(schema.publications).all().find((p) => p.id === en)?.lang).toBeNull();
});
