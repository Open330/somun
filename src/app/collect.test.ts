import { generateKeyPairSync } from "node:crypto";
import { EventEmitter } from "node:events";
import pino from "pino";
import * as homepage from "../infra/homepage.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sourceError, sourceErrors } from "../shared/source-error.js";
import { openDb, schema } from "../infra/db/index.js";
import { GitHubClient, GitHubRateLimitError } from "../infra/github/client.js";
import { reserveSharedExecution } from "./shared-quota.js";
import { backfillStarTrend, collectAll, expandTargets, latestRelease, collectGithubSource, collectSource, closedPullsSince, commitBatch, COMMIT_BATCH_MIN, experimentalFrom, limitationsFrom, missingReads, pagedList, readmeEvidence, readmeHomepage } from "./collect.js";
import type { AppContext } from "./context.js";
import { upsertSource } from "./sources.js";

it("retains README paragraphs and late feature conditions separately from the short excerpt", () => {
  const source = "# Product\r\n\r\n" + "overview ".repeat(1100) + "\r\n\r\n## Files\r\nRequires SSH access.\r\n\r\n## Exclusions\r\nNo automatic uploads.";
  const evidence = readmeEvidence(source);
  expect(evidence.readmeForChecks).toContain("\n\n## Files\nRequires SSH access.\n\n## Exclusions\nNo automatic uploads.");
  expect(evidence.readmeExcerpt).not.toContain("Requires SSH");
  expect(evidence.readmeExcerpt).not.toContain("\n");
  expect(evidence.readmeTruncated).toBe(false);
  expect(readmeEvidence("`itda <address> -u <user> -p <password>`\n\n<details>\nSSH is required.\n</details>").readmeForChecks).toBe("`itda <address> -u <user> -p <password>`\n\n<details>\nSSH is required.\n</details>");
  const truncated = readmeEvidence("x".repeat(32001));
  expect(truncated.readmeForChecks).toHaveLength(32000);
  expect(truncated.readmeTruncated).toBe(true);
});

describe("limitationsFrom", () => {
  it("skips an operational note in an IMPORTANT block", () => {
    const readme = "# x\n\n> [!IMPORTANT]\n> After changing `bootstrap.sh`, run `scripts/sync-gh-pages.sh --push`. The copy once went stale.\n\n## Usage\n";
    expect(limitationsFrom(readme)).toEqual([]);
  });
  it("keeps an IMPORTANT block that states a limitation", () => {
    const readme = "# x\n\n> [!WARNING]\n> Windows is not supported yet.\n\n## Usage\n";
    expect(limitationsFrom(readme)).toEqual(["Windows is not supported yet."]);
  });
  it("reads a Limitations section", () => {
    const readme = "# x\n\n## Limitations\n- Requires tmux 3.x\n- No Windows build\n\n## License\nMIT";
    expect(limitationsFrom(readme)).toEqual(["Requires tmux 3.x", "No Windows build"]);
  });
});

