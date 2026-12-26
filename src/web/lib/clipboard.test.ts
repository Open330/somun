// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

const setClipboard = (value: unknown) => Object.defineProperty(navigator, "clipboard", { configurable: true, value });
const setExec = (value: unknown) => Object.defineProperty(document, "execCommand", { configurable: true, value });
beforeEach(() => setClipboard(undefined));
afterEach(() => {
  document.body.replaceChildren();
  setExec(undefined);
});

it("uses the browser clipboard when there is one", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  setClipboard({ writeText });
  await copyText("hello");
  expect(writeText).toHaveBeenCalledWith("hello");
});

it("copies the whole text on a plain http address, then restores focus and leaves nothing behind", async () => {
  const button = document.createElement("button");
  document.body.append(button);
  button.focus();
  let selected = "";
  setExec(() => {
    const field = document.activeElement as HTMLTextAreaElement;
    selected = field.value.slice(field.selectionStart, field.selectionEnd);
    return true;
  });
  await copyText("첫 줄\n\nsecond 🎉");
  expect(selected).toBe("첫 줄\n\nsecond 🎉");
  expect(document.activeElement).toBe(button);
  expect(document.querySelector("textarea")).toBeNull();
});

it("fails instead of claiming success when the browser refuses", async () => {
  setExec(() => false);
  await expect(copyText("x")).rejects.toThrow();
  expect(document.querySelector("textarea")).toBeNull();
});
