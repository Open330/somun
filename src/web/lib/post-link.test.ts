import { expect, it } from "vitest";
import { postLink } from "./post-link";

it.each([
  ["", ""],
  ["  ", ""],
  [" https://x.com/me/status/1 ", "https://x.com/me/status/1"],
  ["x.com/me/status/1", "https://x.com/me/status/1"],
  ["www.threads.com/@me/post/a", "https://www.threads.com/@me/post/a"],
  ["올렸어요", null],
  ["javascript:alert(1)", null],
  ["ftp://x.com/a", null],
])("reads the post link %j as %j", (typed, link) => expect(postLink(typed)).toBe(link));
