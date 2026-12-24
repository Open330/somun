import { expect, it } from "vitest";
import { replaceWarnings, sourceError, sourceErrors, warningText } from "./source-error.js";

it("separates partial permission and skipped repositories from generic failures", () => {
  expect(sourceError("GitHub permission missing: a/b (pull requests); a/c (contents)")).toEqual({ kind: "permission", detail: "a/b (pull requests); a/c (contents)" });
  expect(sourceError("GitHub repositories skipped (private): a/secret")).toEqual({ kind: "skipped", detail: "a/secret" });
  expect(sourceError("GitHub repository unavailable: a/b").kind).toBe("access");
});

it("keeps other repositories' warnings when one repository is checked again", () => {
  const before = warningText({ unavailable: ["a/gone"], failed: ["a/x", "a/y"], missing: ["a/x (pull requests, contents)"], skipped: ["a/secret"] })!;
  expect(sourceErrors(before).map((issue) => issue.kind)).toEqual(["access", "partial", "permission", "skipped"]);
  expect(replaceWarnings(before, ["A/x"], {})).toBe(warningText({ unavailable: ["a/gone"], failed: ["a/y"], skipped: ["a/secret"] }));
  expect(replaceWarnings("GitHub permission missing: a/x (contents)", ["a/x"], {})).toBeUndefined();
  // 이름 없이 저장된 예전 기록이나 일시적인 오류는 다시 읽는 데 성공하면 지운다.
  expect(replaceWarnings("GitHub partial collection failure", ["a/x"], {})).toBeUndefined();
  expect(sourceErrors("boom\n  at x\n  at y")).toEqual([{ kind: "unknown" }]);
});
