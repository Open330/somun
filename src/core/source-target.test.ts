import { expect, it } from "vitest";
import { normalizeGithubTarget } from "./source-target.js";
import { publicationChannel } from "./publication-url.js";
import { sourceError } from "../shared/source-error.js";

it.each(["Open330/somun", " https://github.com/Open330/somun/ ", "https://github.com/Open330/somun.git",
  "github.com/Open330/somun", "www.github.com/Open330/somun/", "git@github.com:Open330/somun.git",
  "https://github.com/Open330/somun?tab=readme-ov-file#readme", "https://github.com/Open330/somun/tree/main/src", "https://github.com/Open330/somun/releases/tag/v1.0.0",
])("normalizes %s to the same repository", (input) => {
  expect(normalizeGithubTarget(input)).toBe("Open330/somun");
});
it.each(["https://github.com.evil.test/a/b", "github.com.evil.test/a/b", "https://gist.github.com/a/b", "https://github.com:8443/a/b", "https://github.com/", "https://github.com//b", "https://github.com/a//b", "https://github.com/search?q=x", "https://github.com/users/me/projects/1", "a/b/tree/main", "a/b?x=1", "a/..", "owner//repo", "", "https://user:pass@github.com/a/b"])("rejects unsupported GitHub input %s", (input) => {
  expect(normalizeGithubTarget(input)).toBeNull();
});
it.each(["Open330", "https://github.com/Open330", "https://github.com/Open330?tab=repositories", "https://github.com/orgs/Open330/repositories"])("preserves owner-wide collection for %s", (input) => expect(normalizeGithubTarget(input)).toBe("Open330"));
it("recognizes channel hosts without mistaking lookalikes or custom domains", () => {
  expect(publicationChannel("https://www.linkedin.com/posts/test")).toBe("linkedin");
  expect(publicationChannel("https://threads.com/@me/post/1")).toBe("threads");
  expect(publicationChannel("https://disquiet.io/@maker/products/tool")).toBe("disquiet");
  expect(publicationChannel("https://twitter.com/me/status/1")).toBe("x");
  expect(publicationChannel("https://linkedin.com.evil.test/post")).toBeUndefined();
  expect(publicationChannel("https://my.blog/post")).toBeUndefined();
});
it("classifies legacy collection errors without exposing their raw text", () => {
  expect(sourceError("No GitHub token. Install the GitHub App or set GITHUB_TOKEN.").kind).toBe("auth");
  expect(sourceError("GitHub /repos/me/a → 401").kind).toBe("auth");
  expect(sourceError("GitHub repository unavailable: me/a").kind).toBe("access");
  expect(sourceError("GitHub rate limit hit on /repos/me/a (reset 2026-10-01T00:00:00.000Z)")).toEqual({ kind: "rate", retryAt: "2026-10-01T00:00:00.000Z" });
  expect(sourceError("unrecognized private server response").kind).toBe("unknown");
});
