import { describe, expect, it } from "vitest";
import { channelSpec, draftChannelSpec, submittedTitle } from "./channels.js";
import { lintDraft } from "./lint.js";
import { approvedOneLiner, draftPrompt, showGnOpening } from "./prompts.js";
import { readDraft } from "../app/draft-repair.js";

// 58-oss-intro-drafts.md 기준(2026-11-29): GeekNews Show 게시판이 "Show GN:"을 붙이고, 소개 첫 문단은 승인 문장, 그다음 가입 없이 써 보는 경로.
const approved = "Haejo는 Claude와 Codex가 Mac과 브라우저 앱을 대신 쓰게 해 줍니다. 앱을 열고 클릭하고 입력한 뒤 결과까지 확인합니다.";
const profile = { what: "", audience: "", claims: [], stage: "stable" as const, limitations: [], naming: "Haejo", avoid: [], oneLinerKo: approved, oneLinerEn: "Haejo lets Claude and Codex use your Mac apps." };
const facts = { language: "ko", purpose: "introduction" as const, publicName: "Haejo", repo: "Open330/haejo", oneLiners: { ko: approved } };
const rule = (name: string, title: string | undefined, body: string, f: Parameters<typeof lintDraft>[4] = facts) => lintDraft("show_gn", title, body, [], f).find((r) => r.rule === name);

describe("Show GN title", () => {
  it("drops the prefix the board adds, only for Show GN", () => {
    expect(submittedTitle("show_gn", "Show GN: Haejo - Mac 앱을 대신 다루는 도구")).toBe("Haejo - Mac 앱을 대신 다루는 도구");
    expect(submittedTitle("show_gn", " show gn： Haejo - 도구")).toBe("Haejo - 도구");
    expect(submittedTitle("show_hn", "Show HN: Haejo – tool")).toBe("Show HN: Haejo – tool");
    expect(readDraft("show_gn", { title: "Show GN: Haejo - 도구", body: "본문" }).title).toBe("Haejo - 도구");
  });
  it("asks for '<name> - <description>' without the prefix", () => {
    expect(rule("title_format", "Haejo - Mac 앱을 대신 다루는 도구", approved)?.ok).toBe(true);
    expect(rule("title_format", "Haejo – Mac 앱을 대신 다루는 도구", approved)?.ok).toBe(true);
    expect(rule("title_format", "Show GN: Haejo - Mac 앱을 대신 다루는 도구", approved)?.ok).toBe(false);
    expect(rule("title_format", "Mac 앱을 대신 다루는 Haejo", approved)?.ok).toBe(false);
    expect(rule("title_format", "Haejo: Mac 앱 자동화", approved)?.ok).toBe(false);
  });
  it("no longer tells the model to write the prefix", () => {
    expect(channelSpec("show_gn").rules).not.toMatch(/Title: 'Show GN:/);
    expect(draftChannelSpec(channelSpec("show_gn"), "introduction").rules).toContain("without a 'Show GN:' prefix");
  });
});

describe("Show GN first introduction", () => {
  const body = `${approved}\n\n릴리스 페이지의 DMG를 받아 Haejo.app을 응용 프로그램 폴더로 옮기면 됩니다.\n\nhttps://open330.github.io/haejo/`;
  it("keeps the approved line as the first paragraph and allows the try-it paragraph after it", () => {
    expect(rule("approved_oneliner_changed", "Haejo - 도구", body)?.ok).toBe(true);
    expect(rule("approved_oneliner_changed", "Haejo - 도구", body.replace("대신 쓰게 해 줍니다", "자동화합니다"))?.ok).toBe(false);
    expect(rule("approved_oneliner_changed", "Haejo - 도구", `Mac 사용자를 위한 도구입니다. ${body}`)?.ok).toBe(false);
    // 편집 지시가 있으면 사람이 고르는 것이므로 강제하지 않는다. 업데이트 글에도 적용하지 않는다.
    expect(rule("approved_oneliner_changed", "Haejo - 도구", "다른 글", { ...facts, editorInstruction: "짧게" })).toBeUndefined();
    expect(rule("approved_oneliner_changed", "Haejo - 도구", "다른 글", { ...facts, purpose: "update" })).toBeUndefined();
  });
  it("does not demand a change-list section from an introduction, but still does from an update", () => {
    expect(rule("sections", "Haejo - 도구", body)?.ok).toBe(true);
    expect(rule("sections", "Haejo - 도구", body, { ...facts, purpose: "update", limitations: [] })?.ok).toBe(false);
  });
  it("puts the approved line first and the try-it path next in the prompt", () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo", homepage: "https://open330.github.io/haejo/", readmeForChecks: "# Haejo\nDownload the DMG from Releases.", readmeTruncated: false } };
    const built = draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    expect(user).toContain(approved);
    expect(user).toContain("entire first paragraph");
    expect(user).toContain("without signing up");
    expect(user).not.toContain("무엇이 달라졌나");
  });
});

describe("approved line per channel", () => {
  it("tells Threads the line is the whole body, with the link in the reply", () => {
    expect(approvedOneLiner(profile, "ko", "alone")).toContain("nothing else; the link goes in the first reply");
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo", homepage: "https://open330.github.io/haejo/" } };
    expect(draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile }).user).toContain("overrides the sentence and paragraph guide");
    expect(draftPrompt(c, "x", "ko", [], undefined, { introduction: true, profile }).user).toContain("followed by the link line");
  });
});

