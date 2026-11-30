import { describe, expect, it } from "vitest";
import { lintDraft } from "./lint.js";
import { parseRetitle, retitleChecks, retitlePrompt, type RetitleBrief } from "./retitle.js";

const brief: RetitleBrief = { currentTitle: "카카오톡 대화 분석 서비스를 하루 만에 배포한 이야기", currentDescription: "톡까를 하루 만에 만들어 배포했습니다.", queries: [{ query: "카톡 대화 분석 프롬프트", impressions: 87, position: 9.1 }], frontTerms: ["카톡 대화 분석", "카카오톡 대화 분석"], avoid: ["브랜든"], targetChars: 40 };
const good = [
  "카톡 대화 분석 서비스 톡까를 하루 만에 만들어 배포한 과정 — '카톡 대화 분석' 검색어와 글의 개발기 부분에 맞춥니다.",
  "카카오톡 대화 분석을 AI로 해 보고 배운 것, 톡까 개발기 — '카카오톡 대화 분석' 검색어와 글의 결론 부분에 맞춥니다.",
  "카톡 대화 분석 프롬프트보다 어려웠던 것, 톡까를 만들며 — '카톡 대화 분석 프롬프트' 검색어와 글의 문제의식에 맞춥니다.",
].join("\n");
const rule = (name: string, body: string, b = brief) => retitleChecks(body, b).find((r) => r.rule === name);