describe("collection guards", () => {
  let ctx: AppContext;
  beforeEach(() => { ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { githubToken: "pat" }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] }; });
  afterEach(() => { ctx.db.$client.close(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("normalizes saved URLs and also collects legacy URL targets without requesting a malformed API path", async () => {
    const saved = upsertSource(ctx, "me", { kind: "github", targets: ["https://github.com/me/tool/"], enabled: true });
    expect(saved.targets).toEqual(["me/tool"]);
    ctx.db.update(schema.sources).set({ targets: ["https://github.com/me/tool"] }).run();
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify({ full_name: "me/tool", fork: false, archived: false, pushed_at: "2000-01-01T00:00:00Z" })));
    vi.stubGlobal("fetch", fetchMock);
    await collectGithubSource(ctx, saved.id);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.github.com/repos/me/tool");
    expect(() => upsertSource(ctx, "me", { kind: "github", targets: ["https://not-github.test/me/tool"], enabled: true })).toThrow(/GitHub/);
    expect(ctx.db.select().from(schema.sources).all()).toHaveLength(1);
  });

  it.each([403, 404])("records an inaccessible repository (%s) as a failure, not an empty successful collection", async (status) => {
    const saved = upsertSource(ctx, "me", { kind: "github", targets: ["me/missing"], enabled: true });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status })));
    expect(await collectAll(ctx, "me")).toMatchObject({ [saved.id]: { error: "GitHub repository unavailable: me/missing" } });
    expect(ctx.db.select().from(schema.sources).get()?.lastError).toContain("repository unavailable");
  });

  it("reports an account name GitHub does not know, and a private repository it may not read, as failures", async () => {
    const typo = upsertSource(ctx, "me", { kind: "github", targets: ["mee"], enabled: true });
    const secret = upsertSource(ctx, "me", { kind: "github", targets: ["me/secret"], enabled: true });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/repos/me/secret") ? new Response(JSON.stringify({ full_name: "me/secret", private: true })) : new Response("{}", { status: 404 })));
    expect(await collectAll(ctx, "me")).toMatchObject({ [typo.id]: { error: "GitHub repository unavailable: mee" }, [secret.id]: { "me/secret": -1 } });
  });

  it.each(["gone-org", "ok/deleted"])("collects the readable targets and names the one it cannot find (%s)", async (gone) => {
    const src = upsertSource(ctx, "me", { kind: "github", targets: [gone, "ok"], enabled: true });
    const repo = { full_name: "ok/a", html_url: "https://github.com/ok/a", description: null, private: false, fork: false, archived: false, pushed_at: new Date().toISOString(), created_at: "2020-01-01T00:00:00Z", stargazers_count: 0, forks_count: 0, language: null, license: null, homepage: null };
    const release = { tag_name: "v1", name: "v1", body: "notes", html_url: "https://github.com/ok/a/releases/v1", published_at: new Date().toISOString() };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      const body = path === "/orgs/ok/repos" ? [repo] : path === "/repos/ok/a/releases" ? [release] : path === "/repos/ok/a/pulls" || path === "/repos/ok/a/commits" ? [] : undefined;
      return body ? new Response(JSON.stringify(body)) : new Response("{}", { status: 404 });
    }));
    expect(await collectAll(ctx, "me")).toEqual({ [src.id]: { "ok/a": 1, [gone]: -1 } });
    expect(sourceError(ctx.db.select().from(schema.sources).get()!.lastError!)).toEqual({ kind: "access", detail: gone });
  });

  it("keeps every warning of a source, and only updates the repository that was collected alone", async () => {
    const src = upsertSource(ctx, "me", { kind: "github", targets: ["me/a", "me/b", "me/gone"], enabled: true });
    const denied = new Set(["me/a", "me/b"]), pushed = new Date().toISOString();
    const repo = (name: string) => ({ full_name: name, html_url: `https://github.com/${name}`, description: null, private: false, fork: false, archived: false, pushed_at: pushed, created_at: "2020-01-01T00:00:00Z", stargazers_count: 0, forks_count: 0, language: null, license: null, homepage: null });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const m = /^\/repos\/(me\/[ab])(\/.*)?$/.exec(new URL(url).pathname);
      if (!m) return new Response("{}", { status: 404 });
      if (!m[2]) return new Response(JSON.stringify(repo(m[1])));
      if (m[2] === "/pulls") return denied.has(m[1]) ? new Response("{}", { status: 403 }) : new Response("[]");
      return ["/releases", "/commits"].includes(m[2]) ? new Response("[]") : new Response("{}", { status: 404 });
    }));
    const warnings = () => (ctx.db.select().from(schema.sources).get()!.lastError ?? "").split("\n").filter(Boolean);
    await collectGithubSource(ctx, src.id);
    expect(warnings()).toEqual(["GitHub repository unavailable: me/gone", "GitHub permission missing: me/a (pull requests); me/b (pull requests)"]);
    // b만 고친 뒤 b만 다시 가져오면 b의 경고만 사라진다.
    denied.delete("me/b");
    await collectGithubSource(ctx, src.id, { only: "me/b" });
    expect(warnings()).toEqual(["GitHub repository unavailable: me/gone", "GitHub permission missing: me/a (pull requests)"]);
    // 여전히 없는 저장소 하나만 다시 확인해도 a의 경고는 남는다.
    await expect(collectGithubSource(ctx, src.id, { only: "me/gone" })).rejects.toThrow("unavailable");
    expect(warnings()).toEqual(["GitHub repository unavailable: me/gone", "GitHub permission missing: me/a (pull requests)"]);
    denied.clear();
    await collectGithubSource(ctx, src.id, { only: "me/a" });
    expect(warnings()).toEqual(["GitHub repository unavailable: me/gone"]);
  });

  it("clears a renamed repository's warning when it is collected alone, and keeps the others through a rate limit", async () => {
    const src = upsertSource(ctx, "me", { kind: "github", targets: ["me/old", "me/b"], enabled: true });
    const denied = new Set(["me/new", "me/b"]), pushed = new Date().toISOString();
    let limited = false;
    const repo = (name: string) => ({ full_name: name, html_url: `https://github.com/${name}`, description: null, private: false, fork: false, archived: false, pushed_at: pushed, created_at: "2020-01-01T00:00:00Z", stargazers_count: 0, forks_count: 0, language: null, license: null, homepage: null });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (limited) return new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) } });
      const m = /^\/repos\/(me\/(?:old|new|b))(\/.*)?$/.exec(new URL(url).pathname);
      if (!m) return new Response("{}", { status: 404 });
      if (!m[2]) return new Response(JSON.stringify(repo(m[1] === "me/old" ? "me/new" : m[1])));
      if (m[2] === "/pulls") return denied.has(m[1]) ? new Response("{}", { status: 403 }) : new Response("[]");
      return ["/releases", "/commits"].includes(m[2]) ? new Response("[]") : new Response("{}", { status: 404 });
    }));
    const error = () => ctx.db.select().from(schema.sources).get()!.lastError;
    await collectGithubSource(ctx, src.id);
    const both = error()!;
    for (let i = 0; i < 2; i++) await collectGithubSource(ctx, src.id, { only: "me/old" });
    expect(error()!.match(/me\/new/g)).toHaveLength(1);
    limited = true;
    await expect(collectGithubSource(ctx, src.id, { only: "me/old" })).rejects.toThrow("rate limit");
    expect(sourceErrors(error()!).map((issue) => issue.kind)).toEqual(["permission", "rate"]);
    limited = false;
    denied.delete("me/new");
    await collectGithubSource(ctx, src.id, { only: "https://github.com/me/old" });
    expect(both).toContain("me/b (pull requests)");
    expect(error()).toBe("GitHub permission missing: me/b (pull requests)");
  });

  it("re-runs at most once after a running collection, however often check-now is pressed", async () => {
    ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "blog", targets: ["https://blog.example/feed.xml"], enabled: true }).run();
    const fetchMock = vi.fn(async () => { await new Promise((r) => setTimeout(r, 20)); return new Response("<rss><channel></channel></rss>", { status: 200 }); });
    vi.stubGlobal("fetch", fetchMock);
    const first = collectAll(ctx, "me");
    await Promise.all([first, collectAll(ctx, "me", { fresh: true }), collectAll(ctx, "me", { fresh: true }), collectAll(ctx, "me", { fresh: true })]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("runs one collection per owner even when the cron and a manual check overlap", async () => {
    ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "blog", targets: ["https://blog.example/feed.xml"], enabled: true }).run();
    const fetchMock = vi.fn(async () => { await new Promise((r) => setTimeout(r, 20)); return new Response("<rss><channel></channel></rss>", { status: 200 }); });
    vi.stubGlobal("fetch", fetchMock);
    await Promise.all([collectAll(ctx), collectAll(ctx, "me"), collectAll(ctx, "me")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("collects an explicit homepage with metadata priority (%s)", async (metadata) => {
    const url = "https://tool.example/";
    const source = { url, collectedAt: 1, status: "ok" as const, text: "Outside connections require the connector on every device.", truncated: false };
    const collect = vi.spyOn(homepage, "collectHomepage").mockResolvedValue(source);
    const saved = upsertSource(ctx, "me", { kind: "github", targets: ["me/tool"], enabled: true });
    const repo = { full_name: "me/tool", html_url: "https://github.com/me/tool", homepage: metadata ? url : null, stargazers_count: 1, forks_count: 0, created_at: new Date().toISOString(), pushed_at: new Date().toISOString(), fork: false, archived: false, private: false };
    vi.stubGlobal("fetch", vi.fn(async (address: string) => {
      if (address.endsWith("/repos/me/tool")) return new Response(JSON.stringify(repo));
      if (address.endsWith("/readme")) return new Response(JSON.stringify({ content: Buffer.from(`[Website](${metadata ? "https://ignored.example/" : url})`).toString("base64") }));
      if (address.includes("/releases") || address.includes("/pulls") || address.includes("/commits")) return new Response("[]");
      return new Response("{}", { status: 404 });
    }));
    await collectGithubSource(ctx, saved.id);
    expect(collect).toHaveBeenCalledExactlyOnceWith(url);
    expect(ctx.db.select().from(schema.candidates).get()?.evidence).toMatchObject({ homepage: url, homepageSource: source });
  });

  it("retains a schemeless homepage from repository metadata in candidate evidence", async () => {
    const homepage = "example.test/x";
    const saved = upsertSource(ctx, "me", { kind: "github", targets: ["me/x"], enabled: true });
    const repo = { full_name: "me/x", html_url: "https://github.com/me/x", homepage, stargazers_count: 1, forks_count: 0, created_at: new Date().toISOString(), pushed_at: new Date().toISOString(), fork: false, archived: false };
    vi.stubGlobal("fetch", vi.fn(async (address: string) => {
      if (address.endsWith("/repos/me/x")) return new Response(JSON.stringify(repo));
      if (address.includes("/releases") || address.includes("/pulls") || address.includes("/commits")) return new Response("[]");
      return new Response("{}", { status: 404 });
    }));
    await collectGithubSource(ctx, saved.id);
    expect(ctx.db.select().from(schema.candidates).get()?.evidence).toMatchObject({ homepage, homepageSource: { url: homepage, status: "failed" } });
  });

  it("takes the latest release by publish date, not by the API's list order", async () => {
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/tool"], enabled: true }).run().lastInsertRowid);
    const daysAgo = (n: number) => new Date(Date.now() - n * 86400e3).toISOString();
    const repo = { full_name: "me/tool", html_url: "https://github.com/me/tool", description: null, homepage: null, stargazers_count: 5496, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: daysAgo(1), fork: false, archived: false, private: false };
    // GitHub이 실제로 돌려준 순서처럼 오래된 릴리스가 맨 앞에 온다.
    const releases = [
      { tag_name: "v2026.01.18", name: null, body: "old", html_url: "u0", published_at: daysAgo(260) },
      { tag_name: "v2026.10.01.4", name: null, body: "newest", html_url: "u2", published_at: daysAgo(2) },
      { tag_name: "v2026.10.01.3", name: null, body: "mid", html_url: "u1", published_at: daysAgo(3) },
    ];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/repos/me/tool")) return new Response(JSON.stringify(repo), { status: 200 });
      if (url.includes("/releases")) return new Response(JSON.stringify(releases), { status: 200 });
      if (url.includes("/pulls") || url.includes("/commits")) return new Response("[]", { status: 200 });
      return new Response("{}", { status: 404 });
    }));
    await collectGithubSource(ctx, id);
    const cand = ctx.db.select().from(schema.candidates).get();
    expect(cand?.title).toBe("me/tool v2026.10.01.4");
    expect((cand?.evidence as { version?: string; releaseNotes?: string }).version).toBe("v2026.10.01.4");
    expect((cand?.evidence as { releaseNotes?: string }).releaseNotes).toBe("newest");
    // 처음 연결한 저장소는 이미 넘은 스타 임계값을 마일스톤으로 만들지 않는다.
    expect(ctx.db.select().from(schema.signals).all().filter((s) => s.kind === "star_milestone")).toHaveLength(0);
  });

  it("turns direct pushes to main into one in-progress candidate and does not double-count polled PRs", async () => {
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/solo"], enabled: true }).run().lastInsertRowid);
    const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600e3).toISOString();
    const repo = { full_name: "me/solo", html_url: "https://github.com/me/solo", description: null, homepage: null, stargazers_count: 3, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: iso(1), fork: false, archived: false, private: false };
    const commit = (n: number, msg: string) => ({ sha: `sha${n}`, commit: { message: msg, committer: { date: iso(n) } } });
    let commits = [commit(1, "Add dark mode"), commit(2, "docs: typo"), commit(3, "Support CSV export"), commit(4, "chore: lint")];
    let pulls: { number: number; title: string; merged_at: string; html_url: string; body?: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/repos/me/solo")) return new Response(JSON.stringify(repo), { status: 200 });
      if (url.includes("/commits")) return new Response(JSON.stringify(commits), { status: 200 });
      if (url.includes("/pulls")) return new Response(JSON.stringify(pulls), { status: 200 });
      if (url.includes("/releases")) return new Response("[]", { status: 200 });
      return new Response("{}", { status: 404 });
    }));
    // 의미 있는 커밋이 모자라면 글감이 아니다(문서·잡일 커밋은 세지 않는다).
    await collectGithubSource(ctx, id);
    expect(ctx.db.select().from(schema.candidates).all()).toHaveLength(0);
    commits = [...commits, commit(5, "Fix crash on empty file"), commit(6, "Add --watch flag"), commit(7, "Speed up parser")];
    await collectGithubSource(ctx, id);
    await collectGithubSource(ctx, id);
    const cands = ctx.db.select().from(schema.candidates).all();
    expect(cands).toHaveLength(1);
    expect(cands[0].type).toBe("in-progress");
    expect(ctx.db.select().from(schema.signals).all().filter((s) => s.kind === "commit_batch")).toHaveLength(1);

    // PR 두 개를 받은 뒤 다음 수집에 같은 두 개와 새 하나가 오면 3개로 센다. 앞서 받은 PR도 같은 글감에 묶인다.
    ctx.db.delete(schema.signals).run(); ctx.db.delete(schema.candidates).run();
    commits = [];
    const pr = (n: number) => ({ number: n, title: `PR ${n}`, merged_at: iso(n), html_url: `u${n}` });
    pulls = [pr(1), pr(2)];
    await collectGithubSource(ctx, id);
    expect(ctx.db.select().from(schema.candidates).all()).toHaveLength(0);
    pulls = [pr(1), pr(2), pr(3)];
    await collectGithubSource(ctx, id);
    const [cand] = ctx.db.select().from(schema.candidates).all();
    expect(cand?.type).toBe("in-progress");
    expect(ctx.db.select().from(schema.signals).all().filter((s) => s.kind === "pr_merged").every((s) => s.candidateId === cand.id)).toBe(true);
    // 제목 전용으로 저장된 기존 PR도 정상 재수집으로 본문 조건을 채운다.
    pulls = pulls.map((p) => ({ ...p, body: p.number === 1 ? "Default off; enable explicitly." : "x".repeat(12001) }));
    await collectGithubSource(ctx, id);
    const details = (ctx.db.select().from(schema.candidates).get()!.evidence as { mergedPrDetails: { number: number; body: string; bodyTruncated: boolean }[] }).mergedPrDetails;
    expect(details.find((p) => p.number === 1)?.body).toBe("Default off; enable explicitly.");
    expect(details.find((p) => p.number === 2)).toMatchObject({ body: "x".repeat(12000), bodyTruncated: true });
    expect(ctx.db.select().from(schema.signals).all()).toHaveLength(3);
  });

  it("collects an explicitly listed active fork, skips dormant repos without detail calls, and reports missing read permissions", async () => {
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/fork", "me/old"], enabled: true }).run().lastInsertRowid);
    const repo = { full_name: "me/fork", html_url: "https://github.com/me/fork", description: null, homepage: null, stargazers_count: 1, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: new Date().toISOString(), fork: true, archived: false, private: false };
    const old = { ...repo, full_name: "me/old", fork: false, pushed_at: "2020-01-01T00:00:00Z" };
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/repos/me/fork")) return new Response(JSON.stringify(repo), { status: 200 });
      if (url.endsWith("/repos/me/old")) return new Response(JSON.stringify(old), { status: 200 });
      if (url.includes("/pulls") || url.includes("/traffic/")) return new Response("{}", { status: 403 });
      if (url.includes("/releases") || url.includes("/commits")) return new Response("[]", { status: 200 });
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await collectGithubSource(ctx, id);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/repos/me/fork/releases"))).toBe(true);
    // 60일 넘게 push가 없는 저장소는 세부 조회(릴리스·PR·커밋…)를 하지 않지만, 스타 스냅샷은 남긴다(발행 성과 추적).
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/repos/me/old/"))).toHaveLength(0);
    expect(ctx.db.select().from(schema.metricSnapshots).all().map((s) => s.repo).sort()).toEqual(["me/fork", "me/old"]);
    // 트래픽 403은 관리 권한 문제라 알리지 않는다. PR 403은 알린다.
    expect(ctx.db.select().from(schema.sources).get()?.lastError).toBe("GitHub permission missing: me/fork (pull requests)");
  });

  it("names the readable kinds a repository lacked", () => {
    expect(missingReads(["/repos/a/b/pulls?state=closed", "/repos/a/b/traffic/views", "/repos/a/b/readme", "/repos/a/c/releases"], "a/b")).toEqual(["pull requests", "contents"]);
  });

  it("backfills the pre-post star trend from GitHub star times when no early snapshot exists", async () => {
    ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/tool"], enabled: true }).run();
    const now = Date.now(), DAY = 86400e3;
    const cid = Number(ctx.db.insert(schema.candidates).values({ ownerId: "me", type: "release", title: "t", repo: "me/tool", key: "k", evidence: { repo: "me/tool", repoUrl: "u" }, status: "drafted", createdAt: now, updatedAt: now }).run().lastInsertRowid);
    const pid = Number(ctx.db.insert(schema.publications).values({ ownerId: "me", candidateId: cid, channel: "x", url: "https://x.com/me/status/1", publishedAt: now }).run().lastInsertRowid);
    const stars = [...Array.from({ length: 5 }, (_, i) => now - 20 * DAY + i), ...Array.from({ length: 10 }, (_, i) => now - 5 * DAY + i * 3600e3)].map((t) => ({ starred_at: new Date(t).toISOString() }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/repos/me/tool")) return new Response(JSON.stringify({ full_name: "me/tool", stargazers_count: 15, forks_count: 2, private: false }), { status: 200 });
      if (url.includes("/stargazers")) return new Response(JSON.stringify(stars), { status: 200 });
      return new Response("{}", { status: 404 });
    }));
    expect(await backfillStarTrend(ctx, "me", pid)).toBe(2);
    const rows = ctx.db.select().from(schema.metricSnapshots).all().sort((a, b) => a.at - b.at);
    expect(rows.map((r) => r.stars)).toEqual([5, 15]);
    // 이미 기준점이 있으면 다시 읽지 않는다.
    expect(await backfillStarTrend(ctx, "me", pid)).toBe(0);
  });

  it("still raises a star milestone for a dormant explicit repo", async () => {
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/lib"], enabled: true }).run().lastInsertRowid);
    ctx.db.insert(schema.metricSnapshots).values({ ownerId: "me", repo: "me/lib", stars: 980, forks: 0, at: Date.now() - 2 * 86400e3 }).run();
    const lib = { full_name: "me/lib", html_url: "https://github.com/me/lib", description: null, homepage: null, stargazers_count: 1003, forks_count: 1, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: "2025-01-01T00:00:00Z", fork: false, archived: false, private: false };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/repos/me/lib") ? new Response(JSON.stringify(lib), { status: 200 }) : new Response("{}", { status: 404 }))));
    await collectGithubSource(ctx, id);
    expect(ctx.db.select().from(schema.signals).all().map((s) => s.kind)).toEqual(["star_milestone"]);
    expect(ctx.db.select().from(schema.candidates).get()?.type).toBe("milestone");
  });

  it("generates repository profiles only for repos with new activity", async () => {
    ctx.env.geminiKeys = JSON.stringify({ "free-1": "test" });
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/quiet", "me/busy"], enabled: true }).run().lastInsertRowid);
    const repo = (name: string) => ({ full_name: name, html_url: `https://github.com/${name}`, description: null, homepage: null, stargazers_count: 1, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: new Date().toISOString(), fork: false, archived: false, private: false });
    const release = [{ tag_name: "v1.0.0", name: "v1", body: "First", html_url: "u", published_at: new Date().toISOString() }];
    const fetchMock = vi.fn(async (url: string) => {
      const m = /\/repos\/(me\/(?:quiet|busy))$/.exec(url);
      if (m) return new Response(JSON.stringify(repo(m[1])), { status: 200 });
      if (url.includes("me/busy/releases")) return new Response(JSON.stringify(release), { status: 200 });
      if (url.includes("/releases") || url.includes("/pulls") || url.includes("/commits")) return new Response("[]", { status: 200 });
      if (url.includes("generativelanguage")) return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 });
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await collectGithubSource(ctx, id);
    const llmCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("generativelanguage"));
    // 새 릴리스가 있는 저장소만 프로필을 만든다. 활동 없는 저장소는 모델을 부르지 않는다.
    expect(llmCalls.length).toBe(1);
  });

  it("lists an App installation's repositories once instead of fetching each explicit target", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `me/r${i}`);
    const repo = (name: string) => ({ full_name: name, html_url: `https://github.com/${name}`, description: null, homepage: null, stargazers_count: 1, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: "2020-01-01T00:00:00Z", fork: false, archived: false, private: false });
    const fetchMock = vi.fn(async (url: string) => (url.includes("/installation/repositories") ? new Response(JSON.stringify({ repositories: names.slice(0, 11).map(repo) }), { status: 200 }) : url.endsWith("/repos/me/r11") ? new Response(JSON.stringify(repo("me/r11")), { status: 200 }) : new Response("{}", { status: 404 })));
    vi.stubGlobal("fetch", fetchMock);
    const { repos, quiet } = await expandTargets(new GitHubClient("t"), names, false, true);
    expect(repos).toHaveLength(12);
    expect(quiet.size).toBe(12);
    // 목록에 없는 r11만 따로 조회한다.
    expect(fetchMock.mock.calls.filter(([u]) => /\/repos\/me\/r\d+$/.test(String(u))).map(([u]) => String(u).split("/").pop())).toEqual(["r11"]);
  });

  it("leaves the last part of the shared daily limit to user-started work instead of background profiles", async () => {
    ctx.env.geminiKeys = JSON.stringify({ "free-1": "test" });
    for (let i = 0; i < 31; i++) reserveSharedExecution(ctx, "me");
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/busy"], enabled: true }).run().lastInsertRowid);
    const repo = { full_name: "me/busy", html_url: "https://github.com/me/busy", description: null, homepage: null, stargazers_count: 1, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: new Date().toISOString(), fork: false, archived: false, private: false };
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/repos/me/busy")) return new Response(JSON.stringify(repo), { status: 200 });
      if (url.includes("/releases")) return new Response(JSON.stringify([{ tag_name: "v1", name: "v1", body: "x", html_url: "u", published_at: new Date().toISOString() }]), { status: 200 });
      if (url.includes("/pulls") || url.includes("/commits")) return new Response("[]", { status: 200 });
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await collectGithubSource(ctx, id);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("generativelanguage"))).toBe(false);
  });

  it("stops at a GitHub rate limit instead of failing every remaining repository", async () => {
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/a", "me/b"], enabled: true, lastError: "GitHub permission missing: me/b (pull requests)\nold failure" }).run().lastInsertRowid);
    const repo = (name: string) => ({ full_name: name, html_url: `https://github.com/${name}`, description: null, homepage: null, stargazers_count: 1, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: new Date().toISOString(), fork: false, archived: false, private: false });
    const fetchMock = vi.fn(async (url: string) => {
      const m = /\/repos\/(me\/[ab])$/.exec(url);
      if (m) return new Response(JSON.stringify(repo(m[1])), { status: 200 });
      return new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(collectGithubSource(ctx, id)).rejects.toBeInstanceOf(GitHubRateLimitError);
    // 첫 저장소에서 멈춘다. 두 번째 저장소의 세부 조회는 보내지 않는다.
    const touched = new Set(fetchMock.mock.calls.map(([u]) => /\/repos\/(me\/[ab])\//.exec(String(u))?.[1]).filter(Boolean));
    expect(touched.size).toBe(1);
    // 끝까지 확인하지 못했으므로 이미 알던 저장소 경고는 남긴다.
    const lines = ctx.db.select().from(schema.sources).get()!.lastError!.split("\n");
    expect(lines).toEqual(["GitHub permission missing: me/b (pull requests)", expect.stringContaining("rate limit")]);
  });
});

it("stops reading a feed body past the byte cap even without Content-Length", async () => {
  const { readCapped } = await import("./collect-blog.js");
  const stream = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(1024)); } });
  expect(await readCapped(new Response(stream), 10_000)).toBeNull();
  expect(await readCapped(new Response("<rss/>"), 10_000)).toBe("<rss/>");
});