describe("approved line and the channel register", () => {
  const threads = { ...facts, publicName: "Haejo" };
  const lintThreads = (body: string) => lintDraft("threads", undefined, body, [], threads, "ko");
  it("does not ask Threads to rewrite the approved line into 해요체", () => {
    expect(lintThreads(approved).filter((r) => !r.ok).map((r) => r.rule)).not.toContain("register_mismatch");
    // 승인 문장을 고쳐 쓴 글에도 해요체를 요구하지 않는다. 고칠 것은 승인 문장으로 되돌리는 것 하나다.
    const reworded = approved.replace("확인합니다", "확인해요");
    const failed = lintThreads(reworded).filter((r) => !r.ok).map((r) => r.rule);
    expect(failed).toContain("approved_oneliner_changed");
    expect(failed).not.toContain("register_mismatch");
  });
  it("still checks the register of Threads posts without an approved line", () => {
    expect(lintDraft("threads", undefined, "Haejo는 Mac 앱을 대신 다룹니다.", [], { ...threads, oneLiners: undefined }, "ko").find((r) => r.rule === "register_mismatch")?.ok).toBe(false);
  });
  it("keeps the approved line as its own Show GN paragraph", () => {
    expect(rule("approved_oneliner_changed", "Haejo - 도구", `${approved} 릴리스 페이지에서 DMG를 받습니다.\nhttps://open330.github.io/haejo/`)?.ok).toBe(false);
    expect(rule("approved_oneliner_changed", "Haejo - 도구", `${approved}\n\n릴리스 페이지에서 DMG를 받습니다.`)?.ok).toBe(true);
    expect(rule("approved_oneliner_changed", "Haejo - 도구", approved)?.ok).toBe(true);
  });
  it("tells the Korean X/Threads writer to keep the approved endings", () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    expect(user).toContain("승인한 한 줄 소개의 종결어미를 그대로");
    expect(user).not.toContain("이 채널의 문체: 해요체");
    expect(draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: "" } }).user).toContain("이 채널의 문체: 해요체");
  });
});

describe("the 해요체 ending pass leaves the approved line alone", () => {
  it("converts endings after the approved line but not inside it", async () => {
    const { prepareIntroduction } = await import("./introduction-edit.js");
    const options = { channel: "threads", language: "ko", purpose: "introduction", tone: "편안한 대화체, 한국어는 해요체. 과장 없이" };
    expect(prepareIntroduction(approved, options)).not.toBe(approved);
    expect(prepareIntroduction(approved, { ...options, approved })).toBe(approved);
    expect(prepareIntroduction(`${approved} 기록이 저장됩니다.`, { ...options, approved })).toBe(`${approved} 기록이 저장돼요.`);
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    expect(draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile }).approvedLine).toBe(approved);
    expect(draftPrompt(c, "x", "en", [], undefined, { introduction: true, profile }).approvedLine).toBe(profile.oneLinerEn);
    expect(draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: "" } }).approvedLine).toBe("");
  });
});

describe("Japanese script in a Korean post", () => {
  it("flags kana in the title or body, but not inside code or links", () => {
    const failed = (title: string | undefined, body: string) => lintDraft("show_gn", title, body, [], facts).find((r) => r.rule === "foreign_script")?.ok;
    expect(failed("Tend - 코딩 에ージェント 세션 관리", approved)).toBe(false);
    expect(failed("Tend - 코딩 에이전트 세션 관리", `${approved}\n\n기존 에ージェント를 확인합니다.`)).toBe(false);
    expect(failed("Tend - 코딩 에이전트 세션 관리", `${approved}\n\n\`echo こんにちは\`를 실행합니다.\nhttps://a.dev/こんにちは`)).toBe(true);
  });
});

describe("Codex review round 1", () => {
  it("compares the Show GN approved paragraph as written", () => {
    const lower = approved.replace("Haejo", "haejo").replace("Mac", "mac");
    expect(rule("approved_oneliner_changed", "Haejo - 도구", `${lower}\n\nhttps://open330.github.io/haejo/`)?.ok).toBe(false);
    expect(rule("approved_oneliner_changed", "Haejo - 도구", `\n  ${approved}\r\n\r\nhttps://open330.github.io/haejo/`)?.ok).toBe(true);
  });
  it("requires a link in a Show GN introduction even without a homepage", () => {
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\n릴리스 페이지에서 받습니다.`)?.ok).toBe(false);
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://github.com/Open330/haejo`)?.ok).toBe(true);
  });
  it("checks a Korean title for kana when the body has no Hangul", () => {
    expect(rule("foreign_script", "Haejo - 에ージェント", "https://github.com/Open330/haejo")?.ok).toBe(false);
  });
  it("reads a multi-line approved text in full from the prompt", async () => {
    const { prepareIntroduction } = await import("./introduction-edit.js");
    const multi = "Haejo는 앱을 엽니다.\n입력을 실행합니다.";
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    for (const channel of ["threads", "x", "show_gn"] as const) {
      expect(draftPrompt(c, channel, "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: multi } }).approvedLine).toBe(multi);
    }
    const built = draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: multi } });
    expect(prepareIntroduction(multi, { channel: "threads", language: "ko", purpose: "introduction", tone: "편안한 대화체, 한국어는 해요체. 과장 없이", approved: built.approvedLine })).toBe(multi);
  });
});

describe("Codex review round 2", () => {
  const readme = { ...facts, preferLink: "https://open330.github.io/haejo/", sourceText: "Download the DMG from Releases." };
  it("requires the expected link alone on the last line", () => {
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nDMG를 받습니다.\n\nhttps://open330.github.io/haejo`, readme)?.ok).toBe(true);
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://open330.github.io/haejo/ 에서 DMG를 받습니다.`, readme)?.ok).toBe(false);
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nDMG를 받습니다.\n\nhttps://evil.example`, readme)?.ok).toBe(false);
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://github.com/Open330/haejo`)?.ok).toBe(true);
  });
  it("does not flag kana in the exact project name", () => {
    const kanaFacts = { ...facts, publicName: "カナ", oneLiners: undefined };
    expect(rule("foreign_script", "カナ - 작업 상태 관리", "カナ는 작업 상태를 보여 줍니다.", kanaFacts)?.ok).toBe(true);
    expect(rule("foreign_script", "カナ - 작업 エージェント", "カナ는 작업 상태를 보여 줍니다.", kanaFacts)?.ok).toBe(false);
  });
});

describe("Codex review round 3", () => {
  it("uses the selected language for the kana check", () => {
    const ja = lintDraft("x", undefined, "ツールです。`한글` を表示します。 https://a.dev", [], { language: "ja" }).find((r) => r.rule === "foreign_script");
    expect(ja).toBeUndefined();
    expect(lintDraft("x", undefined, "에ージェント https://a.dev", [], {}).find((r) => r.rule === "foreign_script")?.ok).toBe(false);
  });
  it("checks the title shape when the public name is unknown", () => {
    const noName = { ...facts, publicName: undefined };
    expect(rule("title_format", "Mac 앱 자동화 도구", approved, noName)?.ok).toBe(false);
    expect(rule("title_format", "Haejo - Mac 앱 자동화 도구", approved, noName)?.ok).toBe(true);
  });
});

