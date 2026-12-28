// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
import Connectors from "./Connectors";
import Inbox from "./Inbox";
import Voice from "./Voice";

const { resources, post, patch, seen } = vi.hoisted(() => ({
  resources: new Map<string, unknown>(),
  post: vi.fn(),
  patch: vi.fn(),
  seen: vi.fn(),
}));
vi.mock("../lib/api", async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import("../lib/api")>()).ApiError,
  useResource: (path: string) => ({ data: resources.get(path), reload() {} }),
  post,
  patch,
  del: vi.fn(),
}));
beforeEach(() => {
  resources.clear();
  resources.set("/jobs/status", []);
  post.mockReset();
  patch.mockReset().mockResolvedValue(undefined);
  seen.mockReset();
  // jsdom에는 없는 함수. 무엇을 화면으로 불러왔는지만 본다. 최신 Chromium처럼 Promise를 돌려준다.
  Element.prototype.scrollIntoView = function (this: Element) {
    seen(this.textContent);
    return Promise.resolve() as unknown as void;
  };
  resources.set("/settings", { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, credentialsConfigured: true } });
  resources.set("/connectors", { github: { installations: [] }, sessions: { sessionCount14d: 0 } });
  resources.set("/sources", [{ id: 1, kind: "github", targets: ["a/b"], enabled: true }]);
  const evidence = { highlights: [], links: [] };
  resources.set("/candidates", [{ id: 1, title: "v1", repo: "a/b", type: "release", status: "new", updatedAt: 1, evidence }]);
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});
const show = (page: Parameters<typeof createElement>[0]) => render(createElement(MemoryRouter, null, createElement(page)));

it("brings a failed draft request into view, but stays put when it was accepted", async () => {
  show(Inbox);
  post.mockResolvedValueOnce({});
  fireEvent.click(screen.getByRole("button", { name: "초안 준비" }));
  await screen.findByText(/초안 준비를 요청했습니다/);
  expect(seen).not.toHaveBeenCalled();
  post.mockRejectedValueOnce(new Error("서비스에 문제가 생겼습니다"));
  await waitFor(() => fireEvent.click(screen.getByRole("button", { name: "초안 준비" })));
  await screen.findByRole("alert");
  await waitFor(() => expect(seen).toHaveBeenCalledWith(expect.stringContaining("요청하지 못했습니다.")));
});

it("brings a connection result into view unless the source itself shows it", async () => {
  show(Connectors);
  fireEvent.click(screen.getByRole("button", { name: "일시 중지" }));
  await waitFor(() => expect(post).toHaveBeenCalled());
  await waitFor(() => expect(document.querySelector(".inline-notice")).toBeTruthy());
  expect(seen).not.toHaveBeenCalled();
  post.mockRejectedValueOnce(new Error("서비스에 문제가 생겼습니다"));
  fireEvent.click(screen.getByRole("button", { name: "일시 중지" }));
  await screen.findByRole("alert");
  await waitFor(() => expect(seen).toHaveBeenCalledWith(expect.stringContaining("연결을 변경하지 못했습니다.")));
});

it("brings the reason for a failed save into view, then removes it when the next try works", async () => {
  resources.set("/examples", []);
  render(createElement(RouterProvider, { router: createMemoryRouter([{ path: "/", element: createElement(Voice) }]) }));
  fireEvent.click(screen.getByRole("button", { name: "예시 직접 추가" }));
  fireEvent.change(screen.getByPlaceholderText("내가 실제로 올렸거나 올리고 싶은 문장"), { target: { value: "합성 예시" } });
  post.mockRejectedValueOnce(new Error("서비스에 문제가 생겼습니다"));
  fireEvent.click(screen.getByRole("button", { name: "추가" }));
  expect((await screen.findByRole("alert")).textContent).toContain("저장하지 못했습니다.");
  await waitFor(() => expect(seen).toHaveBeenCalledWith(expect.stringContaining("저장하지 못했습니다.")));
  post.mockResolvedValueOnce({});
  fireEvent.click(screen.getByRole("button", { name: "추가" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByRole("button", { name: "예시 직접 추가" })).toBeTruthy();
});