it("finds README sections marked experimental or local-only", () => {
  const readme = "# somun\n## Run it\n## Local development\n## Preview\n### Short videos (experimental, local)\ntext\n## 짧은 영상 (실험)\n## Deploy\n";
  expect(experimentalFrom(readme)).toEqual(["Short videos (experimental, local)", "짧은 영상 (실험)"]);
});

it("counts only reader-visible commits inside the collection window", () => {
  const now = Date.now();
  const c = (sha: string, message: string, ago: number) => ({ sha, commit: { message, committer: { date: new Date(now - ago).toISOString() } } });
  const since = now - 14 * 86400e3;
  const visible = Array.from({ length: COMMIT_BATCH_MIN - 1 }, (_, i) => c(`v${i}`, `Add ${["search", "export", "themes", "sync", "alerts", "tags"][i]}`, (i + 2) * 3600e3));
  const noise = [c("d", "docs: readme", 1000), c("t", "test(api): cover x", 1000), c("m", "Merge branch main", 1000), c("old", "Add old thing", 20 * 86400e3)];
  expect(commitBatch([...visible, ...noise], since)).toBeNull();
  const batch = commitBatch([c("new", "Add webhooks\n\nbody", 3600e3), ...visible, ...noise], since);
  expect(batch?.head).toBe("new");
  expect(batch?.subjects[0]).toBe("Add webhooks");
  expect(batch?.subjects).toHaveLength(COMMIT_BATCH_MIN);
});