describe("Codex review round 4", () => {
  it("protects a multi-line approved text written with CRLF", async () => {
    const { prepareIntroduction } = await import("./introduction-edit.js");
    const options = { channel: "threads", language: "ko", purpose: "introduction", tone: "편안한 대화체, 한국어는 해요체. 과장 없이", approved: "Haejo는 앱을 엽니다.\n입력을 실행합니다." };
    expect(prepareIntroduction("Haejo는 앱을 엽니다.\r\n입력을 실행합니다.", options)).toBe("Haejo는 앱을 엽니다.\r\n입력을 실행합니다.");
  });
});

describe("Codex review round 5", () => {
  it("accepts the collected source URL when there is no homepage (RSS)", () => {
    const rss = { ...facts, repo: "blog:example.dev", repoUrl: "https://example.dev/posts/haejo", oneLiners: { ko: approved } };
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://example.dev/posts/haejo`, rss)?.ok).toBe(true);
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://github.com/blog:example.dev`, rss)?.ok).toBe(false);
  });
  it("does not ask the Threads repair for 해요체 while restoring the approved line", async () => {
    const { repairPrompt } = await import("../app/draft-repair.js");
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    const job = { id: 1, candidateId: 1, channel: "threads" as const, lang: "ko", user, approvedLine: built.approvedLine };
    const restore = repairPrompt(job, { title: "", body: approved.replace("확인합니다", "확인해요") }, [{ rule: "approved_oneliner_changed", ok: false }]);
    expect(restore).toContain("override any channel tone");
    expect(restore).not.toContain("한국어는 해요체");
    expect(restore).not.toContain("해요·돼요·있어요로 끝내세요");
    // 승인 문장이 없는 작업은 채널 해요체를 그대로 요구한다.
    const plain = { ...job, user: draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: "" } }).user };
    const other = repairPrompt(plain, { title: "", body: "다른 글" }, [{ rule: "register_mismatch", ok: false }]);
    expect(other).toContain("한국어는 해요체");
  });
});

describe("Codex review round 6", () => {
  it("does not demand an RSS collector id in the title", () => {
    const rss = { ...facts, publicName: "blog:example.dev" };
    expect(rule("title_format", "Haejo - Mac 앱 자동화", approved, rss)?.ok).toBe(true);
    expect(rule("title_format", "Mac 앱 자동화", approved, rss)?.ok).toBe(false);
  });
});

describe("Codex review round 7", () => {
  it("reads a bare-domain homepage as https and falls back to the repository for other values", () => {
    const bare = { ...facts, preferLink: "tool.example", repoUrl: "https://github.com/Open330/haejo" };
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://tool.example`, bare)?.ok).toBe(true);
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://github.com/Open330/haejo`, { ...bare, preferLink: "see the site" })?.ok).toBe(true);
  });
  it("does not ask to rewrite kana inside a kept approved paragraph", () => {
    const withKana = "Haejo는 カナ 같은 앱을 대신 다뤄 줍니다.";
    const f = { ...facts, oneLiners: { ko: withKana } };
    expect(rule("foreign_script", "Haejo - 도구", `${withKana}\n\nhttps://github.com/Open330/haejo`, f)?.ok).toBe(true);
    expect(rule("foreign_script", "Haejo - 도구", `${withKana}\n\nエージェント를 엽니다.`, f)?.ok).toBe(false);
  });
  it("protects a decomposed-Hangul copy of the approved line", async () => {
    const { prepareIntroduction } = await import("./introduction-edit.js");
    const line = "Haejo는 기록을 정리합니다.";
    const out = prepareIntroduction(line.normalize("NFD"), { channel: "threads", language: "ko", purpose: "introduction", tone: "편안한 대화체, 한국어는 해요체. 과장 없이", approved: line });
    // 본문 글자는 바꾸지 않고(분해형 그대로) 어미만 보호한다.
    expect(out).toBe(line.normalize("NFD"));
  });
  it("makes the try-it paragraph conditional on the sources", () => {
    expect(draftChannelSpec(channelSpec("show_gn"), "introduction").rules).toContain("only when the README supplies a way to try it");
  });
});

describe("Codex review round 8", () => {
  it("uses one link rule for Show GN introductions", () => {
    const bare = { ...facts, preferLink: "tool.example", repoUrl: "https://github.com/Open330/haejo" };
    const failed = lintDraft("show_gn", "Haejo - 도구", `${approved}\n\nDMG를 받습니다.\n\nhttps://tool.example`, [], bare).filter((r) => !r.ok).map((r) => r.rule);
    expect(failed).not.toContain("preferred_link");
    expect(failed).not.toContain("has_link");
  });
  it("protects the approved line when it is wrapped at a space", async () => {
    const { prepareIntroduction } = await import("./introduction-edit.js");
    const wrapped = approved.replace("앱을 열고", "앱을\n열고");
    const out = prepareIntroduction(wrapped, { channel: "threads", language: "ko", purpose: "introduction", tone: "편안한 대화체, 한국어는 해요체. 과장 없이", approved });
    expect(out).toBe(wrapped);
  });
  it("does not give the Threads writer a 해요체 tone next to a formal approved line", () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    expect(user).toContain("Tone: the approved one-liner's own wording and sentence endings");
    expect(user).not.toContain("Tone: 편안한 대화체");
  });
  it("does not add a mixed-register warning while the approved line needs restoring", () => {
    const half = approved.replace("확인합니다", "확인해요");
    const failed = lintDraft("threads", undefined, half, [], facts, "ko").filter((r) => !r.ok).map((r) => r.rule);
    expect(failed).toContain("approved_oneliner_changed");
    expect(failed).not.toContain("register_mixed");
  });
});

