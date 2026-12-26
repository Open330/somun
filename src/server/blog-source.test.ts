import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppContext } from "../app/context.js";
import { openDb, schema } from "../infra/db/index.js";
import { shareableUrl } from "../app/collect-blog.js";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

// 블로그를 연결할 때 사람들이 넣는 주소는 피드가 아니라 대개 블로그 첫 화면이다.
const post = `<item><title>First</title><link>https://blog.test/first</link><pubDate>${new Date().toUTCString()}</pubDate></item>`;
const feed = `<?xml version="1.0"?><rss version="2.0"><channel><title>b</title>${post}</channel></rss>`;
const page = (head = "") => `<!DOCTYPE html><html><head><title>Blog</title>${head}</head><body>Hello</body></html>`;
let ctx: AppContext;
let app: ReturnType<typeof createApp>;
let pages: Record<string, string>;
let asked: string[];
beforeEach(() => {
  ctx = { db: openDb(":memory:"), log: pino({ level: "silent" }), env: {}, bus: new EventEmitter(), usage: { record: vi.fn() } as unknown as AppContext["usage"] };
  app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "t" }));
  pages = {};
  asked = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input).href;
    asked.push(url);
    return url in pages ? new Response(pages[url]) : new Response("missing", { status: 404 });
  });
});
afterEach(() => { vi.unstubAllGlobals(); ctx.db.$client.close(); });

const send = (path: string, body: object = {}) => app.request(`/api${path}`, { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify(body) });
const connect = (...targets: string[]) => send("/sources", { kind: "blog", targets, enabled: true });
const saved = () => ctx.db.select().from(schema.sources).all();

