// @vitest-environment jsdom
import { MemoryRouter, Link, useLocation } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JobProgress, ModelAvailability } from "@shared/types";
import { openWorkspaceStatus, useWorkspaceStatus, WorkStatusButton, WorkStatusPanel } from "./WorkspaceStatus";
const { jobs, availability, post } = vi.hoisted(() => ({
  jobs: { data: [] as JobProgress[], error: null as string | null, reload: vi.fn() },
  availability: { data: undefined as ModelAvailability | undefined, error: null as string | null, reload: vi.fn() },
  post: vi.fn(),
}));
vi.mock("../lib/api", () => ({ useResource: (path: string) => (path === "/jobs/status" ? jobs : availability), post }));
beforeEach(() => {
  jobs.data = [];
  jobs.error = null;
  availability.error = null;
  availability.data = {
    mode: "shared",
    checkedAt: Date.now(),
    models: [
      { purpose: "analysis", model: "base", state: "ready" },
      { purpose: "draft", model: "draft", state: "waiting", retryAt: Date.now() + 60000 },
    ],
  };
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function () {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: function () {
      this.removeAttribute("open");
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});
const job: JobProgress = {
  id: 1,
  kind: "draft",
  candidateId: 3,
  channel: "linkedin",
  lang: "ko",
  executor: "server",
  status: "claimed",
  createdAt: Date.now(),
};
function App() {
  const state = useWorkspaceStatus();
  const location = useLocation();
  return (
    <>
      <WorkStatusButton state={state} />
      <WorkStatusPanel state={state} candidates={[]} />
      <Link to="/settings">설정으로</Link>
      <span>{location.pathname}</span>
    </>
  );
}
const mount = () =>
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
it("shows the recent substitute model and observation time without claiming the configured model is available", () => {
  availability.data!.models = [
    { purpose: "draft", model: "gemini-3.7-flash", state: "substituted", answeredBy: "gemini-3.5-flash-lite", observedAt: Date.now() },
  ];
  mount();
  fireEvent.click(screen.getByRole("button", { name: /작업/ }));
  expect(screen.getByText(/최근 요청은 대체 모델로 응답/).textContent).toContain("gemini-3.5-flash-lite");
  expect(screen.getByText(/최근 요청은 대체 모델로 응답/).textContent).toContain("응답 기준");
  expect(screen.queryByText("요청 가능")).toBeNull();
  expect(screen.queryByText(/재시도 가능/)).toBeNull();
});
it("keeps running work visible across navigation and remount, grouping stages while retaining failures", () => {
  jobs.data = [
    job,
    { ...job, id: 2, kind: "digest", status: "done" },
    { ...job, id: 3, channel: "x", status: "failed", error: "provider failure" },
  ];
  const view = mount();
  expect(screen.getByRole("button", { name: /작업/ }).textContent).toContain("진행 1 · 실패 1");
  fireEvent.click(screen.getByText("설정으로"));
  expect(screen.getByText("/settings")).toBeTruthy();
  expect(screen.getByRole("button", { name: /작업/ }).textContent).toContain("초안 작성 · LinkedIn KO");
  fireEvent.click(screen.getByRole("button", { name: /작업/ }));
  expect(screen.getByRole("dialog", { name: "내 계정 작업" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "결과 보기" }).getAttribute("href")).toBe("/c/3");
  expect(screen.getByText("provider failure")).toBeTruthy();
  view.unmount();
  mount();
  expect(screen.getByRole("button", { name: /작업/ }).textContent).toContain("초안 작성 · LinkedIn KO");
});
it("refreshes persisted state while work runs even with the panel closed, and rechecks expired model cooldowns", () => {
  vi.useFakeTimers();
  jobs.data = [job];
  const view = mount();
  act(() => vi.advanceTimersByTime(5000));
  expect(jobs.reload).toHaveBeenCalledOnce();
  expect(availability.reload).toHaveBeenCalledOnce();
  jobs.data = [{ ...job, status: "done", finishedAt: Date.now() }];
  availability.data!.models[1] = { purpose: "draft", model: "draft", state: "ready" };
  view.rerender(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  act(() => vi.advanceTimersByTime(5000));
  expect(jobs.reload).toHaveBeenCalledOnce();
});
it("opens from the compact page notice, reports retry errors, and closes without hiding persisted work", async () => {
  jobs.data = [{ ...job, status: "failed", error: "quota" }];
  post.mockRejectedValue(new Error("offline"));
  mount();
  act(() => {
    openWorkspaceStatus();
  });
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("offline"));
  expect(post).toHaveBeenCalledWith("/jobs/1/retry");
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: /작업/ }).textContent).toContain("실패 1");
});
it("never renders cached availability as current after a failed refresh and offers a retry", () => {
  availability.error = "offline";
  mount();
  fireEvent.click(screen.getByRole("button", { name: /작업/ }));
  expect(screen.getByText("모델 이용 상태를 확인하지 못했습니다.")).toBeTruthy();
  expect(
    screen.queryByText("공유 모델의 현재 요청 가능 여부입니다. 계정별 남은 횟수가 아니며 제공사 응답에 따라 달라질 수 있습니다."),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "상태 다시 확인" }));
  expect(availability.reload).toHaveBeenCalledOnce();
});