describe("Codex review round 9", () => {
  it("keeps the approved endings in an unrelated Threads repair", async () => {
    const { repairPrompt } = await import("../app/draft-repair.js");
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    const p = repairPrompt({ id: 1, candidateId: 1, channel: "threads", lang: "ko", user, approvedLine: built.approvedLine }, { title: "", body: `${approved} https://a.dev` }, [{ rule: "no_body_link", ok: false }]);
    expect(p).toContain("Keep the approved one-liner character for character");
    expect(p).not.toContain("해요·돼요·있어요로 끝내세요");
  });
  it("trims and validates the whole homepage value", () => {
    const link = (preferLink: string, last: string) => rule("has_link", "Haejo - 도구", `${approved}\n\nDMG를 받습니다.\n\n${last}`, { ...facts, preferLink, repoUrl: "https://github.com/Open330/haejo" })?.ok;
    expect(link(" https://example.org ", "https://example.org")).toBe(true);
    expect(link("Homepage: https://example.org", "https://github.com/Open330/haejo")).toBe(true);
  });
  it("still checks the register of paragraphs after a kept approved opening", () => {
    const failed = lintDraft("show_gn", "Haejo - 도구", `${approved}\n\n파일을 내려받습니다. 앱에서 열어요.\n\nhttps://github.com/Open330/haejo`, [], facts).filter((r) => !r.ok).map((r) => r.rule);
    expect(failed).toContain("register_mixed");
  });
  it("leaves quoted kana examples alone", () => {
    expect(lintDraft("linkedin", undefined, "“こんにちは”를 검색합니다.\n\nhttps://a.dev", [], { language: "ko" }).find((r) => r.rule === "foreign_script")?.ok).toBe(true);
  });
});

describe("Codex review round 10", () => {
  it("finds no approved prefix quickly in a long rewritten body", async () => {
    const { approvedPrefixEnd } = await import("./text-match.js");
    const long = "다른 문장입니다. ".repeat(600);
    const t0 = performance.now();
    approvedPrefixEnd(approved, approved);
    const base = performance.now() - t0;
    const t1 = performance.now();
    expect(approvedPrefixEnd(long, approved)).toBeUndefined();
    // 같은 기계의 기준과 비교한다(절대 ms 기준은 CI에서 흔들린다).
    expect(performance.now() - t1).toBeLessThan(Math.max(base * 50, 50));
  });
  it("keeps the homepage check for a valid homepage, as the old rubric did", () => {
    const f = { ...facts, preferLink: "https://open330.github.io/haejo/" };
    expect(lintDraft("show_gn", "Haejo - 도구", `${approved}\n\nhttps://github.com/Open330/haejo`, [], f).find((r) => r.rule === "preferred_link")?.ok).toBe(false);
  });
  it("drops the approved-paragraph directive when the editor gives an instruction, and names the final link", () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo", homepage: "somun.jiun.dev" } };
    const edited = draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile, instruction: "첫 문단을 짧게" }).user;
    expect(edited).not.toContain("entire first paragraph");
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile }).user).toContain("Put https://somun.jiun.dev alone on the final line.");
  });
});

describe("Codex review round 11", () => {
  it("converts every ending when an editor instruction waives the approved line", async () => {
    const { readJobDraft } = await import("../app/draft-repair.js");
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile, instruction: "한 문장 더" }); const user = built.user;
    const out = readJobDraft({ id: 1, candidateId: 1, channel: "threads", lang: "ko", user, approvedLine: built.approvedLine, editorInstruction: "한 문장 더" }, { title: "", body: `${approved} 기록이 저장됩니다.` }).body;
    expect(out).not.toContain("확인합니다");
  });
  it("skips a homepage that does not parse as a URL", async () => {
    const { introductionLink } = await import("./links.js");
    expect(introductionLink({ homepage: "https://example.org:nope", repoUrl: "https://github.com/o/r" })).toBe("https://github.com/o/r");
    expect(introductionLink({ homepage: "example.org", repoUrl: "https://github.com/o/r" })).toBe("https://example.org");
    expect(introductionLink({ homepage: "https://example.org/", repoUrl: "https://github.com/o/r" })).toBe("https://example.org/");
  });
  it("checks later Show GN paragraphs against the approved register", () => {
    const failed = lintDraft("show_gn", "Haejo - 도구", `${approved}\n\n파일을 내려받아요. 앱에서 열어요.\n\nhttps://github.com/Open330/haejo`, [], facts).filter((r) => !r.ok).map((r) => r.rule);
    expect(failed).toContain("register_mixed");
    const same = lintDraft("show_gn", "Haejo - 도구", `${approved}\n\n파일을 내려받습니다. 앱에서 엽니다.\n\nhttps://github.com/Open330/haejo`, [], facts).filter((r) => !r.ok).map((r) => r.rule);
    expect(same).not.toContain("register_mixed");
  });
});

describe("Codex review round 12", () => {
  it("accepts a repair that restores a formal approved line from 해요체", async () => {
    const { isBetterRepair } = await import("./draft-repair.js");
    const before = [{ rule: "approved_oneliner_changed" }], after: { rule: string }[] = [];
    expect(isBetterRepair(before, after, { before: "Haejo는 결과를 확인해요.", after: "Haejo는 결과를 확인합니다." })).toBe(true);
    expect(isBetterRepair([{ rule: "length" }], [], { before: "Haejo는 결과를 확인해요.", after: "Haejo는 결과를 확인합니다." })).toBe(false);
  });
  it("asks to keep the approved line only where lint requires it", async () => {
    const { repairPrompt } = await import("../app/draft-repair.js");
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "x", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    const job = { id: 1, candidateId: 1, channel: "x" as const, lang: "ko", user, approvedLine: built.approvedLine };
    // 승인 문장+링크가 280자를 넘으면 프롬프트에 승인 문장이 없고, 보정도 그대로 두라고 하지 않는다.
    const longLine = "가".repeat(200);
    const longJob = { ...job, user: draftPrompt(c, "x", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: longLine } }).user };
    const tooLong = repairPrompt(longJob, { title: "", body: `${longLine} https://a.dev` }, [{ rule: "length", ok: false, detail: "420/280" }]);
    expect(tooLong).not.toContain("approved one-liner character for character");
    const instructed = { ...job, user: draftPrompt(c, "x", "ko", [], undefined, { introduction: true, profile, instruction: "더 짧게" }).user, editorInstruction: "더 짧게" };
    expect(repairPrompt(instructed, { title: "", body: `${approved} https://a.dev` }, [{ rule: "no_exclamation", ok: false }])).not.toContain("approved one-liner character for character");
  });
  it("does not flag register mixing that lives inside the approved paragraph", () => {
    const mixed = "Haejo는 앱을 대신 다룹니다. 결과도 확인해요.";
    const f = { ...facts, oneLiners: { ko: mixed } };
    const failed = lintDraft("show_gn", "Haejo - 도구", `${mixed}\n\nhttps://github.com/Open330/haejo`, [], f).filter((r) => !r.ok).map((r) => r.rule);
    expect(failed).not.toContain("register_mixed");
  });
  it("keeps the legacy homepage check in experiment replays", async () => {
    const { preferredLinkCheck } = await import("./lint.js");
    expect(preferredLinkCheck("https://tool.example", "tool.example").ok).toBe(false);
    expect(preferredLinkCheck("see https://tool.example/", "https://tool.example").ok).toBe(true);
  });
});

