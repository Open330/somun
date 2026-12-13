import { describe, expect, it } from "vitest";
import { trackLinks, trackLinksWithin } from "./links.js";
import { postLength } from "./post-length.js";

describe("trackLinks", () => {
  const homepage = "https://somun.jiun.dev";

  it("tags links to the project's homepage with the channel", () => {
    expect(trackLinks("Try it: https://somun.jiun.dev/.", { channel: "x", homepage }))
      .toBe("Try it: https://somun.jiun.dev/?utm_source=x&utm_medium=social&utm_campaign=somun.");
    expect(trackLinks("https://www.somun.jiun.dev/docs?a=1", { channel: "linkedin", homepage: "https://www.somun.jiun.dev" }))
      .toBe("https://www.somun.jiun.dev/docs?a=1&utm_source=linkedin&utm_medium=social&utm_campaign=somun");
  });

  it("stops at Korean particles glued to a link", () => {
    expect(trackLinks("https://somun.jiun.dev/에서 써 보세요", { channel: "x", homepage }))
      .toBe("https://somun.jiun.dev/?utm_source=x&utm_medium=social&utm_campaign=somun에서 써 보세요");
  });

  it("leaves GitHub, other hosts, and already-tagged links alone", () => {
    const text = "https://github.com/Open330/somun https://example.com https://somun.jiun.dev/?utm_source=mine";
    expect(trackLinks(text, { channel: "x", homepage })).toBe(text);
  });

  it("adds a campaign token only to App Store links that already carry a provider token", () => {
    expect(trackLinks("https://apps.apple.com/app/apple-store/id1?pt=123&mt=8", { channel: "threads" }))
      .toBe("https://apps.apple.com/app/apple-store/id1?pt=123&mt=8&ct=somun-threads");
    const plain = "https://apps.apple.com/app/id1";
    expect(trackLinks(plain, { channel: "x" })).toBe(plain);
  });

  it("does not touch community channels", () => {
    const text = "https://somun.jiun.dev/";
    expect(trackLinks(text, { channel: "show_hn", homepage })).toBe(text);
    expect(trackLinks(text, { channel: "show_gn", homepage })).toBe(text);
  });
});

describe("trackLinksWithin: the copied text stays within the length the checks measured", () => {
  const home = "https://tool.example.com";
  const at = (channel: "x" | "linkedin", link: string, max: number) => `${"a".repeat(max - postLength(channel, `\n${link}`))}\n${link}`;
  it("keeps tracking when the channel counts every link alike (X)", () => {
    const body = at("x", home, 280);
    const out = trackLinksWithin(body, { channel: "x", homepage: home, maxChars: 280 });
    expect(out).toContain("utm_source=x");
    expect(postLength("x", out)).toBe(280);
  });
  it("sends the checked text when tracking would overflow", () => {
    for (const [channel, link, max] of [["linkedin", home, 3000], ["linkedin", `${home}/a, ${home}/b`, 3000], ["x", "https://tool.invalid", 280]] as const) {
      const body = at(channel, link, max);
      expect(postLength(channel, body)).toBe(max);
      const homepage = link.includes("invalid") ? "https://tool.invalid" : home;
      expect(postLength(channel, trackLinks(body, { channel, homepage }))).toBeGreaterThan(max);
      expect(trackLinksWithin(body, { channel, homepage, maxChars: max })).toBe(body);
    }
  });
  it("tracks below the limit and when there is no limit", () => {
    expect(trackLinksWithin(`Short.\n${home}`, { channel: "linkedin", homepage: home, maxChars: 3000 })).toContain("utm_source=linkedin");
    expect(trackLinksWithin(`${"a".repeat(5000)}\n${home}`, { channel: "linkedin", homepage: home, maxChars: null })).toContain("utm_source=linkedin");
  });
});