it("shows the server-configured test exception and still displays real usage and queue limits", () => {
  availability.data!.sharedUsage = { used: 107, limit: null, pendingLimit: 20, resetAt: Date.now() + 60000 };
  mount();
  fireEvent.click(screen.getByRole("button", { name: /작업/ }));
  expect(screen.getByText("테스트 계정 · 일일 한도 없음 · 오늘 107회 · 대기·실행 최대 20개")).toBeTruthy();
  expect(screen.queryByText(/107\/null/)).toBeNull();
});

it.each([
  ["europe", /지금 접속한 지역\(EEA·영국·스위스\)/],
  ["unknown_region", /접속한 국가를 확인하지 못해/],
] as const)("never looks usable while the shared model is blocked (%s)", async (blocked, reason) => {
  jobs.data = [{ ...job, status: "failed", error: "x" }];
  availability.data = {
    ...availability.data!,
    blocked,
    sharedUsage: { used: 1, limit: 20, pendingLimit: 5, resetAt: Date.now() + 60000 },
    models: [
      { purpose: "analysis", model: "base", state: "ready", observedAt: Date.now() },
      { purpose: "draft", model: "draft", state: "waiting", retryAt: Date.now() + 60000 },
    ],
  };
  render(<App />, { wrapper: MemoryRouter });
  const button = screen.getByRole("button", { name: /^작업/ });
  expect(button.textContent).toContain("공유 모델 사용 불가");
  expect(button.textContent).not.toContain("요청 가능");
  fireEvent.click(button);
  const section = screen.getByRole("region", { name: "모델 이용 상태" });
  expect(section.textContent).toMatch(reason);
  expect(section.textContent).not.toMatch(/요청 가능|재시도 가능|응답 기준|오늘 공유 모델 실행/);
  expect((screen.getByRole("button", { name: "다시 시도" }) as HTMLButtonElement).disabled).toBe(true);
  const link = screen.getByRole("link", { name: "본인 AI 키 넣기" });
  expect(link.getAttribute("href")).toBe("/settings?tab=model");
  fireEvent.click(link);
  await waitFor(() => expect(document.querySelector("dialog")!.open).toBe(false));
});

it("tells the person whose Claude a retry runs on, and only when it is theirs", () => {
  const { container, rerender } = render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  expect(container.querySelector("[data-own-model]")).toBeNull();
  availability.data = { ...availability.data!, mode: "user", ownClaude: "anthropic" };
  rerender(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  expect(container.querySelector("[data-own-model]")?.textContent).toContain("본인 Anthropic 계정");
});