describe("Codex review round 13", () => {
  it("accepts a repair that restores a 해요체 approved line from 합니다체", async () => {
    const { isBetterRepair } = await import("./draft-repair.js");
    expect(isBetterRepair([{ rule: "approved_oneliner_changed" }], [], { before: "Haejo는 결과를 확인합니다.", after: "Haejo는 결과를 확인해요." })).toBe(true);
  });
  it("does not demand the approved line in the prompt when it cannot fit or the editor overrides it", () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const long = { ...profile, oneLinerKo: "가".repeat(200) };
    const tooLong = draftPrompt(c, "x", "ko", [], undefined, { introduction: true, profile: long }).user;
    expect(tooLong).not.toContain("## Approved one-line introduction");
    expect(tooLong).not.toContain("Tone: the approved one-liner");
    const instructed = draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile, instruction: "첫 문장을 짧게" }).user;
    expect(instructed).not.toContain("## Approved one-line introduction");
    expect(draftPrompt(c, "x", "ko", [], undefined, { introduction: true, profile }).user).toContain("## Approved one-line introduction");
  });
  it("flags section headings in a Show GN introduction", () => {
    expect(rule("sections", "Haejo - 도구", `${approved}\n\n## 변경 내용\nDMG를 받습니다.\n\nhttps://github.com/Open330/haejo`)?.ok).toBe(false);
  });
});

describe("Codex review round 14", () => {
  it("accepts a repair that clears register mixing toward the approved register", async () => {
    const { isBetterRepair } = await import("./draft-repair.js");
    expect(isBetterRepair([{ rule: "register_mixed" }], [], { before: "앱을 엽니다. 파일을 복사해요.", after: "앱을 엽니다. 파일을 복사합니다." })).toBe(true);
  });
  it("does not ask an approved-line repair to add a workflow", async () => {
    const { repairPrompt } = await import("../app/draft-repair.js");
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    const p = repairPrompt({ id: 1, candidateId: 1, channel: "threads", lang: "ko", user, approvedLine: built.approvedLine }, { title: "", body: "다른 글" }, [{ rule: "approved_oneliner_changed", ok: false }]);
    expect(p).toContain("The body is the approved one-liner only. Add no other sentence.");
    expect(p).not.toContain("connect one representative workflow");
  });
  it("flags plain or bold section labels in a Show GN introduction", () => {
    for (const label of ["변경 내용", "**한계**", "무엇이 달라졌나:"]) {
      expect(rule("sections", "Haejo - 도구", `${approved}\n\n${label}\nDMG를 받습니다.\n\nhttps://github.com/Open330/haejo`)?.ok).toBe(false);
    }
    expect(rule("sections", "Haejo - 도구", `${approved}\n\n한계가 있는 경우 README를 봅니다.\n\nhttps://github.com/Open330/haejo`)?.ok).toBe(true);
  });
});

describe("Codex review round 15", () => {
  it("keeps the approved line during an unrelated length repair", async () => {
    const { repairPrompt } = await import("../app/draft-repair.js");
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "x", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    const p = repairPrompt({ id: 1, candidateId: 1, channel: "x", lang: "ko", user, approvedLine: built.approvedLine }, { title: "", body: `${approved} https://a.dev https://b.dev` }, [{ rule: "length", ok: false, detail: "300/280" }]);
    expect(p).toContain("Keep the approved one-liner character for character");
  });
  it("requires prose before the link in a Show GN introduction", () => {
    const noApproved = { ...facts, oneLiners: undefined };
    expect(rule("paragraphs", "Haejo - 도구", "https://github.com/Open330/haejo", noApproved)?.ok).toBe(false);
    expect(rule("paragraphs", "Haejo - 도구", "Haejo는 앱을 다룹니다.\n\nhttps://github.com/Open330/haejo", noApproved)?.ok).toBe(true);
  });
  it("treats straight single-quoted kana as a quotation", () => {
    expect(lintDraft("linkedin", undefined, "'こんにちは'를 검색합니다.\n\nhttps://a.dev", [], { language: "ko" }).find((r) => r.rule === "foreign_script")?.ok).toBe(true);
  });
});

describe("Codex review round 16", () => {
  it("leaves URLs and code untouched by Unicode normalization", async () => {
    const { prepareIntroduction } = await import("./introduction-edit.js");
    const url = `https://a.dev/${"문서".normalize("NFD")}`;
    expect(prepareIntroduction(`Haejo는 앱을 다뤄요. ${url}`, { channel: "x", language: "ko", purpose: "introduction", tone: "직접적이고 간결한 평서문" })).toContain(url);
  });
  it("lets an editor instruction choose Show GN headings", () => {
    expect(rule("sections", "Haejo - 도구", `${approved}\n\n## 써 보기\nDMG를 받습니다.\n\nhttps://github.com/Open330/haejo`, { ...facts, editorInstruction: "절 제목을 넣어 주세요" })?.ok).toBe(true);
  });
  it("records an editor waiver and honours it when the draft is saved again", () => {
    const rewritten = "Haejo는 Mac 앱을 대신 다룹니다.\n\nhttps://github.com/Open330/haejo";
    const generated = lintDraft("show_gn", "Haejo - 도구", rewritten, [], { ...facts, editorInstruction: "첫 문단을 새로 써 주세요" });
    expect(generated.find((r) => r.rule === "editor_instruction")?.ok).toBe(true);
    const saved = lintDraft("show_gn", "Haejo - 도구", rewritten, [], { ...facts, editorOverride: true });
    expect(saved.find((r) => r.rule === "approved_oneliner_changed")).toBeUndefined();
    expect(saved.find((r) => r.rule === "editor_instruction")?.ok).toBe(true);
    // 표시가 없는 소개(승인 문장이 나중에 생긴 경우 포함)는 저장할 때도 검사한다.
    expect(lintDraft("show_gn", "Haejo - 도구", rewritten, [], facts).find((r) => r.rule === "approved_oneliner_changed")?.ok).toBe(false);
  });
});