describe("blog retitle", () => {
  it("parses one candidate per line", () => {
    expect(parseRetitle(good).candidates).toHaveLength(3);
    expect(parseRetitle("1. \"제목\" — 근거").candidates[0]).toEqual({ title: "제목", reason: "근거" });
    expect(parseRetitle("3.14초 만에 열리는 페이지 — 근거").candidates[0]?.title).toBe("3.14초 만에 열리는 페이지");
  });
  it("passes a well-formed list", () => {
    expect(retitleChecks(good, brief).filter((r) => !r.ok)).toEqual([]);
  });
  it("flags the shape, length, front term, avoid list and repeats", () => {
    expect(rule("retitle_format", good.split("\n").slice(0, 2).join("\n"))?.ok).toBe(false);
    expect(rule("retitle_format", `${good}\n설명 줄`)?.ok).toBe(false);
    expect(rule("retitle_length", good.replace("카톡 대화 분석 서비스 톡까를 하루 만에 만들어 배포한 과정", "카톡 대화 분석"))?.ok).toBe(false);
    expect(rule("retitle_front_term", good.replace("카톡 대화 분석 서비스 톡까를", "하루 만에 만든 톡까라는 카톡 대화 분석 서비스를"))?.ok).toBe(false);
    expect(rule("retitle_avoid", good.replace("과정 —", "과정, 브랜든 —"))?.ok).toBe(false);
    expect(rule("retitle_duplicate", `${brief.currentTitle} — 지금 제목\n${good}`)?.ok).toBe(false);
  });
  it("counts the front window from the first character, exclusive", () => {
    const b = { ...brief, frontTerms: ["Node"], targetChars: 30 };
    const line = (title: string) => `${title} — 근거`;
    expect(rule("retitle_front_term", line("12345678901 Node request handling"), b)?.ok).toBe(false);
    expect(rule("retitle_front_term", line("1234567890 Node request handling"), b)?.ok).toBe(true);
    expect(rule("retitle_front_term", line("Request      Node debugging notes"), b)?.ok).toBe(false);
  });
  it("grounds title numbers in the post only; reasons may cite queries", async () => {
    const { draftLintFacts } = await import("./lint.js");
    const c = { title: "Node 24개 요청 처리", type: "blog", evidence: { repo: "blog:x.dev", repoUrl: "https://x.dev/p/", description: "Node 24개 요청 처리", readmeForChecks: "Node 서버에서 요청을 처리한 글입니다.", retitle: { ...brief, currentTitle: "Node 24개 요청 처리", queries: [{ query: "Node 22 요청" }], frontTerms: [], targetChars: 20 } } };
    const facts = { ...draftLintFacts(c, undefined, "retitle"), language: "ko" };
    const numbers = (body: string) => lintDraft("blog", "", body, [], facts).find((r) => r.rule === "numbers_need_review");
    expect(numbers("Node 서버 요청 24개를 처리한 기록 — 검색어에 맞춥니다.\nNode 요청 처리 기록과 배운 것 — 글 전체\nNode 서버에서 요청을 다룬 글 — 글 전체")?.ok).toBe(false);
    expect(numbers("Node 서버 요청을 처리한 기록입니다 — 'Node 22 요청' 검색어\nNode 요청 처리 기록과 배운 것 — 글 전체\nNode 서버에서 요청을 다룬 글 — 글 전체")?.ok).toBe(true);
    // 형식이 틀린 줄(근거 없음)도 줄 전체를 대조한다.
    expect(numbers("Node 요청 99개를 처리한 기록\nNode 요청 처리 기록과 배운 것 — 글 전체\nNode 서버에서 요청을 다룬 글 — 글 전체")?.ok).toBe(false);
    // 검색어에만 있는 수치는 제목 근거가 아니다.
    expect(numbers("Node 22 요청을 처리한 기록입니다 — 'Node 22 요청' 검색어\nNode 요청 처리 기록과 배운 것 — 글 전체\nNode 서버에서 요청을 다룬 글 — 글 전체")?.ok).toBe(false);
  });
  it("skips the front-term check when no terms were requested", () => {
    expect(rule("retitle_front_term", good, { ...brief, frontTerms: [] })).toBeUndefined();
  });
  it("replaces the outline rule for blog drafts with the retitle purpose only", () => {
    const facts = { purpose: "retitle" as const, language: "ko", retitle: brief, sourceText: "톡까 카톡 대화 분석 하루 만에 배포 AI 프롬프트" };
    const results = lintDraft("blog", "", good, [], facts);
    expect(results.find((r) => r.rule === "outline_structure")).toBeUndefined();
    expect(results.filter((r) => !r.ok).map((r) => r.rule)).toEqual([]);
    expect(lintDraft("blog", "제목", good, [], { language: "ko" }).find((r) => r.rule === "outline_structure")?.ok).toBe(false);
  });
  it("gives the model the post, the queries and the explicit limits, but not as title material for numbers", () => {
    const p = retitlePrompt({ title: "t", type: "blog", evidence: { repo: "blog:jiun.dev", repoUrl: "https://jiun.dev/posts/tokka-kakaotalk-analysis/", readmeForChecks: "# 톡까\n본문", retitle: brief } }, "ko");
    expect(p.draftPurpose).toBe("retitle");
    expect(p.user).toContain("카톡 대화 분석 프롬프트");
    expect(p.user).toContain("never put them in a title");
    expect(p.user).toContain("- 브랜든");
    expect(p.user).toContain("30-50 characters");
    expect(p.user).toContain("# 톡까\n본문");
    expect(p.user).toContain("which search query it serves");
    // 금지어가 든 검색어는 주지 않는다. 남는 검색어가 없으면 근거에 검색어를 요구하지 않는다.
    const banned = retitlePrompt({ title: "t", type: "blog", evidence: { repo: "blog:jiun.dev", repoUrl: "https://jiun.dev/p/", readmeForChecks: "본문", retitle: { ...brief, queries: [{ query: "브랜든 카톡 분석" }] } } }, "ko");
    expect(banned.user).not.toContain("브랜든 카톡 분석");
    expect(banned.user).toContain("which part of the post supports the title");
    const none = retitlePrompt({ title: "t", type: "blog", evidence: { repo: "blog:jiun.dev", repoUrl: "https://jiun.dev/p/", readmeForChecks: "본문", retitle: { ...brief, queries: [] } } }, "ko");
    expect(none.user).not.toContain("search query");
    expect(none.user).toContain("which part of the post supports the title");
  });
});
