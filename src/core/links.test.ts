import { describe, expect, it } from "vitest";
import { linkAndTagsApart, linkOnOwnLine, trackLinks, trackLinksWithin } from "./links.js";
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

describe("tracking link destinations", () => {
  const homepage = "https://example.test";

  it.each(["/x(y)z", "/x)y", "/x'y", "/x\\y"])("leaves an ambiguous path %s intact", (path) => {
    const url = homepage + path;
    const body = "x\n" + url;
    const output = trackLinksWithin(body, { channel: "x", homepage, maxChars: 280 });
    expect(new URL(output.split("\n")[1]).pathname).toBe(new URL(url).pathname);
    expect(output).toBe(body);
  });

  it("retains normal tracking and Korean suffix and punctuation handling", () => {
    const url = homepage + "/x?a=1";
    const tracked = trackLinks(url, { channel: "x", homepage });
    const parsed = new URL(tracked);
    expect(parsed.searchParams.get("utm_source")).toBe("x");
    for (const key of ["utm_source", "utm_medium", "utm_campaign"]) parsed.searchParams.delete(key);
    expect(parsed.href).toBe(new URL(url).href);
    expect(trackLinks("(" + url + ").", { channel: "x", homepage })).toBe("(" + tracked + ").");
    expect(trackLinks(url + "에서 x.", { channel: "x", homepage })).toBe(tracked + "에서 x.");
  });

  it("retains the destination of a tracked App Store link", () => {
    const original = "https://apps.apple.com/app/id123?pt=456";
    const tracked = new URL(trackLinks(original, { channel: "threads" }));
    expect(tracked.searchParams.get("ct")).toBe("somun-threads");
    tracked.searchParams.delete("ct");
    expect(tracked.href).toBe(original);
  });
});

describe("linkOnOwnLine", () => {
  const url = "https://blog.example/posts/image-cache";
  it("moves a link written after the last sentence to its own paragraph", () => {
    expect(linkOnOwnLine(`원격 캐시를 끄고 배포를 줄였습니다. 빌드 기기가 한 대일 때만 통합니다. ${url}`)).toBe(`원격 캐시를 끄고 배포를 줄였습니다. 빌드 기기가 한 대일 때만 통합니다.\n\n${url}`);
    expect(linkOnOwnLine(`Failed webhooks are retried twice instead of ten times ${url}\n`)).toBe(`Failed webhooks are retried twice instead of ten times\n\n${url}`);
  });
  it("moves the whole sentence when the link belongs to it", () => {
    const text = "Failed webhooks are retried twice.";
    for (const tail of [`Read the full story at ${url}.`, `Check out ${url}`, `자세한 과정은 ${url}`, `hookline ${url}`]) expect(linkOnOwnLine(`${text} ${tail}`)).toBe(`${text}\n\n${tail}`);
    expect(linkOnOwnLine(`Failed webhooks are now retried twice, as described at ${url}.`)).toBe(`Failed webhooks are now retried twice, as described at ${url}.`);
  });
  it.each([
    `원격 캐시를 끄고 배포를 줄였습니다.\n\n${url}`,
    `원격 캐시를 끄고 배포를 줄인 과정을 적었습니다. 원문: ${url}`,
    `배포를 줄인 과정\n- 자세한 측정값과 설정은 여기에 있습니다 ${url}`,
    `원격 캐시를 끈 이유(${url})를 적었습니다.`,
    `원격 캐시를 끄고 배포를 줄인 과정입니다 https://a.example 그리고 ${url}`,
    "링크가 없는 글입니다.",
  ])("leaves %s", (body) => expect(linkOnOwnLine(body)).toBe(body));
});

describe("linkAndTagsApart", () => {
  const url = "https://github.com/syn/tool", text = "tool에서 장보기 목록을 CSV 파일로 내보낼 수 있습니다.";
  it("puts the link and the hashtags after it in their own paragraphs", () => {
    expect(linkAndTagsApart(`${text} ${url}`)).toBe(`${text}\n\n${url}`);
    expect(linkAndTagsApart(`${text} ${url} #tool #TypeScript\n`)).toBe(`${text}\n\n${url}\n\n#tool #TypeScript`);
    expect(linkAndTagsApart(`${text} ${url}#usage #tool`)).toBe(`${text}\n\n${url}#usage\n\n#tool`);
    expect(linkAndTagsApart(`${text}\n\n${url} #tool`)).toBe(`${text}\n\n${url}\n\n#tool`);
  });
  it("gives a last sentence with the link inside its own paragraph", () => {
    for (const tail of [`Check ${url} for details.`, `자세한 내용은 ${url} 에서 확인할 수 있습니다.`, `Check out the project at ${url}.`]) expect(linkAndTagsApart(`${text} ${tail}`)).toBe(`${text}\n\n${tail}`);
    expect(linkAndTagsApart(`${text} Check out ${url} #tool`)).toBe(`${text}\n\nCheck out ${url}\n\n#tool`);
  });
  it.each([`${text}\n\n${url}\n\n#tool`, `${text}\n\n${url}`, `자세한 내용은 ${url} 에서 확인할 수 있습니다.`, `Compare ${url} with https://a.dev #tool`, text, "", `${"문단입니다.\n\n".repeat(6)}${text} ${url}`])("leaves %j", (body) => expect(linkAndTagsApart(body)).toBe(body));
});
