// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InstallationRepo, ModelAvailability } from "@shared/types";
import Pick, { firstFilters } from "./Pick";

const mocks = vi.hoisted(() => ({ api: vi.fn(), post: vi.fn(), mode: "shared" as ModelAvailability["mode"] }));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  api: mocks.api,
  post: mocks.post,
  useResource: (path: string) => ({
    data: path === "/model-availability" ? { mode: mocks.mode, models: [] } : { watch: { mode: "manual", recentDays: 30 } },
    reload() {},
  }),
}));

const DAY = 86_400_000;
const repo = (fullName: string, days: number, rest: Partial<InstallationRepo> = {}): InstallationRepo => ({
  fullName,
  pushedAt: Date.now() - days * DAY,
  stars: 0,
  fork: false,
  archived: false,
  isPrivate: false,
  watched: false,
  ...rest,
});
const mount = () => render(<Pick />, { wrapper: MemoryRouter });
beforeEach(() => {
  mocks.api.mockReset();
  mocks.mode = "shared";
  window.history.replaceState(null, "", "/github/pick?installation_id=7");
});
afterEach(cleanup);

it("shows and preselects the only allowed repository even if it is old", async () => {
  mocks.api.mockResolvedValue([repo("me/old", 400)]);
  mount();
  expect(((await screen.findByRole("checkbox", { name: /me\/old/ })) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("button", { name: "1개 지켜보기" }) as HTMLButtonElement).disabled).toBe(false);
});

it("starts with the narrowest filters that show something", () => {
  expect(firstFilters([repo("a/new", 3), repo("a/old", 400)])).toEqual({ recent: 30, hideForks: true, hideArchived: true });
  expect(firstFilters([repo("a/mid", 60), repo("a/fork", 1, { fork: true })])).toEqual({ recent: 90, hideForks: true, hideArchived: true });
  expect(firstFilters([repo("a/fork", 1, { fork: true })])).toEqual({ recent: 30, hideForks: false, hideArchived: true });
  expect(firstFilters([repo("a/gone", 900, { archived: true })])).toEqual({ recent: 0, hideForks: false, hideArchived: false });
});

it("keeps watched repositories visible so they can be removed, and does not preselect among several", async () => {
  mocks.api.mockResolvedValue([repo("me/new", 1), repo("me/watched", 400, { watched: true }), repo("me/old", 400)]);
  mount();
  expect(((await screen.findByRole("checkbox", { name: /me\/watched/ })) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("checkbox", { name: /me\/new/ }) as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole("checkbox", { name: /me\/old/ })).toBeNull();
});

it("explains an installation without repositories instead of blaming the filters", async () => {
  mocks.api.mockResolvedValue([]);
  mount();
  expect(await screen.findByText("아직 허용한 저장소가 없습니다")).toBeTruthy();
  expect(screen.queryByText(/필터를 풀어/)).toBeNull();
  mocks.api.mockResolvedValue([repo("me/now", 1)]);
  fireEvent.click(screen.getByRole("button", { name: "다시 확인" }));
  expect(await screen.findByRole("checkbox", { name: /me\/now/ })).toBeTruthy();
});

it("lets the user retry or leave when the list fails to load", async () => {
  mocks.api.mockRejectedValueOnce(new Error("502"));
  mount();
  expect(await screen.findByText("저장소 목록을 불러오지 못했습니다")).toBeTruthy();
  expect(screen.getByRole("link", { name: "연결 관리로 돌아가기" }).getAttribute("href")).toBe("/connectors");
  mocks.api.mockResolvedValue([repo("me/back", 1)]);
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  expect(await screen.findByRole("checkbox", { name: /me\/back/ })).toBeTruthy();
});

it("points back to connections when the address has no installation", () => {
  window.history.replaceState(null, "", "/github/pick");
  mount();
  expect(screen.getByRole("link", { name: "연결 관리로 돌아가기" })).toBeTruthy();
  expect(mocks.api).not.toHaveBeenCalled();
});

it("can remove the last watched repository", async () => {
  mocks.api.mockResolvedValue([repo("me/watched", 400, { watched: true }), repo("me/new", 1)]);
  mocks.post.mockResolvedValue({ count: 0 });
  mount();
  fireEvent.click(await screen.findByRole("checkbox", { name: /me\/watched/ }));
  fireEvent.click(screen.getByRole("button", { name: "0개 지켜보기" }));
  expect(await screen.findByText(/모두 뺐습니다/)).toBeTruthy();
  expect(mocks.post).toHaveBeenCalledWith("/github/installations/7/watch", { repos: [] });
});

it("keeps the save button after the list and leaves a failed save on screen", async () => {
  mocks.api.mockResolvedValue([repo("me/a", 1), repo("me/b", 1)]);
  mocks.post.mockRejectedValueOnce(new Error("HTTP 500"));
  mount();
  const row = await screen.findByRole("checkbox", { name: /me\/b/ });
  expect(screen.getByText("지켜볼 저장소를 골라 주세요.")).toBeTruthy();
  fireEvent.click(row);
  const save = screen.getByRole("button", { name: "1개 지켜보기" }) as HTMLButtonElement;
  expect(row.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(save);
  expect((await screen.findByRole("alert")).textContent).toContain("HTTP 500");
  expect(save.disabled).toBe(false);
  mocks.post.mockResolvedValue({ count: 1 });
  fireEvent.click(save);
  expect(await screen.findByText(/첫 확인을 시작했습니다/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(save.disabled).toBe(true);
});

it("does not pull the user back after they moved on by themselves", async () => {
  mocks.api.mockResolvedValue([repo("me/a", 1)]);
  mocks.post.mockResolvedValue({ count: 1 });
  const Where = () => <output>{useLocation().pathname}</output>;
  render(
    <MemoryRouter initialEntries={["/github/pick"]}>
      <Where />
      <Link to="/settings">go</Link>
      <Routes>
        <Route path="/github/pick" element={<Pick />} />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "1개 지켜보기" }));
  await screen.findByText(/첫 확인을 시작했습니다/);
  fireEvent.click(screen.getByRole("link", { name: "go" }));
  await new Promise((r) => setTimeout(r, 1000));
  expect(screen.getByRole("status").textContent).toBe("/settings");
});

it("puts the search field right above the list, holds the list height while searching, and closes the keyboard on Enter", async () => {
  mocks.api.mockResolvedValue([repo("me/one", 1), repo("me/two", 1)]);
  mount();
  const search = (await screen.findByRole("searchbox", { name: "검색" })) as HTMLInputElement;
  const list = search.nextElementSibling!;
  expect(list.querySelectorAll(".pick-row")).toHaveLength(2);
  expect(list.className).toBe("");
  search.focus();
  fireEvent.change(search, { target: { value: "two" } });
  expect(list.querySelectorAll(".pick-row")).toHaveLength(1);
  expect(list.className).toBe("pick-found");
  fireEvent.keyDown(search, { key: "Enter", isComposing: true });
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "Enter" });
  expect(document.activeElement).not.toBe(search);
});

