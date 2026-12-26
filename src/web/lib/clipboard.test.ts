// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

const setClipboard = (value: unknown) => Object.defineProperty(navigator, "clipboard", { configurable: true, value });
const setExec = (value: unknown) => Object.defineProperty(document, "execCommand", { configurable: true, value });
/** 브라우저가 복사할 때 보내는 이벤트. 받은 쪽이 적은 글을 돌려준다. */
function fireCopy(): string {
  let text = "";
  const event = Object.assign(new Event("copy", { bubbles: true, cancelable: true }), {
    clipboardData: { setData: (_type: string, value: string) => (text = value) },
  });
  document.dispatchEvent(event);
  return text;
}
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
  let copied = "";
  setExec(() => {
    const field = document.activeElement as HTMLTextAreaElement;
    selected = field.value.slice(field.selectionStart, field.selectionEnd);
    copied = fireCopy();
    return true;
  });
  await copyText("첫 줄\n\nsecond 🎉");
  expect(copied).toBe("첫 줄\n\nsecond 🎉");
  expect(fireCopy()).toBe("");
  expect(selected).toBe("첫 줄\n\nsecond 🎉");
  expect(document.activeElement).toBe(button);
  expect(document.querySelector("textarea")).toBeNull();
});

it("fails instead of claiming success when the browser refuses", async () => {
  setExec(() => false);
  await expect(copyText("x")).rejects.toThrow();
  expect(document.querySelector("textarea")).toBeNull();
});

it("does not take the browser's word when something other than the text was copied", async () => {
  // 복사 이벤트 없이 true만 돌려주는 경우: 무엇이 복사됐는지 알 수 없다.
  setExec(() => true);
  await expect(copyText("x")).rejects.toThrow();
});
