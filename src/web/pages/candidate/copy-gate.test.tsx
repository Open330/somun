// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Draft, Evidence } from "@shared/types";
import DraftPanel from "./DraftPanel";

const { post, seen } = vi.hoisted(() => ({ post: vi.fn(), seen: vi.fn() }));
vi.mock("../../lib/api", async (original) => ({ ...(await original<object>()), post }));
vi.mock("../../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../../lib/useDraftReview", () => ({ useDraftReview: () => async () => undefined }));

const source = { kind: "readme", ref: "README", excerpts: ["Incremental backups are not supported."] };
const draft = {
  id: 1,
  candidateId: 1,
  channel: "x",
  lang: "ko",
  purpose: "introduction",
  version: 1,
  body: "매일 밤 백업합니다.",
  lint: [],
  status: "proposed",
  model: "m",
  createdAt: 1,
  updatedAt: 1,
  conditionReview: { required: true, revision: "r1", sources: [source] },
} as unknown as Draft;
const evidence = { repo: "a/b", repoUrl: "https://github.com/a/b", readmeExcerpt: source.excerpts[0] } as unknown as Evidence;
const show = (drafts = [draft], from = evidence) => {
  const props = { cid: 1, channel: "x", lang: "ko", busy: false, evidence: from } as const;
  const panel = <DraftPanel {...props} drafts={drafts} langs={["ko"]} onLang={vi.fn()} onRedraft={async () => true} showToast={vi.fn()} />;
  return render(<RouterProvider router={createMemoryRouter([{ path: "/", element: panel }])} />);
};
const copy = () => screen.getByRole("button", { name: "초안 복사" });
const review = () => screen.getByRole("region", { name: "원문 조건 확인" });

beforeEach(() => {
  post.mockReset();
  seen.mockReset();
  // jsdom에는 없는 함수. 무엇을 화면으로 불러왔는지만 본다.
  Element.prototype.scrollIntoView = function (this: Element) {
    seen(this);
  };
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

it("takes a stopped copy to the confirmation, every time it is pressed", () => {
  show();
  const panel = review().closest("details")!;
  panel.removeAttribute("open");
  fireEvent.click(copy());
  expect(seen).toHaveBeenLastCalledWith(review());
  expect(document.activeElement).toBe(review());
  expect(panel.open).toBe(true);
  expect(review().textContent).toContain("원문 조건을 확인한 뒤 복사해 주세요.");
  fireEvent.click(copy());
  expect(seen).toHaveBeenCalledTimes(2);
  expect(post).not.toHaveBeenCalled();
});

it("does not jump again when an older version was opened in between", () => {
  show([draft, { ...draft, id: 2, version: 2, body: "새 글입니다." }]);
  fireEvent.click(copy());
  expect(seen).toHaveBeenCalledTimes(1);
  const version = screen.getByRole("combobox", { name: "버전" });
  fireEvent.change(version, { target: { value: "1" } });
  fireEvent.change(screen.getByRole("combobox", { name: "버전" }), { target: { value: "2" } });
  expect(seen).toHaveBeenCalledTimes(1);
});

it("shows a blog post's condition once, without repository names", () => {
  const post = { ...source, kind: "release", ref: "" };
  const blog = { repo: "blog:blog.test", repoUrl: "https://blog.test/1", readmeExcerpt: "x", releaseNotes: "x" } as unknown as Evidence;
  show([{ ...draft, conditionReview: { ...draft.conditionReview!, sources: [source, post] } } as Draft], blog);
  expect(review().querySelectorAll(".evidence-condition-excerpts")).toHaveLength(1);
  expect(review().textContent).not.toMatch(/README|릴리스/);
});

it("returns to the copy button once the conditions are confirmed", async () => {
  post.mockResolvedValue({ ...draft.conditionReview, confirmedAt: 5 });
  show();
  fireEvent.click(copy());
  fireEvent.click(screen.getByRole("button", { name: "원문 조건을 확인했습니다" }));
  await waitFor(() => expect(document.activeElement).toBe(copy()));
  expect(seen).toHaveBeenLastCalledWith(copy());
  expect(screen.queryByRole("alert")).toBeNull();
});

it("does not move someone who confirms without having pressed copy", async () => {
  post.mockResolvedValue({ ...draft.conditionReview, confirmedAt: 5 });
  show();
  fireEvent.click(screen.getByRole("button", { name: "원문 조건을 확인했습니다" }));
  await waitFor(() => expect(copy()).toHaveProperty("disabled", false));
  expect(seen).not.toHaveBeenCalled();
});

it("shows a failure that appears above the button", async () => {
  post.mockRejectedValue(new Error("offline"));
  show();
  fireEvent.click(screen.getByRole("button", { name: "원문 조건을 확인했습니다" }));
  const alert = await screen.findByRole("alert");
  // 알림이 그려진 뒤의 effect가 화면을 옮긴다. 느린 기기에서는 알림을 찾은 때보다 늦다.
  await waitFor(() => expect(seen).toHaveBeenLastCalledWith(alert));
});

it("shows the finished post and copy first, and copies a checked post in one press", async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const checked = { ...draft, conditionReview: { required: false, autoChecked: true, revision: "r1", sources: [source] } } as Draft;
  post.mockImplementation(async (_url, input: { markCopied: boolean }) => ({
    ...checked,
    status: input.markCopied ? "copied" : "proposed",
  }));
  show([checked]);
  const panel = screen.getByText("Claude가 자료와 대조함").closest("details")!;
  expect(panel.open).toBe(false);
  expect(copy().compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(copy());
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(draft.body));
  expect(seen).not.toHaveBeenCalled();
});
