// @vitest-environment jsdom
import { Hono } from "hono";
import { expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { seoRoutes } from "./seo.js";

// 머리말에 글자가 새면 파서가 거기서 <body>를 열어, 뒤의 canonical·공유 이미지가 본문으로 밀리고 화면 맨 위에 글자가 보인다.
it.each(["en-US", "ko-KR"])("keeps every head tag of the real page in <head> for %s", (lang) => {
  const page = seoRoutes(new Hono(), loadConfig({ SOMUN_TOKEN: "t", WEB_DIST: "src/web", SOMUN_PUBLIC_URL: "https://somun.test" }));
  for (const [path, tags] of [["/", ['link[rel="canonical"]', 'meta[property="og:image"]']], ["/settings", ['meta[name="robots"]']]] as const) {
    const doc = new DOMParser().parseFromString(page(path, lang)!.body, "text/html");
    for (const tag of [...tags, 'meta[property="og:title"]', 'link[rel="icon"]']) expect(doc.head.querySelector(tag), `${path} ${tag}`).not.toBeNull();
    expect(doc.body.querySelectorAll("meta, link")).toHaveLength(0);
    expect(doc.body.firstChild?.textContent?.trim()).toBe("");
    expect(doc.head.querySelector('meta[property="og:locale"]')?.getAttribute("content")).toBe(lang === "en-US" ? "en_US" : "ko_KR");
  }
});