it("finds the feed a blog's home page points to, and collects from it", async () => {
  pages["https://blog.test/@me"] = page(`<link rel="stylesheet" href="/a.css"><link href='/feed.xml?a=1&amp;b=2' title="Posts" type="application/rss+xml" rel="alternate"/><link rel="alternate" type="application/rss+xml" href="/comments.xml">`);
  pages["https://blog.test/feed.xml?a=1&b=2"] = feed;
  expect((await connect("https://blog.test/@me")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://blog.test/feed.xml?a=1&b=2"]);
  await send("/collect");
  expect(ctx.db.select().from(schema.candidates).all().map((c) => c.title)).toEqual(["First"]);
});

it("reads link tags written without quotes", async () => {
  pages["https://blog.test/"] = page("<link rel=alternate type=application/atom+xml href=/atom.xml>");
  pages["https://blog.test/atom.xml"] = feed;
  expect((await connect("https://blog.test")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://blog.test/atom.xml"]);
});

it.each([`title="I <3 code"`, `title='Dev > Blog'`, `title="set href=/wrong.xml here"`, `title = "a > b"`, `title=Bob's`])("reads a feed link with %s", async (title) => {
  pages["https://blog.test/me"] = page(`<link ${title} rel="alternate" type="application/rss+xml" href="/feed.xml">`);
  pages["https://blog.test/feed.xml"] = feed;
  expect((await connect("https://blog.test/me")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://blog.test/feed.xml"]);
});

it.each([
  ["a script that writes links", `<script>var css='<link rel=stylesheet href='+u;</script>`],
  ["a script that mentions a comment", `<script>var a="<!--";</script>`],
  ["a comment that mentions a script", `<!-- <script> -->`],
])("finds the feed after %s", async (_, before) => {
  pages["https://blog.test/me"] = page(`${before}<link data-note="set href=/wrong.xml here" rel="alternate" type="application/rss+xml" href="/feed.xml">`).replace("Hello", "it's");
  pages["https://blog.test/feed.xml"] = feed;
  expect((await connect("https://blog.test/me")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://blog.test/feed.xml"]);
});

it.each(["<", "<![CDATA["])("is not held up by a feed address full of %s", async (part) => {
  pages["https://blog.test/me"] = page(`<link rel="alternate" type="application/rss+xml" href="${part.repeat(200_000 / part.length)}">`);
  const started = performance.now();
  expect((await connect("https://blog.test/me")).status).toBe(400);
  expect(performance.now() - started).toBeLessThan(1000);
});

it.each([
  `<meta name="description" content="How to use the <script> tag">`,
  `<meta content='A <style> guide' name=description>`,
  "<title>The <script> tag</title>",
  "<title />",
  "<!-->",
  "<!--->",
])("finds the feed link after %s", async (before) => {
  pages["https://blog.test/me"] = page(`${before}<link rel="alternate" type="application/rss+xml" href="/feed.xml">`);
  pages["https://blog.test/feed.xml"] = feed;
  expect((await connect("https://blog.test/me")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://blog.test/feed.xml"]);
});

it("takes only the newest posts of a feed with far too many, so that one feed cannot hold up the server", async () => {
  const now = Date.now(), item = (n: number) => `<item><title>P${n}</title><link>https://blog.test/${n}</link><pubDate>${new Date(now - n * 60_000).toUTCString()}</pubDate></item>`;
  pages["https://blog.test/feed.xml"] = `<rss><channel>${Array.from({ length: 300 }, (_, i) => item(299 - i)).join("")}</channel></rss>`;
  await connect("https://blog.test/feed.xml");
  await send("/collect");
  const titles = ctx.db.select().from(schema.candidates).all().map((c) => c.title);
  expect(titles).toHaveLength(50);
  expect(titles).toEqual(expect.arrayContaining(["P0", "P49"]));
});

it("counts a post listed several times once, so that repeats do not push out other posts", async () => {
  const now = Date.now(), item = (n: number) => `<item><title>P${n}</title><link>https://blog.test/${n}</link><pubDate>${new Date(now - n * 60_000).toUTCString()}</pubDate></item>`;
  pages["https://blog.test/feed.xml"] = `<rss><channel>${[0, 1].map((n) => item(n).repeat(30)).join("")}${item(2)}</channel></rss>`;
  await connect("https://blog.test/feed.xml");
  await send("/collect");
  expect(ctx.db.select().from(schema.candidates).all().map((c) => c.title).sort()).toEqual(["P0", "P1", "P2"]);
});

it("skips commented-out, empty and dead feed links", async () => {
  const link = (href: string) => `<link rel="alternate" type="application/rss+xml" href="${href}">`;
  pages["https://blog.test/me"] = page(`<!-- ${link("/old.xml")} -->${link("")}${link("/gone.xml")}${link("/new.xml")}`);
  pages["https://blog.test/old.xml"] = pages["https://blog.test/new.xml"] = `<!-- <html> -->${feed}`;
  expect((await connect("https://blog.test/me")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://blog.test/new.xml"]);
});

it("does not connect the whole site's feed when a missing blog redirects to the front page", async () => {
  const front = new Response(page(`<link rel="alternate" type="application/rss+xml" href="/rss">`));
  Object.defineProperty(front, "url", { value: "https://blog.test/" });
  vi.stubGlobal("fetch", async (url: string) => url.endsWith("/@typo") ? front : new Response(feed));
  expect((await connect("https://blog.test/@typo")).status).toBe(400);
  expect(saved()).toEqual([]);
});

it("tries the usual feed addresses only for a site's front page", async () => {
  pages["https://blog.test/"] = page();
  pages["https://blog.test/rss"] = feed;
  expect((await connect("https://blog.test")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://blog.test/rss"]);
  // 하위 주소에서 첫 화면의 피드를 짐작하면 남의 글을 가져올 수 있다.
  pages["https://blog.test/@other"] = page();
  expect((await connect("https://blog.test/@other")).status).toBe(400);
  expect(saved()).toHaveLength(1);
});

it.each([
  ["https://m.blog.naver.com/some_one", "https://rss.blog.naver.com/some_one.xml"],
  ["https://m.blog.naver.com/some_one/224528389532", "https://rss.blog.naver.com/some_one.xml"],
  ["https://blog.naver.com/PostList.naver?blogId=some_one&from=postList", "https://rss.blog.naver.com/some_one.xml"],
  ["https://someone.tistory.com/m/12", "https://someone.tistory.com/rss"],
  ["https://someone.tistory.com/entry/hello", "https://someone.tistory.com/rss"],
])("knows the feed of %s, which its page does not point to", async (address, feedAddress) => {
  pages[address] = page();
  pages[feedAddress] = feed;
  expect((await connect(address)).status).toBe(200);
  expect(saved()[0].targets).toEqual([feedAddress]);
});

it("connects a Medium blog whose pages refuse to be read but whose feed is open", async () => {
  vi.stubGlobal("fetch", async (url: string) => url === "https://medium.com/feed/@me" ? new Response(feed) : new Response("no bots", { status: 403 }));
  expect((await connect("https://medium.com/@me/a-post-123")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://medium.com/feed/@me"]);
});

it("does not connect a blog that does not exist, or a service's own pages", async () => {
  pages["https://m.blog.naver.com/typo"] = page();
  pages["https://rss.blog.naver.com/typo.xml"] = `<rss version="2.0"><channel><title/><link/></channel></rss>`;
  expect((await connect("https://m.blog.naver.com/typo")).status).toBe(400);
  for (const address of ["https://m.blog.naver.com/Recommendation.naver", "https://www.tistory.com/category", "https://medium.com/tag/design", "https://medium.com/membership", "https://medium.com/u/12ab"]) {
    pages[address] = page();
    asked = [];
    expect((await connect(address)).status).toBe(400);
    expect(asked).toEqual([address]);
  }
  expect(saved()).toEqual([]);
});

it("puts the post's own address in the draft material, without what the feed added to count visits", async () => {
  const at = new Date().toUTCString(), item = (n: number, link: string) => `<item><title>P${n}</title><link>${link}</link><pubDate>${at}</pubDate></item>`;
  pages["https://blog.test/feed.xml"] = `<rss><channel>${item(1, "<![CDATA[https://blog.naver.com/me/1?fromRss=true&trackingCode=rss]]>")}${item(2, "https://medium.com/p/2?source=rss----26b42e---4")}${item(3, "https://blog.test/?p=3&amp;utm_source=rss&amp;utm_medium=rss")}${item(4, "https://blog.test/?source=book&amp;id=4")}</channel></rss>`;
  await connect("https://blog.test/feed.xml");
  await send("/collect");
  const links = () => ctx.db.select().from(schema.candidates).all().map((c) => c.evidence.repoUrl).sort();
  expect(links()).toEqual(["https://blog.naver.com/me/1", "https://blog.test/?p=3", "https://blog.test/?source=book&id=4", "https://medium.com/p/2"]);
  // 수집한 글을 가리는 주소는 그대로라 이미 모은 글이 다시 들어오지 않는다.
  expect(ctx.db.select().from(schema.signals).all().map((s) => s.ref)).toContain("blog:https://medium.com/p/2?source=rss----26b42e---4");
});

it("leaves the rest of a post address as the feed wrote it", () => {
  expect(shareableUrl("https://b.test/글?p&q=a%20b&amp;utm_source=rss#top")).toBe("https://b.test/글?p&q=a%20b#top");
  expect(shareableUrl("https://b.test/?source=rss-1")).toBe("https://b.test/");
  expect(shareableUrl("/relative?utm_source=rss")).toBe("/relative?utm_source=rss");
});

it("answers an address that is not a URL with guidance instead of a server error", async () => {
  expect((await connect("someone.tistory.com")).status).toBe(400);
});

it("keeps a feed address as entered", async () => {
  pages["https://blog.test/atom.xml"] = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>`;
  expect((await connect("https://blog.test/atom.xml")).status).toBe(200);
  expect(saved()[0].targets).toEqual(["https://blog.test/atom.xml"]);
  expect(asked).toEqual(["https://blog.test/atom.xml"]);
});

it("says what is wrong instead of connecting an address it cannot read posts from", async () => {
  pages["https://blog.test/about"] = page(`<link rel="alternate" type="application/rss+xml" href="/gone.xml">`);
  const noFeed = await connect("https://blog.test/about");
  expect(noFeed.status).toBe(400);
  expect((await noFeed.json()).error).toContain("RSS");
  const missing = await connect("https://blog.test/typo");
  expect(missing.status).toBe(400);
  expect((await missing.json()).error).toContain("404");
  expect(saved()).toEqual([]);
});

it.each([
  ["https://medium.com/@me", "https://medium.com/feed/@me"],
  ["https://medium.com/some-team/a-post-123", "https://medium.com/feed/some-team"],
  ["https://me.medium.com/about", "https://me.medium.com/feed"],
  ["https://blog.test/", "https://blog.test/feed"],
])("says where the feed usually is when %s refuses to be read", async (address, feedAddress) => {
  vi.stubGlobal("fetch", async () => new Response("no bots", { status: 403 }));
  const res = await connect(address);
  expect(res.status).toBe(400);
  const { error } = await res.json();
  expect(error).toContain("403");
  expect(error.split(/\s/)).toContain(feedAddress);
  expect(saved()).toEqual([]);
});

it("pauses and resumes a connected blog without reading it again", async () => {
  ctx.db.insert(schema.sources).values({ ownerId: "local", kind: "blog", targets: ["https://blog.test/down"], enabled: true }).run();
  const { id } = saved()[0];
  expect((await send("/sources", { id, kind: "blog", targets: ["https://blog.test/down"], enabled: false })).status).toBe(200);
  expect(asked).toEqual([]);
  expect(saved()[0].enabled).toBe(false);
});

it("reports a page saved as a blog before this check, instead of calling it up to date", async () => {
  ctx.db.insert(schema.sources).values({ ownerId: "local", kind: "blog", targets: ["https://blog.test/"], enabled: true }).run();
  pages["https://blog.test/"] = page();
  expect(Object.values(await (await send("/collect")).json())).toEqual([{ "https://blog.test/": -1 }]);
  expect(saved()[0].lastError).toBe("Blog feed unreadable");
});

it("starts a quiet blog with its latest post, once", async () => {
  const item = (title: string, days: number) => `<item><title>${title}</title><link>https://blog.test/${title}</link><pubDate>${new Date(Date.now() - days * 86400e3).toUTCString()}</pubDate></item>`;
  const titles = () => ctx.db.select().from(schema.candidates).all().map((c) => c.title);
  const publish = (...items: string[]) => { pages["https://blog.test/feed.xml"] = `<rss><channel>${items.join("")}</channel></rss>`; };
  publish(item("older", 200), item("latest", 45));
  await connect("https://blog.test/feed.xml");
  await send("/collect");
  expect(titles()).toEqual(["latest"]);
  // 이미 가져온 글이 있으면 30일 기준만 쓴다. 예전 글을 하나씩 거슬러 가져오지 않는다.
  publish(item("older", 200), item("backdated", 40), item("latest", 45));
  await send("/collect");
  expect(titles()).toEqual(["latest"]);
  publish(item("latest", 45), item("fresh", 1));
  await send("/collect");
  expect(titles().sort()).toEqual(["fresh", "latest"]);
});

it("starts each quiet blog on a shared host", async () => {
  const old = new Date(Date.now() - 60 * 86400e3).toUTCString();
  for (const name of ["a", "b"]) {
    pages[`https://blog.test/feed/${name}`] = `<rss><channel><item><title>${name}</title><link>https://blog.test/${name}/1</link><pubDate>${old}</pubDate></item></channel></rss>`;
    await connect(`https://blog.test/feed/${name}`);
    await send("/collect");
  }
  expect(ctx.db.select().from(schema.candidates).all().map((c) => c.title).sort()).toEqual(["a", "b"]);
});
