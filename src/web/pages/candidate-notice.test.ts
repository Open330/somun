// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
import { post } from "../lib/api";
import Candidate from "./Candidate";

const { resources, toasts } = vi.hoisted(() => ({ resources: new Map<string, unknown>(), toasts: [] as ((m: string) => void)[] }));
vi.mock("../lib/api", () => ({ useResource: (path: string) => ({ data: resources.get(path), reload: () => undefined }), post: vi.fn() }));
vi.mock("../components/GenerationStatus", () => ({ GenerationStatus: () => null }));
vi.mock("./candidate/ProfileBlock", () => ({ default: () => null }));
vi.mock("./candidate/VideoBlock", () => ({ default: () => null }));
vi.mock("./candidate/LaunchCheckBlock", () => ({ default: () => null }));
vi.mock("./candidate/DraftPanel", () => ({
  default: ({ showToast }: { showToast: (m: string) => void }) => {
    toasts.push(showToast);
    return null;
  },
}));
afterEach(cleanup);

// 글감을 옮겨도 Candidate와 알림은 그대로라, 앞 글감의 복사 결과가 지금 글감의 것처럼 보일 수 있다.
it("adds the candidate title to a result that arrives after moving to another candidate", async () => {
  resources.set("/settings", DEFAULT_SETTINGS);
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
  const router = createMemoryRouter([{ path: "/c/:id", element: createElement(Candidate) }], { initialEntries: ["/c/1"] });
  render(createElement(RouterProvider, { router }));
  await waitFor(() => expect(toasts.length).toBeGreaterThan(0));
  const fromFirst = toasts.at(-1)!;
  act(() => fromFirst("복사했습니다."));
  expect(screen.getByText("복사했습니다.")).toBeTruthy();
  await act(() => router.navigate("/c/2"));
  await waitFor(() => expect(screen.getByRole("heading", { name: "글감 2" })).toBeTruthy());
  act(() => fromFirst("X · KO 글을 복사했습니다."));
  expect(screen.getByText("글감 1 — X · KO 글을 복사했습니다.")).toBeTruthy();
});

// 잠깐 뜨는 알림은 읽기 전에 사라진다. 이 글감에 머무는 동안의 실패는 화면에 남아야 한다.
it("keeps the reason on the page when restoring, drafting or analysing again fails", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    resources.set("/settings", { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, credentialsConfigured: true } });
    resources.set("/candidates/3", {
      candidate: {
        id: 3,
        title: "글감 3",
        type: "release",
        status: "deferred",
        evidence: { repo: "a/b", repoUrl: "https://example.test" },
      },
      judgments: [{ decision: "defer", total: 3, scores: {}, reasoning: "", model: "synthetic", createdAt: 1 }],
      consistency: [],
      told: [],
      publications: [],
      drafts: [],
    });
    const router = createMemoryRouter([{ path: "/c/:id", element: createElement(Candidate) }], { initialEntries: ["/c/3"] });
    render(createElement(RouterProvider, { router }));
    const press = async (role: string, name: string) => {
      vi.mocked(post).mockRejectedValueOnce(new Error("잠시 뒤 다시 시도해 주세요."));
      await act(async () => void fireEvent.click(screen.getByRole(role, { name })));
      await act(() => vi.advanceTimersByTimeAsync(6000));
    };
    await press("button", "글감으로 복원");
    expect(screen.getByRole("alert").textContent).toContain("복원하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
    expect(screen.queryByRole("link", { name: "모델 설정 확인" })).toBeNull();
    await press("button", "그래도 초안 쓰기");
    expect(screen.getByRole("alert").textContent).toContain("요청하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
    expect((screen.getByRole("button", { name: "그래도 초안 쓰기" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "안내 닫기" }));
    fireEvent.click(document.querySelector("[aria-haspopup=menu]")!);
    await press("menuitem", "다시 분석하기");
    expect(screen.getByRole("alert").textContent).toContain("작업을 완료하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
  } finally {
    vi.useRealTimers();
  }
});