it("reads every page of a list instead of stopping at 100", async () => {
  const pages: Record<string, number[]> = { "1": Array.from({ length: 100 }, (_, i) => i), "2": [100, 101] };
  const gh = { get: async (path: string) => pages[/[?&]page=(\d+)/.exec(path)?.[1] ?? ""] ?? [] } as unknown as Parameters<typeof pagedList>[0];
  expect(await pagedList<number>(gh, "/repos/a/b/releases")).toHaveLength(102);
  const none = { get: async () => null } as unknown as Parameters<typeof pagedList>[0];
  expect(await pagedList(none, "/repos/a/b/releases")).toBeNull();
});

it("does not treat bot, deploy, or templated cron commits as reader-visible work", () => {
  const now = Date.now(), since = now - 14 * 86400e3;
  const c = (sha: string, message: string, author?: { login: string; type: string }) => ({ sha, author, commit: { message, committer: { date: new Date(now - 3600e3).toISOString() } } });
  const cron = Array.from({ length: 14 }, (_, i) => c(`h${i}`, `🔮 horoscope 2026-10-${String(i + 1).padStart(2, "0")}`));
  expect(commitBatch(cron, since)).toBeNull();
  expect(commitBatch(Array.from({ length: 10 }, (_, i) => c(`d${i}`, `deploy: Swiq gallery ${i}`)), since)).toBeNull();
  expect(commitBatch(Array.from({ length: 6 }, (_, i) => c(`b${i}`, `Add feature ${"abcdef"[i]}`, { login: "renovate[bot]", type: "Bot" })), since)).toBeNull();
  expect(commitBatch(["Add export", "Fix crash", "Support CSV", "Add --watch", "Speed up parser"].map((m, i) => c(`v${i}`, m)), since)).not.toBeNull();
});