it("folds the filters on a phone but still names the active ones", async () => {
  mocks.api.mockResolvedValue([repo("me/one", 1), repo("me/two", 1)]);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  try {
    mount();
    const summary = (await screen.findByText("필터")).closest("summary")!;
    expect(summary.closest("details")!.open).toBe(false);
    expect(summary.textContent).toContain("최근 30일 갱신 · 포크 제외 · 아카이브 제외");
    fireEvent.click(screen.getByRole("button", { name: "전체", hidden: true }));
    expect(summary.textContent).toContain("전체 · 포크 제외");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("nudges the scroll once after the keyboard closes, not when the address bar moves", async () => {
  const view = Object.assign(new EventTarget(), { height: 714, scale: 1 });
  const by = vi.fn();
  vi.stubGlobal("visualViewport", view);
  vi.stubGlobal("innerHeight", 714);
  vi.stubGlobal("scrollBy", by);
  try {
    mocks.api.mockResolvedValue([repo("me/new", 1)]);
    const { unmount } = mount();
    await screen.findByRole("checkbox", { name: /me\/new/ });
    const resize = (height: number) => {
      view.height = height;
      view.dispatchEvent(new Event("resize"));
    };
    resize(674);
    resize(714);
    resize(411);
    expect(by).not.toHaveBeenCalled();
    resize(714);
    await vi.waitFor(() => expect(by).toHaveBeenCalledTimes(2));
    expect(by.mock.calls.reduce((sum, [to]) => sum + to.top, 0)).toBe(0);
    resize(714);
    unmount();
    resize(411);
    resize(714);
    expect(by).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

const PRIVATE = "비공개 저장소는 설정에서 본인 AI 키를 넣거나 로컬 에이전트를 골라야 분석됩니다.";
it("says a private repository needs an own key only while one is selected, and still lets it be saved", async () => {
  mocks.api.mockResolvedValue([repo("me/open", 1), repo("me/secret", 1, { isPrivate: true })]);
  mount();
  fireEvent.click(await screen.findByRole("checkbox", { name: /me\/open/ }));
  expect(screen.queryByText(PRIVATE)).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /me\/secret/ }));
  expect(screen.getByText(PRIVATE).getAttribute("role")).toBe("status");
  expect((screen.getByRole("button", { name: "2개 지켜보기" }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("checkbox", { name: /me\/secret/ }));
  expect(screen.queryByText(PRIVATE)).toBeNull();
});

it.each(["user", "local"] as const)("does not warn about private repositories for a %s model", async (mode) => {
  mocks.mode = mode;
  mocks.api.mockResolvedValue([repo("me/secret", 1, { isPrivate: true })]);
  mount();
  expect(((await screen.findByRole("checkbox", { name: /me\/secret/ })) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByText(PRIVATE)).toBeNull();
});
