import { describe, expect, it } from "vitest";
import { parseFeed, POST_TEXT_MAX } from "./collect-blog.js";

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
  it("reads Atom whose tags carry a namespace prefix", () => {
    const xml = `<?xml version="1.0"?><!-- <b:feed> --><a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:title>Blog</a:title><a:entry><a:title type="html">A &lt;b&gt;1&lt;/b&gt;</a:title><a:link rel="alternate" href="https://x.dev/a"/><a:published>2026-09-16T00:00:00Z</a:published><a:summary>s</a:summary></a:entry></a:feed>`;
    expect(parseFeed(xml)).toEqual([{ title: "A 1", url: "https://x.dev/a", publishedAt: Date.parse("2026-09-16T00:00:00Z"), summary: "s" }]);
  });
  it("leaves an RSS feed alone when only an inner tag is called feed", () => {
    const xml = `<rss><channel><m:feed>x</m:feed><item><m:title>wrong</m:title><title>right</title><link>https://x.dev/a</link><pubDate>Mon, 15 Sep 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
    expect(parseFeed(xml)[0].title).toBe("right");
  });
  it("picks an Atom entry's own page over its other links, whatever the attribute order", () => {
    const xml = `<feed><entry><title>A</title><link rel="self" href="https://x.dev/a.xml"/><link href='https://x.dev/a?x=1&amp;y=2' rel='alternate'/><published>2026-09-16T00:00:00Z</published></entry></feed>`;
    expect(parseFeed(xml)[0].url).toBe("https://x.dev/a?x=1&amp;y=2");
  });
  describe("the article text", () => {
    const rss = (fields: string) => parseFeed(`<rss><item><title>t</title><link>https://b.test/1</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate>${fields}</item></rss>`)[0].summary;
    const atom = (fields: string) => parseFeed(`<feed><entry><title>t</title><link href="https://b.test/1"/><updated>2024-01-01T00:00:00Z</updated>${fields}</entry></feed>`)[0].summary;
    const full = "<content:encoded><![CDATA[<h2>왜 바꿨나</h2><p>큐가 하루 3번 <b>멈췄다</b>.</p><ul><li>원인은 잠금</li><li>기본값은 꺼짐</li></ul>]]></content:encoded>";
    const text = "왜 바꿨나\n\n큐가 하루 3번 멈췄다.\n\n원인은 잠금\n\n기본값은 꺼짐";
    it("reads the full article when the description is only a teaser or empty", () => {
      expect(rss(`<description>큐를 바꾼 이야기</description>${full}`)).toBe(text);
      expect(rss(`${full}<description></description>`)).toBe(text);
      expect(rss(`<description/>${full}`)).toBe(text);
      expect(atom(`<summary>짧은 소개</summary><content type="html">&lt;p&gt;첫 문단입니다.&lt;/p&gt;&lt;p&gt;둘째 문단입니다.&lt;/p&gt;</content>`)).toBe("첫 문단입니다.\n\n둘째 문단입니다.");
    });
    it("keeps the description when it says more, and leaves out the text when there is none", () => {
      expect(rss(`<description>긴 설명이 여기에 있습니다.</description><content:encoded><![CDATA[<img src="a.png">]]></content:encoded>`)).toBe("긴 설명이 여기에 있습니다.");
      expect(rss("<description></description>")).toBeUndefined();
    });
    it("does not split a sentence at a single line break", () => {
      expect(rss("<description><![CDATA[<p>Sync runs when the option<br>is enabled in settings.</p>]]></description>")).toBe("Sync runs when the option is enabled in settings.");
      expect(rss("<description><![CDATA[하나<br/> <br>둘]]></description>")).toBe("하나\n\n둘");
    });
    it("leaves out styles, scripts and pictures, and keeps code the article shows", () => {
      const css = `<style>${".a{color:red} @media only screen{}".repeat(300)}</style><script>var x = "default";</script>`;
      expect(rss(`<description>짧은 설명입니다.</description><content:encoded><![CDATA[${css}<p>본문은 이만큼 더 깁니다.</p>]]></content:encoded>`)).toBe("본문은 이만큼 더 깁니다.");
      expect(rss(`<description>&lt;STYLE&gt;.a{}&lt;/STYLE&gt;&lt;p&gt;글&lt;/p&gt;</description>`)).toBe("글");
      expect(rss("<description><![CDATA[<p>Use &lt;style&gt;a&lt;/style&gt; here</p>]]></description>")).toBe("Use <style>a</style> here");
      expect(atom(`<summary>소개</summary><content type="image/png">${"iVBORw0K".repeat(50)}</content>`)).toBe("소개");
    });
    it("cuts a long article between words, so that no number is cut in half", () => {
      const long = rss(`<description>${"1234567 ".repeat(2000)}</description>`)!;
      expect(long.length).toBeLessThanOrEqual(POST_TEXT_MAX);
      expect(long.length).toBeGreaterThan(POST_TEXT_MAX - 10);
      expect(long.split(" ").every((word) => word === "1234567")).toBe(true);
      expect(rss(`<description>${"가".repeat(9000)}</description>`)).toHaveLength(POST_TEXT_MAX);
    });
  });
  // 깨진 피드 하나가 서버 전체를 멈추지 않게 한다. 고치기 전에는 크기의 제곱으로 느려져 100KB에 몇 초가 걸렸다.
  it.each([
    ["title of <", `<item><title>${"<".repeat(100_000)}</title>`],
    ["unclosed CDATA", `<item><title>${"<![CDATA[".repeat(25_000)}</title>`],
    ["unclosed items", "<item>".repeat(100_000)],
    ["unclosed titles", `<item>${"<title>".repeat(40_000)}`],
    ["unclosed tags", `<item>${"<link ".repeat(20_000)}`],
    ["repeated attributes", `<item><title ${"type=".repeat(40_000)}>t</title><link href="https://b.test/1"/><updated>2024-01-01T00:00:00Z</updated><summary ${"type=".repeat(40_000)}>x</summary>`],
    ["unclosed styles", `<item><title>t</title><link>https://b.test/1</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description><![CDATA[${"<style>".repeat(40_000)}]]></description>`],
    ["unclosed drawings", `<item><title>t</title><link>https://b.test/1</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>${"&lt;svg &lt;".repeat(20_000)}</description>`],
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

  describe("text", () => {
    const read = (title: string, description = "", link = "https://b.test/1") => parseFeed(`<rss><item><title>${title}</title><link>${link}</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>${description}</description></item></rss>`)[0];

    it.each([
      ["It&#8217;s &#038; done", "It\u2019s & done"],
      ["<![CDATA[It&#8217;s &#x26; done]]>", "It\u2019s & done"],
      ["Tom &amp; Jerry&amp;#8217;s", "Tom & Jerry\u2019s"],
      ["a&nbsp;b &ndash; &ldquo;c&rdquo;&hellip;", "a b \u2013 \u201cc\u201d\u2026"],
      ["The &lt;script&gt; tag", "The <script> tag"],
      ["&#0; &#xD800; &#x110000; &unknown; R&D", "&#0; &#xD800; &#x110000; &unknown; R&D"],
    ])("reads the title %s", (raw, title) => expect(read(raw).title).toBe(title));

    it("removes tags from a description whose HTML is escaped, but keeps code written about in HTML", () => {
      expect(read("t", "&lt;p&gt;It&amp;#8217;s &lt;a href=\"/x\"&gt;here&lt;/a&gt;&lt;/p&gt;").summary).toBe("It\u2019s here");
      expect(read("t", "<![CDATA[<p>Use &lt;div&gt;</p>]]>").summary).toBe("Use <div>");
    });

    it.each([
      ["<![CDATA[How to center a &lt;div&gt; with Vec&lt;String&gt; [&#8230;]]]>", "How to center a <div> with Vec<String> [\u2026]"],
      ["<![CDATA[Runs when a &lt; b and it is cold, but c &gt; d wins]]>", "Runs when a < b and it is cold, but c > d wins"],
      ["&lt;p&gt;Use &lt;code&gt;&amp;lt;div&amp;gt;&lt;/code&gt; and Vec&amp;lt;T&amp;gt; now&lt;/p&gt;", "Use <div> and Vec<T> now"],
      ["&lt;p&gt;if x &amp;lt;= 3 then map k -&amp;gt; v&lt;/p&gt;", "if x <= 3 then map k -> v"],
      ["when a &lt; b and c &gt; d, Vec&lt;T&gt; wins", "when a < b and c > d, Vec<T> wins"],
      ["&lt;my-widget a=\"1\"&gt;&lt;/my-widget&gt;&lt;br/&gt;done", "done"],
      ["<div>Use &lt;p&gt; here</div>", "Use <p> here"],
      ["&lt;p&gt;Hi &lt;math xmlns=\"m\"&gt;&lt;mi&gt;x&lt;/mi&gt;&lt;mo&gt;=&lt;/mo&gt;&lt;mn&gt;1&lt;/mn&gt;&lt;/math&gt; and Vec&lt;T&gt;&lt;/p&gt;", "Hi x = 1 and Vec<T>"],
      ["&lt;p&gt;Hi&lt;/p&gt;&lt;svg&gt;&lt;g&gt;&lt;circle cx=\"1\"/&gt;&lt;/g&gt;&lt;/svg&gt;&lt;p&gt;end&lt;/p&gt;", "Hi\n\nend"],
      ["&lt;!DOCTYPE html&gt;&lt;meta charset=\"utf-8\"&gt;&lt;o:p&gt;Pasted&lt;/o:p&gt;", "Pasted"],
      ["<![CDATA[<p>Intro</p><!-- if (a[b[0]]]]><![CDATA[> 1) hidden --><p>End</p>]]>", "Intro\n\nEnd"],
      ["<![CDATA[a &am]]><![CDATA[p; b]]>", "a & b"],
    ])("keeps code and comparisons in the description %s", (raw, text) => expect(read("t", raw).summary).toBe(text));

    it("takes an Atom summary as plain text unless it says it is HTML", () => {
      const summary = (attrs: string, body: string) => parseFeed(`<feed><entry><title>t</title><link href="https://b.test/1"/><updated>2024-01-01T00:00:00Z</updated><summary${attrs}>${body}</summary></entry></feed>`)[0].summary;
      expect(summary(` type="text"`, "The &lt;p&gt; tag")).toBe("The <p> tag");
      expect(summary("", "The &lt;p&gt; tag")).toBe("The <p> tag");
      expect(summary(` type="html"`, "&lt;p&gt;Hi&lt;/p&gt;")).toBe("Hi");
      expect(summary(` type="text" xml:base="https://b.test/type=html"`, "The &lt;p&gt; tag")).toBe("The <p> tag");
    });

    it("reads an Atom title as HTML only when it says so", () => {
      const title = (attrs: string, body: string) => parseFeed(`<feed><entry><title${attrs}>${body}</title><link href="https://b.test/1"/><updated>2024-01-01T00:00:00Z</updated></entry></feed>`)[0].title;
      expect(title(` type="html"`, "&lt;b&gt;Q&amp;amp;A&lt;/b&gt; on &amp;lt;div&amp;gt;")).toBe("Q&A on <div>");
      expect(title("", "The &lt;b&gt; tag")).toBe("The <b> tag");
    });

    it.each([
      ["What does &amp;nbsp; do in HTML?", "What does &nbsp; do in HTML?"],
      ["It&#146;s &#133;", "It\u2019s \u2026"],
    ])("reads the title %s", (raw, title) => expect(read(raw).title).toBe(title));

    it("reads an address with a comment in it as before", () => {
      expect(read("t", "", "<!-- <b>permalink</b> --> https://b.test/1").url).toBe("<!-- permalink --> https://b.test/1");
    });

    it("removes comments whatever quotes they contain", () => {
      expect(read("t", `<![CDATA[<!-- a="b --> hello <b x="1">w</b>]]>`).summary).toBe("hello w");
    });

    it("keeps addresses as they were, so that known posts are not collected twice", () => {
      expect(read("t", "", "https://b.test/?a=1&#038;b=2").url).toBe("https://b.test/?a=1&#038;b=2");
    });
  });
});