it("does not read a repository name as a missing permission and skips squash-merge commits", () => {
  expect(missingReads(["/repos/acme/commits-lint/traffic/views"], "acme/commits-lint")).toEqual([]);
  expect(missingReads(["/repos/acme/commits-lint/pulls?state=closed"], "acme/commits-lint")).toEqual(["pull requests"]);
  const now = Date.now();
  const c = (sha: string, message: string) => ({ sha, commit: { message, committer: { date: new Date(now - 3600e3).toISOString() } } });
  expect(commitBatch(["feat: a (#1)", "fix: b (#2)", "Add c (#3)", "Add d (#4)", "Add e (#5)"].map((m, i) => c(`s${i}`, m)), now - 14 * 86400e3)).toBeNull();
});

it("reads closed PRs past the first page until the collection window and drops bot PRs", async () => {
  const now = Date.now(), since = now - 14 * 86400e3;
  const pr = (n: number, daysAgo: number, bot = false) => ({ number: n, title: `PR ${n}`, merged_at: new Date(now - daysAgo * 86400e3).toISOString(), html_url: `u${n}`, updated_at: new Date(now - daysAgo * 86400e3).toISOString(), user: bot ? { login: "dependabot[bot]", type: "Bot" } : { login: "me", type: "User" } });
  const page1 = Array.from({ length: 100 }, (_, i) => pr(i, 1, i % 2 === 0));
  const page2 = [pr(200, 3), pr(201, 20)];
  const calls: string[] = [];
  const gh = { get: async (path: string) => { calls.push(path); return /[?&]page=1\b/.test(path) ? page1 : /[?&]page=2\b/.test(path) ? page2 : []; } } as unknown as Parameters<typeof closedPullsSince>[0];
  const prs = await closedPullsSince(gh, "a/b", since);
  expect(prs?.some((p) => p.number === 200)).toBe(true);
  expect(prs?.some((p) => p.user?.type === "Bot")).toBe(false);
  expect(calls).toHaveLength(2);
});