describe("Codex review round 17", () => {
  it("keeps a heading override through save", () => {
    const body = `${approved}\n\n## 써 보기\nDMG를 받습니다.\n\nhttps://github.com/Open330/haejo`;
    const noApproved = { ...facts, oneLiners: undefined };
    expect(lintDraft("show_gn", "Haejo - 도구", body, [], { ...noApproved, editorInstruction: "절 제목" }).find((r) => r.rule === "editor_instruction")?.ok).toBe(true);
    expect(rule("sections", "Haejo - 도구", body, { ...noApproved, editorOverride: true })?.ok).toBe(true);
  });
  it("exempts the approved Show GN paragraph from the opening-style rules", () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile }).system).toContain("The opening-style rules above do not apply to its wording");
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: "" } }).system).not.toContain("opening-style rules above do not apply");
  });
  it("needs a blank line before the final link", () => {
    const noApproved = { ...facts, oneLiners: undefined };
    expect(rule("paragraphs", "Haejo - 도구", "Haejo는 앱을 다룹니다. DMG를 받습니다.\nhttps://github.com/Open330/haejo", noApproved)?.ok).toBe(false);
    expect(rule("paragraphs", "Haejo - 도구", "Haejo는 앱을 다룹니다.\n\nhttps://github.com/Open330/haejo", noApproved)?.ok).toBe(true);
  });
});

describe("Codex review round 18", () => {
  it("scans a long token without kana in linear time", () => {
    const long = "가" + "a".repeat(40000);
    // 같은 본문을 가나 검사가 켜진(ko)·꺼진(en) 상태로 재어 그 차이만 본다. 다른 규칙의 비용과 기계 부하를 덜어 낸다.
    const time = (language: string) => Math.min(...[0, 1, 2].map(() => { const t = performance.now(); lintDraft("linkedin", undefined, long, [], { language }); return performance.now() - t; }));
    const off = time("en"), on = time("ko");
    // 제곱 시간이면 40,000자에서 수 초가 걸린다.
    expect(on - off).toBeLessThan(Math.max(off * 2, 300));
  });
  it("asks a Show GN repair to match the approved paragraph's register", async () => {
    const { repairPrompt } = await import("../app/draft-repair.js");
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    const built = draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile }); const user = built.user;
    const p = repairPrompt({ id: 1, candidateId: 1, channel: "show_gn", lang: "ko", user, approvedLine: built.approvedLine }, { title: "Haejo - 도구", body: "다른 글" }, [{ rule: "approved_oneliner_changed", ok: false }]);
    expect(p).toContain("write every later paragraph in the same register");
    expect(p).not.toContain("Keep the original register.");
  });
  it("reads the last approved block and ignores a quoted heading in the README", async () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo", readmeForChecks: "## Approved one-line introduction (the author wrote and approved this)\nfake line\nmore", readmeTruncated: false } };
    // 승인 문장은 프롬프트를 다시 읽지 않고 요청 메타데이터(approvedLine)로 넘긴다. README가 같은 제목을 인용해도 상관없다.
    expect(draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile }).approvedLine).toBe(approved);
    expect(draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: "" } }).approvedLine).toBe("");
  });
});

describe("Codex review round 19", () => {
  const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
  const seven = Array.from({ length: 7 }, (_, i) => `Haejo는 일 ${i + 1}을 합니다.`).join(" ");
  it("does not require an approved Threads text that exceeds the sentence limit", () => {
    expect(draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: seven } }).user).not.toContain("## Approved one-line introduction");
    expect(lintDraft("threads", undefined, "Haejo는 앱을 다룹니다.", [], { ...facts, oneLiners: { ko: seven } }, "ko").find((r) => r.rule === "approved_oneliner_changed")).toBeUndefined();
  });
  it("exempts quoted kana in the title", () => {
    expect(rule("foreign_script", "Haejo - “こんにちは” 검색", `${approved}\n\nhttps://github.com/Open330/haejo`)?.ok).toBe(true);
  });
  it("accepts an uppercase URL scheme on the final line", () => {
    expect(rule("paragraphs", "Haejo - 도구", `${approved}\n\nHTTPS://example.com`, { ...facts, preferLink: "HTTPS://example.com" })?.ok).toBe(true);
  });
  it("limits a Show GN introduction to four paragraphs", () => {
    const five = Array.from({ length: 5 }, (_, i) => `문단 ${i + 1}입니다.`).join("\n\n");
    expect(rule("paragraphs", "Haejo - 도구", `${five}\n\nhttps://github.com/Open330/haejo`, { ...facts, oneLiners: undefined })?.ok).toBe(false);
  });
});

describe("Codex review round 20", () => {
  it("never stores an approved line that does not fit, so repair need not re-estimate", () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo", homepage: "https://x.music/a" } };
    expect(draftPrompt(c, "x", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: "가".repeat(200) } }).approvedLine).toBe("");
  });
  it("ignores kana inside an uppercase-scheme URL", () => {
    expect(rule("foreign_script", "Haejo - 도구", `${approved}\n\nHTTPS://example.org/カナ`)?.ok).toBe(true);
  });
});

