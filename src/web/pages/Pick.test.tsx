// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InstallationRepo } from "@shared/types";
import Pick, { firstFilters } from "./Pick";

const mocks = vi.hoisted(() => ({ api: vi.fn(), post: vi.fn() }));
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  api: mocks.api,
  post: mocks.post,
  useResource: () => ({ data: { watch: { mode: "manual", recentDays: 30 } }, reload() {} }),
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