it("picks the newest version of the main line as the latest release, not a late backport or a prerelease", () => {
  const r = (tag: string, at: string, prerelease = false) => ({ tag_name: tag, name: tag, body: null, published_at: at, html_url: "u", prerelease });
  const releases = [r("v6.4.4", "2026-10-06T05:45:15Z"), r("v7.3.7", "2026-10-06T05:07:26Z"), r("v8.3.3", "2026-10-06T04:07:00Z"), r("v9.0.0-beta.1", "2026-10-06T06:00:00Z", true)];
  expect(latestRelease(releases)?.tag_name).toBe("v8.3.3");
  // 창 안에 백포트만 있으면 창 안에서 고른다(제목도 창 안 릴리스로 정해지므로 둘이 같은 릴리스를 가리킨다).
  // 정식판이 있으면 프리릴리스(v9.0.0-beta.1)는 고르지 않는다.
  expect(latestRelease(releases, Date.parse("2026-10-06T05:30:00Z"))?.tag_name).toBe("v6.4.4");
  expect(latestRelease([r("pkg-a@1.2.0", "2026-10-01T00:00:00Z"), r("pkg-b@0.1.0", "2026-10-02T00:00:00Z")])?.tag_name).toBe("pkg-b@0.1.0");
});

it("uses only an explicit README website link when GitHub homepage is absent", () => {
  expect(readmeHomepage("[Download](https://downloads.example/) · [Website](https://tool.example/) · [Getting started](https://tool.example/start.html)")).toBe("https://tool.example/");
  expect(readmeHomepage("[**공식 홈페이지**](https://tool.example/)")).toBe("https://tool.example/");
  for (const source of ["[Sponsor](https://sponsor.example/)", "[Website](file:///etc/passwd)", "![Website](https://badge.example/)", "https://tool.example/", "x".repeat(8000) + "[Website](https://late.example/)", "## Examples\n[Website](https://example.example/)", "<!-- [Website](https://comment.example/) -->", "`[Website](https://code.example/)`", "```md\n[Website](https://code.example/)\n```", "```md\n~~~\n[Website](https://mixed.example/)\n```", "``[Website](https://inline.example/)``", "    [Website](https://indent.example/)", "\t[Website](https://indent.example/)", "<p><code>[Website](https://html.example/)</code></p>"]) expect(readmeHomepage(source)).toBeUndefined();
});

