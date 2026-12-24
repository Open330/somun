// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../app/settings";
import App from "./App";

const { resources, post } = vi.hoisted(() => ({ resources: new Map<string, unknown>(), post: vi.fn() }));
vi.mock("./lib/api", async (original) => ({
  ...(await original<object>()),
  api: vi.fn(async () => ({})),
  useResource: (path: string | null) => ({ data: path ? resources.get(path) : undefined, reload: () => undefined }),
  post,
}));
vi.mock("./lib/auth/context", () => ({ useAuth: () => ({ enabled: false }) }));
vi.mock("./components/AccountWorkspace", () => ({
  AccountWorkspace: ({ children }: { children: (a: object) => unknown }) => children({}),
  WorkspacePicker: () => null,
}));
vi.mock("./components/WorkspaceStatus", () => ({
  useWorkspaceStatus: () => ({}),
  WorkStatusButton: () => null,
  WorkStatusPanel: () => null,
}));
vi.mock("./components/GenerationStatus", () => ({ GenerationStatus: () => null }));
vi.mock("./pages/candidate/ProfileBlock", () => ({ default: () => null }));
vi.mock("./pages/candidate/VideoBlock", () => ({ default: () => null }));
vi.mock("./pages/candidate/LaunchCheckBlock", () => ({ default: () => null }));
vi.mock("./pages/candidate/DraftPanel", () => ({ default: () => null }));
vi.mock("./pages/Settings", () => ({ default: () => createElement("h1", null, "설정 화면") }));

let answer: { resolve: (value: unknown) => void; reject: (error: Error) => void };
beforeEach(() => {
  resources.clear();
  resources.set("/settings", { ...DEFAULT_SETTINGS, llm: { provider: "local-agent" } });
  for (const id of [1, 2])
    resources.set(`/candidates/${id}`, {
      candidate: {
        id,
        title: `글감 ${id}`,
        type: "release",
        status: "drafted",
        evidence: { repo: "a/b", repoUrl: "https://example.test" },
      },
      judgments: [],
      consistency: [],
      told: [],
      publications: [],
      drafts: [{ id, channel: "x", lang: "ko", version: 1, status: "proposed", lint: [] }],
    });
  post.mockReset().mockImplementation(() => new Promise((resolve, reject) => (answer = { resolve, reject })));
});
afterEach(cleanup);

/** 글감 1의 메뉴에서 작업을 시작하고, 응답이 오기 전에 to로 옮긴다. */
const startThenGo = async (item: string, to: string | null) => {
  const router = createMemoryRouter([{ path: "*", element: createElement(App) }], { initialEntries: ["/c/1"] });
  const view = render(createElement(RouterProvider, { router }));
  await screen.findByRole("heading", { name: "글감 1" });
  fireEvent.click(view.container.querySelector(".cand-head [aria-haspopup]")!);
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: item })));
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  if (to) {
    await act(() => router.navigate(to));
    await screen.findByRole("heading", { name: to === "/c/2" ? "글감 2" : "설정 화면" });
  }
  const shown = () =>
    [...view.container.querySelectorAll(".toast, .inline-notice > span, .cand-head [role=alert]")].map((x) => x.textContent);
  return {
    fail: async () => (await act(async () => answer.reject(new Error("시험 오류"))), shown()),
    succeed: async (value: unknown = {}) => (await act(async () => answer.resolve(value)), shown()),
  };
};

const queued = { "x:ko": { queued: true } };
const requested = "초안 준비를 요청했습니다. 진행 상태에서 대기·완료·실패를 확인할 수 있습니다.";

for (const to of ["/settings", "/c/2"]) {
  it(`names the topic when a result arrives after moving to ${to}`, async () => {
    expect(await (await startThenGo("보류", to)).fail()).toEqual(["글감 1 — 작업을 완료하지 못했습니다. 시험 오류"]);
    cleanup();
    post.mockClear();
    expect(await (await startThenGo("보류", to)).succeed()).toEqual(["글감 1 — 보류했습니다"]);
    cleanup();
    post.mockClear();
    expect(await (await startThenGo("모든 채널 다시 쓰기", to)).fail()).toEqual(["글감 1 — 초안을 만들지 못했습니다. 시험 오류"]);
    cleanup();
    post.mockClear();
    expect(await (await startThenGo("모든 채널 다시 쓰기", to)).succeed(queued)).toEqual([`글감 1 — ${requested}`]);
  });
}

it("keeps results on the topic itself while it is open", async () => {
  expect(await (await startThenGo("보류", null)).succeed()).toEqual(["보류했습니다"]);
  cleanup();
  post.mockClear();
  expect((await (await startThenGo("보류", null)).fail()).join()).toMatch(/^작업을 완료하지 못했습니다\. 시험 오류/);
  cleanup();
  post.mockClear();
  expect(await (await startThenGo("모든 채널 다시 쓰기", null)).fail()).toEqual(["초안을 만들지 못했습니다. 시험 오류"]);
});
