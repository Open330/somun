// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
import { ApiError } from "../lib/api";
import Candidate from "./Candidate";
import Inbox from "./Inbox";

/** 공유 모델을 쓸 수 없을 때: 이유를 한 번 알리고 거절될 생성 버튼만 끈다. 이미 만든 글로 하는 일은 그대로 된다. */
const { resources, post } = vi.hoisted(() => ({ resources: new Map<string, unknown>(), post: vi.fn() }));
vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  post,
  useResource: (path: string) => ({ data: resources.get(path), error: null, reload() {} }),
}));
vi.mock("../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));

const evidence = { repo: "a/b", repoUrl: "https://example.test/a/b", highlights: ["Kept summary"] };
const candidate = { id: 1, repo: "a/b", title: "Story", type: "release", status: "new", evidence, updatedAt: 1 };
const draft = {
  id: 1,
  candidateId: 1,
  channel: "x",
  lang: "ko",
  version: 1,
  title: null,
  body: "Kept draft",
  status: "proposed",
  lint: [],
  model: "m",
  createdAt: 1,
  updatedAt: 1,
};
const judgment = { id: 1, decision: "ask", total: 2, scores: {}, reasoning: "Low", model: "m", createdAt: 1 };
const detail = (extra: object = {}) => ({
  candidate,
  judgments: [],
  drafts: [],
  publications: [],
  signals: [],
  told: [],
  consistency: [],
  ...extra,
});
const PRIVATE = /비공개 저장소의 글감은 공유 모델로/;
const EUROPE = /지금 접속한 지역\(EEA·영국·스위스\)/;
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const item = (name: string) => screen.getByRole("menuitem", { name }) as HTMLButtonElement;
const show = (component: Parameters<typeof createElement>[0], path = "/", route = "*") =>
  render(
    createElement(RouterProvider, {
      router: createMemoryRouter([{ path: route, element: createElement(component) }], { initialEntries: [path] }),
    }),
  );
const open = (extra: object, blocked?: string) => {
  resources.set("/candidates/1", detail(extra));
  resources.set("/model-availability", { mode: "shared", blocked, models: [] });
  show(Candidate, "/c/1", "/c/:id");
};
beforeEach(() => {
  resources.clear();
  post.mockReset().mockResolvedValue({});
  resources.set("/candidates", [candidate]);
  resources.set("/sources", []);
  resources.set("/settings", { ...DEFAULT_SETTINGS, channelLangs: { x: ["ko"] } });
  resources.set("/jobs/status", []);
});
afterEach(cleanup);

it("explains a private repository once and turns off only what the server would refuse", () => {
  open({ sharedBlocked: "private", judgments: [judgment] }, "europe");
  expect(screen.getAllByText(PRIVATE)).toHaveLength(1);
  expect(screen.queryByText(EUROPE)).toBeNull();
  expect(screen.getAllByRole("link", { name: "본인 AI 키 넣기" }).map((l) => l.getAttribute("href"))).toEqual(["/settings?tab=model"]);
  for (const name of ["그래도 초안 쓰기", "초안 쓰기", "서비스 처음 소개하기", "변경 소식으로 쓰기"]) {
    expect(button(name).disabled).toBe(true);
    expect(button(name).title).toMatch(PRIVATE);
  }
  expect((screen.getByText("프로필 만들기") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button("더 보기"));
  expect(item("다시 분석하기").disabled).toBe(true);
  expect(item("모든 채널 다시 쓰기").disabled).toBe(true);
  expect(item("보류").disabled).toBe(false);
  expect(item("글감 아님으로 보관").disabled).toBe(false);
});

it.each([
  ["private", { sharedBlocked: "private" }, undefined, PRIVATE],
  ["europe", {}, "europe", EUROPE],
  ["unknown region", {}, "unknown_region", /접속한 국가를 확인하지 못해/],
] as const)("keeps the existing draft usable when blocked (%s)", (_, extra, blocked, reason) => {
  open({ ...extra, drafts: [draft] }, blocked);
  expect(screen.getAllByText(reason)).toHaveLength(1);
  expect(screen.getAllByText("Kept draft").length).toBeGreaterThan(0);
  expect(screen.getByText("Kept summary")).toBeTruthy();
  expect(button("다시 쓰기").disabled).toBe(true);
  fireEvent.keyDown(document.body, { key: "r" });
  expect(screen.queryByRole("button", { name: "같은 문체로 다시 쓰기" })).toBeNull();
  expect(button("초안 복사").disabled).toBe(false);
  expect(button(/^게시했어요/).disabled).toBe(false);
  fireEvent.click(button("수정"));
  expect(screen.getByRole("textbox", { name: "초안 본문" })).toBeTruthy();
});

it("shows nothing and keeps generation on when the shared model can be used", () => {
  open({ drafts: [draft] });
  expect(screen.queryByRole("link", { name: "본인 AI 키 넣기" })).toBeNull();
  expect(button("다시 쓰기").disabled).toBe(false);
  fireEvent.keyDown(document.body, { key: "r" });
  expect(button("같은 문체로 다시 쓰기").disabled).toBe(false);
});

it("explains the region on the story list and turns off preparing a draft", () => {
  resources.set("/model-availability", { mode: "shared", blocked: "europe", models: [] });
  show(Inbox);
  expect(screen.getAllByText(EUROPE)).toHaveLength(1);
  expect(screen.getByRole("link", { name: "본인 AI 키 넣기" }).getAttribute("href")).toBe("/settings?tab=model");
  expect(button("초안 준비").disabled).toBe(true);
  expect(button("초안 준비").title).toMatch(EUROPE);
});

it("shows the server's reason and the model settings when a private story is refused", async () => {
  post.mockRejectedValue(new ApiError("Refused by the server", 409));
  show(Inbox);
  fireEvent.click(button("초안 준비"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Refused by the server"));
  expect(screen.getByRole("alert").querySelector("a")!.getAttribute("href")).toBe("/settings?tab=model");
});

it("asks once for the 18+ check and keeps generation off until then", async () => {
  open({ judgments: [judgment], drafts: [draft] }, "age");
  expect(screen.getByText(/공유 모델은 만 18세 이상만/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "본인 AI 키 넣기" }).getAttribute("href")).toBe("/settings?tab=model");
  post.mockRejectedValueOnce(new ApiError("down", 503));
  fireEvent.click(button("만 18세 이상입니다"));
  expect((await screen.findByRole("alert")).textContent).toContain("저장하지 못했습니다");
  post.mockResolvedValueOnce({});
  fireEvent.click(button("만 18세 이상입니다"));
  await waitFor(() => expect(post).toHaveBeenLastCalledWith("/shared-model/adult", { confirmed: true }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
