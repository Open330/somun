// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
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