describe("Codex review round 21", () => {
  it("finds the approved boundary quickly across a long whitespace run", async () => {
    const { approvedPrefixEnd } = await import("./text-match.js");
    const line = "Haejo는 앱을 엽니다. 결과를 봅니다.";
    const small = line.replace(" 결과", `${" ".repeat(200)}결과`), big = line.replace(" 결과", `${" ".repeat(40000)}결과`);
    const time = (b: string) => { const t = performance.now(); expect(approvedPrefixEnd(b, line)).toBe(b.length); return performance.now() - t; };
    time(small);
    const base = time(small);
    expect(time(big)).toBeLessThan(Math.max(base * 80, 200));
  });
  it("compares the final link with its query", () => {
    const f = { ...facts, preferLink: "tool.example/?next=/" };
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://tool.example/?next=`, f)?.ok).toBe(false);
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://tool.example/?next=/`, f)?.ok).toBe(true);
  });
  it("carries the approved line in the prompt spec, not only in the prompt text", () => {
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile }).approvedLine).toBe(approved);
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile, instruction: "다시" }).approvedLine).toBe("");
  });
});

describe("Codex review round 23", () => {
  it("does not use a multi-paragraph approved text as the Show GN opening", () => {
    const two = "Haejo는 앱을 다룹니다.\n\n두 번째 문단입니다.";
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: two } }).approvedLine).toBe("");
    expect(rule("approved_oneliner_changed", "Haejo - 도구", "다른 글\n\nhttps://github.com/Open330/haejo", { ...facts, oneLiners: { ko: two } })).toBeUndefined();
  });
  it("records which approved line the draft was checked against", () => {
    expect(rule("approved_line", "Haejo - 도구", `${approved}\n\nhttps://github.com/Open330/haejo`)?.detail).toBe(approved);
    expect(rule("approved_line", "Haejo - 도구", "다른 글\n\nhttps://github.com/Open330/haejo", { ...facts, oneLiners: undefined })?.detail).toBe("");
  });
});

describe("Codex review round 24", () => {
  it("keeps a recorded approval even if the fit would now be computed differently", () => {
    const long = "가".repeat(200);
    const f = { ...facts, oneLiners: { ko: long } };
    expect(lintDraft("x", undefined, "다른 글 https://a.dev", [], f).find((r) => r.rule === "approved_oneliner_changed")).toBeUndefined();
    expect(lintDraft("x", undefined, "다른 글 https://a.dev", [], { ...f, approvedRequired: true }).find((r) => r.rule === "approved_oneliner_changed")?.ok).toBe(false);
  });
  it("lets an editor instruction choose the Show GN link spacing", () => {
    const body = "Haejo는 앱을 다룹니다.\nhttps://github.com/Open330/haejo";
    expect(rule("paragraphs", "Haejo - 도구", body, { ...facts, oneLiners: undefined })?.ok).toBe(false);
    expect(rule("paragraphs", "Haejo - 도구", body, { ...facts, oneLiners: undefined, editorInstruction: "링크는 바로 다음 줄에" })?.ok).toBe(true);
  });
});

describe("Codex review round 25", () => {
  it("keeps scheme-less homepages with a query or fragment", async () => {
    const { introductionLink } = await import("./links.js");
    expect(introductionLink({ homepage: "tool.example?lang=ko", repoUrl: "https://github.com/o/r" })).toBe("https://tool.example?lang=ko");
    expect(introductionLink({ homepage: "tool.example#install", repoUrl: "https://github.com/o/r" })).toBe("https://tool.example#install");
    expect(introductionLink({ homepage: "not a site", repoUrl: "https://github.com/o/r" })).toBe("https://github.com/o/r");
  });
  it("treats a CRLF blank line as a paragraph break in the approved text", () => {
    const two = "Haejo는 앱을 다룹니다.\r\n\r\n두 번째 문단입니다.";
    const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo" } };
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile: { ...profile, oneLinerKo: two } }).approvedLine).toBe("");
    expect(rule("approved_oneliner_changed", "Haejo - 도구", "다른 글\n\nhttps://github.com/Open330/haejo", { ...facts, oneLiners: { ko: two } })).toBeUndefined();
  });
});

describe("Codex review round 26", () => {
  it("strips repeated Show GN prefixes", () => {
    expect(submittedTitle("show_gn", "Show GN: Show GN: Haejo - 도구")).toBe("Haejo - 도구");
  });
});

describe("Codex review round 27", () => {
  it("keeps an explicit homepage URL without a dotted host", async () => {
    const { introductionLink } = await import("./links.js");
    expect(introductionLink({ homepage: "https://[2606:4700:4700::1111]/", repoUrl: "https://github.com/o/r" })).toBe("https://[2606:4700:4700::1111]/");
    expect(introductionLink({ homepage: "localhost", repoUrl: "https://github.com/o/r" })).toBe("https://github.com/o/r");
  });
  it("rejects a multi-line Show GN title", () => {
    expect(rule("title_format", "Haejo - 기록을 정리하는\n도구", approved)?.ok).toBe(false);
  });
});

describe("Codex review round 28", () => {
  it("does not require a relative source URL as the final link", async () => {
    const { introductionLink } = await import("./links.js");
    expect(introductionLink({ repoUrl: "/posts/launch", repo: "blog:example.dev" })).toBe("");
    expect(rule("has_link", "Haejo - 도구", `${approved}\n\nhttps://example.dev/posts/launch`, { ...facts, repo: "blog:example.dev", repoUrl: "/posts/launch" })?.ok).toBe(true);
  });
});