describe("introduction candidates for never-announced repositories", () => {
  let ctx: AppContext;
  beforeEach(() => { ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { githubToken: "pat" }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] }; });
  afterEach(() => { ctx.db.$client.close(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const setup = (opts: { installationId?: string; readme?: boolean; releases?: boolean } = {}) => {
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/old"], enabled: true, options: opts.installationId ? { installationId: opts.installationId } : null }).run().lastInsertRowid);
    const repo = { full_name: "me/old", html_url: "https://github.com/me/old", description: "Old tool", homepage: null, stargazers_count: 56, forks_count: 0, language: null, license: null, created_at: "2024-01-01T00:00:00Z", pushed_at: new Date().toISOString(), fork: false, archived: false, private: false };
    const old = new Date(Date.now() - 40 * 86400e3).toISOString();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/repos/me/old")) return new Response(JSON.stringify(repo), { status: 200 });
      if (url.endsWith("/readme")) return opts.readme === false ? new Response("{}", { status: 404 }) : new Response(JSON.stringify({ content: Buffer.from("# Old\n\nShows prompt analytics.").toString("base64") }), { status: 200 });
      if (url.includes("/releases")) return new Response(JSON.stringify(opts.releases === false ? [] : [{ tag_name: "v2026.1025.1", name: "v", body: "Notes", html_url: "u", published_at: old }]), { status: 200 });
      if (url.includes("/pulls") || url.includes("/commits")) return new Response("[]", { status: 200 });
      return new Response("{}", { status: 404 });
    }));
    return id;
  };

  it("seeds one candidate from the latest release even when it is outside the window (oh-my-prompt, 2026-11-12)", async () => {
    const id = setup();
    await collectGithubSource(ctx, id);
    await collectGithubSource(ctx, id);
    const cands = ctx.db.select().from(schema.candidates).all();
    expect(cands.map((c) => c.title)).toEqual(["me/old v2026.1025.1"]);
  });

  it("falls back to the repository itself without releases", async () => {
    const id = setup({ releases: false });
    await collectGithubSource(ctx, id);
    expect(ctx.db.select().from(schema.candidates).all().map((c) => c.type)).toEqual(["new-repo"]);
  });

  // GitHub App으로 처음 연결한 사람은 최근 PR이 1~2개뿐이면 글감이 하나도 없어 다음 단계로 갈 수 없었다.
  it("gives an account's first installation one candidate to start from, and no more", async () => {
    ctx.db.insert(schema.githubInstallations).values({ installationId: 5, ownerId: "me", account: "me", accountType: "User", repos: ["me/old", "me/two"], createdAt: 1, updatedAt: 1 }).run();
    vi.stubEnv("GITHUB_APP_ID", "1");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string);
    const id = setup({ installationId: "5", releases: false });
    ctx.db.update(schema.sources).set({ targets: ["me/old", "me/two"] }).run();
    const github = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/access_tokens")) return new Response(JSON.stringify({ token: "synthetic", expires_at: new Date(Date.now() + 3600e3).toISOString() }));
      const res = await github(url.replace("me/two", "me/old"));
      return new Response((await res.text()).replaceAll("me/old", url.includes("me/two") ? "me/two" : "me/old"), { status: res.status });
    });
    await collectGithubSource(ctx, id);
    await collectGithubSource(ctx, id);
    expect(ctx.db.select().from(schema.candidates).all().map((c) => c.type)).toEqual(["new-repo"]);
    vi.unstubAllEnvs();
  });

  it("does not seed without a README to introduce from", async () => {
    await collectGithubSource(ctx, setup({ readme: false }));
    expect(ctx.db.select().from(schema.candidates).all()).toHaveLength(0);
  });
});

