import { describe, expect, it } from "vitest";
import { draftLintFacts, lintDraft } from "./lint.js";
import { postLength } from "./post-length.js";
import { draftPrompt, type ProfileLike } from "./prompts.js";

describe("X introduction homepage", () => {
  const homepage = "example.test/x";
  const absolute = "https://" + homepage;
  const candidate = { title: "x", type: "release", evidence: { repo: "x/y", repoUrl: "https://example.test/repo", homepage } };
  const profile: ProfileLike = { what: "", audience: "", claims: [], stage: "", limitations: [], naming: "x", avoid: [] };
  const lineAt = (link: string) => "x " + "x".repeat(280 - postLength("x", "\n" + link) - 3) + ".";
  const prompt = (line: string) => draftPrompt(candidate, "x", "en", [], undefined, { profile: { ...profile, oneLinerEn: line }, introduction: true });
  const lint = (line: string, link: string) => lintDraft("x", undefined, line + "\n" + link, [], {
    ...draftLintFacts(candidate, { ...profile, oneLinerEn: line }, "introduction"), language: "en",
  });

  it("uses the same absolute homepage in the writing instruction, length budget, and lint", () => {
    const line = lineAt(absolute);
    for (const forPrompt of [candidate, { ...candidate, evidence: { ...candidate.evidence, readmeForChecks: "x" } }]) {
      const { user } = draftPrompt(forPrompt, "x", "en", [], undefined, { profile, introduction: true });
      expect(user.includes("homepage: " + absolute)).toBe(true);
      expect(user.includes("homepage: " + homepage)).toBe(false);
      expect(user.includes("Put the homepage " + absolute + " alone")).toBe(true);
    }
    expect(prompt(line).approvedLine).toBe(line);
    expect(lint(line, absolute)).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "length", ok: true, detail: "280/280" }),
      expect.objectContaining({ rule: "has_link", ok: true }),
      expect.objectContaining({ rule: "preferred_link", ok: true }),
      expect.objectContaining({ rule: "approved_line", detail: line }),
    ]));
  });

  it("drops the verbatim requirement if only the schemeless link fits", () => {
    const line = lineAt(homepage);
    expect(postLength("x", line + "\n" + absolute)).toBeGreaterThan(280);
    expect(prompt(line).approvedLine).toBe("");
    expect(lint(line, absolute)).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "length", ok: false }),
      expect.objectContaining({ rule: "preferred_link", ok: true }),
      expect.objectContaining({ rule: "approved_line", detail: "" }),
    ]));
  });
});