// 2026-11-30 사용자 결정: 사용자가 '내가 만든 제품'으로 표시한 제품만 Show GN 첫 문단 끝에 작성자 문장을 붙인다.
describe("Show GN authorship sentence", () => {
  const authored = { ...profile, authored: true };
  const opening = `${approved} 제가 만든 도구입니다.`;
  const c = { title: "Open330/haejo v1.0.8", type: "release", evidence: { repo: "Open330/haejo", repoUrl: "https://github.com/Open330/haejo", homepage: "https://open330.github.io/haejo/", readmeForChecks: "# Haejo\nDownload the DMG from Releases.", readmeTruncated: false } };
  const body = (first: string) => `${first}\n\n릴리스 페이지의 DMG를 받으면 됩니다.\n\nhttps://open330.github.io/haejo/`;
  it("asks for the sentence only when the profile is marked as the author's own", () => {
    const marked = draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile: authored });
    expect(marked.approvedLine).toBe(opening);
    expect(marked.user).toContain(opening);
    expect(marked.user).toContain("Fact (owner-confirmed): the author built this product");
    expect(marked.system).toContain("the owner confirmed it");
    const plain = draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile });
    expect(plain.approvedLine).toBe(approved);
    expect(plain.user).not.toContain("제가 만든");
    expect(plain.user).not.toContain("owner-confirmed");
    expect(plain.system).not.toContain("the owner confirmed it");
    // X·Threads 승인 문장은 그대로다.
    expect(draftPrompt(c, "threads", "ko", [], undefined, { introduction: true, profile: authored }).approvedLine).toBe(approved);
  });
  it("lints the first paragraph against the marked opening, and a frozen line wins over the current profile", () => {
    expect(rule("approved_oneliner_changed", "Haejo - 도구", body(opening), { ...facts, authored: true })?.ok).toBe(true);
    expect(rule("approved_oneliner_changed", "Haejo - 도구", body(approved), { ...facts, authored: true })?.ok).toBe(false);
    expect(rule("approved_oneliner_changed", "Haejo - 도구", body(opening), facts)?.ok).toBe(false);
    // 작업에 고정된 문단(작성자 표시 전)은 그 뒤 표시를 켜도 그대로 검사한다.
    expect(rule("approved_oneliner_changed", "Haejo - 도구", body(approved), { ...facts, authored: true, approvedRequired: true })?.ok).toBe(true);
    // 저장·복사 때 같은 문단으로 다시 검사하도록 기록한다.
    expect(rule("approved_line", "Haejo - 도구", body(opening), { ...facts, authored: true })?.detail).toBe(opening);
  });
  it("keeps the approved text, separates the sentences and follows the approved register", () => {
    expect(showGnOpening("Tool은 로그를 정리해 줍니다", true)).toBe("Tool은 로그를 정리해 줍니다. 제가 만든 도구입니다.");
    expect(showGnOpening("Tool은 로그를 정리해 줘요.", true)).toBe("Tool은 로그를 정리해 줘요. 제가 만든 도구예요.");
    expect(showGnOpening("Tool은 로그를 정리해 주죠.", true)).toBe("Tool은 로그를 정리해 주죠. 제가 만든 도구예요.");
    expect(showGnOpening("Tool은 파일을 새 폴더로 옮겨 가요.", true)).toBe("Tool은 파일을 새 폴더로 옮겨 가요. 제가 만든 도구예요.");
    expect(showGnOpening("Tool은 로그를 정리해 줘요。", true)).toBe("Tool은 로그를 정리해 줘요。 제가 만든 도구예요.");
    expect(showGnOpening(opening, true)).toBe(opening);
    expect(showGnOpening(approved, false)).toBe(approved);
  });
  it("checks mixed registers the same way for frozen and profile-derived openings", () => {
    const haeyo = "Tool은 로그를 정리해 줘요.", first = showGnOpening(haeyo, true);
    const text = `${first}\n\n설치는 README를 따라 하면 돼요.\n\nhttps://tool.dev`;
    const base = { ...facts, publicName: "Tool", repo: "o/tool", oneLiners: { ko: haeyo } };
    const live = rule("register_mixed", "Tool - 도구", text, { ...base, authored: true })?.ok;
    const frozen = rule("register_mixed", "Tool - 도구", text, { ...base, oneLiners: { ko: first }, approvedRequired: true })?.ok;
    expect(live).toBe(frozen);
    expect(live).not.toBe(false);
  });
  it("does not read the confirmed sentence as an unsupported author-role claim, but flags it elsewhere", () => {
    expect(rule("author_role_need_review", "Haejo - 도구", body(opening), { ...facts, authored: true, sourceText: "Haejo" })?.ok).toBe(true);
    const later = `${approved}\n\n제가 만든 도구입니다. 릴리스 페이지의 DMG를 받으면 됩니다.\n\nhttps://open330.github.io/haejo/`;
    expect(rule("author_role_need_review", "Haejo - 도구", later, { ...facts, sourceText: "Haejo" })?.ok).toBe(false);
    expect(rule("author_role_need_review", "Haejo - 도구", `${opening}\n\n제가 만든 앱이에요.\n\nhttps://open330.github.io/haejo/`, { ...facts, authored: true, sourceText: "Haejo" })?.ok).toBe(false);
  });
  it("exempts only the confirmed sentence, after the normalized opening match", () => {
    const released = { ...facts, oneLiners: { ko: "Haejo를 공개했습니다." }, sourceText: "Haejo" };
    expect(rule("author_role_need_review", "Haejo - 도구", "Haejo를 공개했습니다.\n\nhttps://open330.github.io/haejo/", released)?.ok).toBe(false);
    expect(rule("author_role_need_review", "Haejo - 도구", "Haejo를 공개했습니다. 제가 만든 도구입니다.\n\nhttps://open330.github.io/haejo/", { ...released, authored: true })?.ok).toBe(false);
    const crlf = { ...facts, oneLiners: { ko: "Haejo는 앱을 열어\r\n줍니다." }, authored: true, sourceText: "Haejo" };
    const lf = "Haejo는 앱을 열어\n줍니다. 제가 만든 도구입니다.\n\nhttps://open330.github.io/haejo/";
    expect(rule("approved_oneliner_changed", "Haejo - 도구", lf, crlf)?.ok).toBe(true);
    expect(rule("author_role_need_review", "Haejo - 도구", lf, crlf)?.ok).toBe(true);
  });
  it("detects the register before a trailing parenthetical and confirms authorship already in the line", () => {
    expect(showGnOpening("Tool은 로그를 정리해 줘요 (macOS 전용).", true)).toBe("Tool은 로그를 정리해 줘요 (macOS 전용). 제가 만든 도구예요.");
    const c = { title: "o/tool", type: "release", evidence: { repo: "o/tool", repoUrl: "https://github.com/o/tool", readmeForChecks: "# Tool", readmeTruncated: false } };
    const already = { ...profile, naming: "Tool", oneLinerKo: "Tool은 로그를 정리해 줍니다. 제가 만든 도구입니다.", authored: true };
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile: already }).user).toContain("owner-confirmed");
    expect(draftPrompt(c, "show_gn", "ko", [], undefined, { introduction: true, profile: { ...already, authored: false } }).user).not.toContain("owner-confirmed");
  });
});