describe("collecting one source or one repository", () => {
  let ctx: AppContext;
  beforeEach(() => { ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { githubToken: "pat" }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] }; });
  afterEach(() => { ctx.db.$client.close(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("reads only the requested repository of a multi-repository source", async () => {
    const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/a", "me/b"], enabled: true }).run().lastInsertRowid);
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const m = /\/repos\/(me\/[ab])$/.exec(url);
      if (m) { seen.push(m[1]); return new Response(JSON.stringify({ full_name: m[1], html_url: `https://github.com/${m[1]}`, description: null, homepage: null, stargazers_count: 1, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: new Date().toISOString(), fork: false, archived: false, private: false }), { status: 200 }); }
      if (url.includes("/releases") || url.includes("/pulls") || url.includes("/commits")) return new Response("[]", { status: 200 });
      return new Response("{}", { status: 404 });
    }));
    await collectSource(ctx, "me", id, "me/b");
    expect(seen).toEqual(["me/b"]);
    await expect(collectSource(ctx, "me", id, "other/c")).rejects.toThrow();
    await expect(collectSource(ctx, "someone-else", id)).rejects.toThrow();
  });
});

it("serializes a targeted collection with an account-wide one for the same owner (Codex on #98)", async () => {
  const ctx: AppContext = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: { githubToken: "pat" }, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  const id = Number(ctx.db.insert(schema.sources).values({ ownerId: "me", kind: "github", targets: ["me/a"], enabled: true }).run().lastInsertRowid);
  let active = 0, maxActive = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/repos/me/a")) {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      return new Response(JSON.stringify({ full_name: "me/a", html_url: "https://github.com/me/a", description: null, homepage: null, stargazers_count: 1, forks_count: 0, language: null, license: null, created_at: "2020-01-01T00:00:00Z", pushed_at: new Date().toISOString(), fork: false, archived: false, private: false }), { status: 200 });
    }
    if (url.includes("/releases") || url.includes("/pulls") || url.includes("/commits")) return new Response("[]", { status: 200 });
    return new Response("{}", { status: 404 });
  }));
  await Promise.all([collectSource(ctx, "me", id, "me/a"), collectAll(ctx, "me"), collectSource(ctx, "me", id)]);
  expect(maxActive).toBe(1);
  ctx.db.$client.close(); vi.unstubAllGlobals();
});
