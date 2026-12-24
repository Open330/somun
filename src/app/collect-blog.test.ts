import { describe, expect, it } from "vitest";
import { parseFeed } from "./collect-blog.js";

describe("parseFeed", () => {
  it("reads RSS 2.0", () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>b</title><item><title><![CDATA[Hello & world]]></title><link>https://x.dev/p/1</link><pubDate>Mon, 15 Sep 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>First <b>post</b></p>]]></description></item></channel></rss>`;
    const [i] = parseFeed(xml);
    expect(i.title).toBe("Hello & world");
    expect(i.url).toBe("https://x.dev/p/1");
    expect(i.summary).toBe("First post");
    expect(new Date(i.publishedAt).toISOString()).toBe("2026-09-15T10:00:00.000Z");
  });
  it("reads Atom", () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>A</title><link rel="alternate" href="https://x.dev/a"/><published>2026-09-16T00:00:00Z</published><summary>s</summary></entry></feed>`;
    const [i] = parseFeed(xml);
    expect(i.url).toBe("https://x.dev/a");
    expect(i.summary).toBe("s");
  });
  it("picks an Atom entry's own page over its other links, whatever the attribute order", () => {
    const xml = `<feed><entry><title>A</title><link rel="self" href="https://x.dev/a.xml"/><link href='https://x.dev/a?x=1&amp;y=2' rel='alternate'/><published>2026-09-16T00:00:00Z</published></entry></feed>`;
    expect(parseFeed(xml)[0].url).toBe("https://x.dev/a?x=1&amp;y=2");
  });
  // 깨진 피드 하나가 서버 전체를 멈추지 않게 한다. 고치기 전에는 크기의 제곱으로 느려져 100KB에 몇 초가 걸렸다.
  it.each([
    ["title of <", `<item><title>${"<".repeat(100_000)}</title>`],
    ["unclosed CDATA", `<item><title>${"<![CDATA[".repeat(25_000)}</title>`],
    ["unclosed items", "<item>".repeat(100_000)],
    ["unclosed titles", `<item>${"<title>".repeat(40_000)}`],
    ["unclosed tags", `<item>${"<link ".repeat(20_000)}`],
  ])("reads a broken feed in time: %s", (_, body) => {
    const started = performance.now();
    parseFeed(`<rss><channel>${body}</item></channel></rss>`);
    parseFeed(`<feed>${body.replaceAll("item>", "entry>")}</entry></feed>`);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("removes a tag whose quoted attribute contains < or >, and keeps a bare <", () => {
    const text = (d: string) => parseFeed(`<rss><item><title>t</title><link>https://b.test/1</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description><![CDATA[${d}]]></description></item></rss>`)[0]?.summary;
    expect(text(`<img alt="a<b" src="x">hello`)).toBe("hello");
    expect(text(`<img alt="a > b" src="x">hello`)).toBe("hello");
    expect(text("if a < b then <b>stop</b>")).toBe("if a < b then stop");
  });
});
