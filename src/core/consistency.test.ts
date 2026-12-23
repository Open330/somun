import { describe, expect, it } from "vitest";
import { copyIssues, properTerms, retiredNames } from "./consistency.js";

const README = `# Tend
Tend watches Claude Code, Codex and Antigravity CLI sessions in tmux.
The Google Gemini CLI is no longer supported; use its successor, the Antigravity CLI.
Press Esc to stop. 설정에서 현재 작업 중단을 고를 수 있습니다.`;

describe("retiredNames", () => {
  it("finds a name the README says is no longer supported, without the leading article or vendor", () => {
    expect(retiredNames(README)).toEqual(["Gemini CLI"]);
  });

  it("finds Korean and deprecated phrasings but not an ordinary stop action", () => {
    expect(retiredNames("Legacy Sync is deprecated.\nOld Bridge는 지원 종료되었습니다.\n작업 중단 버튼")).toEqual(["Legacy Sync", "Old Bridge"]);
  });
});

describe("retiredNames edge cases", () => {
  it("reads names wrapped in Markdown and stops at the previous sentence", () => {
    expect(retiredNames("**Gemini CLI** is no longer supported.")).toEqual(["Gemini CLI"]);
    expect(retiredNames("Use the [Old Sync](https://x.dev) app. Legacy Bridge is deprecated.")).toEqual(["Legacy Bridge"]);
  });

  it("keeps underscores inside names and ignores a mark after a finished sentence", () => {
    expect(retiredNames("`OLD_SYNC` is deprecated.")).toEqual(["OLD_SYNC"]);
    expect(retiredNames("Configure Tend. Deprecated options are listed below.")).toEqual([]);
  });

  it("keeps double underscores and does not cross a paragraph or start a new sentence", () => {
    expect(retiredNames("OLD__SYNC is deprecated.")).toEqual(["OLD__SYNC"]);
    expect(retiredNames("Works with Codex\n\nDeprecated flags are listed below.")).toEqual([]);
    expect(retiredNames("Works with Codex\nDeprecated flags are listed below.")).toEqual([]);
  });

  it("splits long punctuation runs in short copy quickly", () => {
    const start = performance.now();
    properTerms(`Filter${"=".repeat(120_000)}Results and More`);
    copyIssues({ readme: "x", readmeTruncated: false, texts: [{ source: "homepage_description", text: `A ${"=".repeat(200_000)}B` }] });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("strips emphasis underscores in linear time", () => {
    expect(retiredNames("_Legacy Sync_ is deprecated.")).toEqual(["Legacy Sync"]);
    const start = performance.now();
    retiredNames(`A${"_".repeat(80_000)}B is deprecated`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("scans long runs of whitespace quickly", () => {
    const start = performance.now();
    expect(retiredNames(`Legacy Sync${" ".repeat(30_000)}x`)).toEqual([]);
    expect(retiredNames(`Legacy Sync${" ".repeat(30_000)}is deprecated`)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("scans a long uppercase identifier quickly", () => {
    const readme = `${"A".repeat(32_000)} plain text`;
    const start = performance.now();
    expect(retiredNames(readme)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("properTerms", () => {
  it("keeps capitalized names but skips sentence-initial words and common terms", () => {
    expect(properTerms("Record every prompt to MinIO. Then see usage in a CLI on macOS.")).toEqual(["MinIO"]);
    expect(properTerms("Tend는 tmux에서 Claude Code·Codex 세션을 지켜봅니다.")).toEqual(["Claude", "Code", "Codex"]);
  });
});

describe("copyIssues", () => {
  const texts = (description: string) => [{ source: "description" as const, text: description }];

  it("flags a retired name left in the repository description", () => {
    expect(copyIssues({ readme: README, readmeTruncated: false, productName: "Tend", texts: texts("Works with Claude Code, Codex, Gemini CLI and Antigravity CLI.") })).toEqual([
      { kind: "retired", source: "description", term: "Gemini CLI" },
    ]);
  });

  it("flags a name that the README never mentions", () => {
    expect(copyIssues({ readme: README, readmeTruncated: false, productName: "Tend", texts: texts("Tend stores sessions in MinIO.") })).toEqual([
      { kind: "not_in_readme", source: "description", term: "MinIO" },
    ]);
  });

  it("does not report absent names when the README was cut short, but still reports retired ones", () => {
    const issues = copyIssues({ readme: README, readmeTruncated: true, productName: "Tend", texts: texts("Tend stores sessions in MinIO and supports Gemini CLI.") });
    expect(issues).toEqual([{ kind: "retired", source: "description", term: "Gemini CLI" }]);
  });

  it("passes copy that matches the README and ignores the product name", () => {
    expect(copyIssues({ readme: README, readmeTruncated: false, productName: "Tend", texts: [...texts("Know which tmux coding agent is waiting. Works with Claude Code and Codex."), { source: "oneliner_en", text: "Tend watches the Claude Code and Codex sessions you run." }] })).toEqual([]);
  });

  it("flags a name at the start of a title and does not count a substring as a mention", () => {
    expect(copyIssues({ readme: "Works with GitHub releases.", readmeTruncated: false, productName: "p", texts: [{ source: "homepage_title", text: "MinIO integration" }, { source: "description", text: "Works with Git." }] })).toEqual([
      { kind: "not_in_readme", source: "homepage_title", term: "MinIO" },
      { kind: "not_in_readme", source: "description", term: "Git" },
    ]);
  });

  it("reads only the first 2000 characters of long copy", () => {
    // 걸린 시간은 다른 작업의 부하에 흔들린다. 대신 정규식에 넘어간 글자 수를 센다. test·match·split·replace는 모두 exec를 거친다.
    const readme = Array.from({ length: 20 }, (_, i) => `AAAAAAAAAAAAAAAAAAAA X${i} is deprecated.`).join("\n");
    const charsRead = (text: string) => {
      const exec = RegExp.prototype.exec;
      let chars = 0;
      RegExp.prototype.exec = function (value) { chars += String(value).length; return exec.call(this, value); };
      try { copyIssues({ readme, readmeTruncated: false, texts: [{ source: "homepage_title", text }] }); } finally { RegExp.prototype.exec = exec; }
      return chars;
    };
    const long = "AAAAAAAAAAAAAAAAAAAA ".repeat(9000);
    expect(charsRead(long.slice(0, 1000))).toBeLessThan(charsRead(long.slice(0, 2000))); // 실제로 세고 있는지
    expect(charsRead(long)).toBe(charsRead(long.slice(0, 2000)));
  });

  it("checks only the first 20 retired names", () => {
    const readme = Array.from({ length: 21 }, (_, i) => `Tool X${i} is deprecated.`).join("\n");
    const found = copyIssues({ readme, texts: texts("Works with Tool X19 and Tool X20.") }).filter((i) => i.kind === "retired");
    expect(found.map((i) => i.term)).toEqual(["Tool X19"]);
  });

  it("treats underscores as part of a name when matching the README", () => {
    expect(copyIssues({ readme: "Use OLD_SYNC_NEXT.", readmeTruncated: false, productName: "p", texts: [{ source: "description", text: "Uses OLD_SYNC." }] })).toEqual([{ kind: "not_in_readme", source: "description", term: "OLD_SYNC" }]);
  });

  it("counts a name followed by a Korean particle as mentioned", () => {
    expect(copyIssues({ readme: "MinIO를 설치하면 됩니다.", readmeTruncated: false, productName: "p", texts: [{ source: "description", text: "Works with MinIO." }] })).toEqual([]);
  });

  it("returns nothing without a README", () => {
    expect(copyIssues({ readme: "", texts: texts("Uses MinIO.") })).toEqual([]);
  });
});
