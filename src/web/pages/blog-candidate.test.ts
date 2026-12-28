// @vitest-environment jsdom
import { createElement, useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Draft } from "../../shared/types";
import { DEFAULT_SETTINGS } from "../../app/settings";
import Candidate from "./Candidate";
import Connectors from "./Connectors";
import Inbox from "./Inbox";

const { resources, post } = vi.hoisted(() => ({ resources: new Map<string, unknown>(), post: vi.fn() }));
vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  post,
  useResource: (path: string) => ({ data: resources.get(path), reload: vi.fn() }),
}));
vi.mock("../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));
const show = (component: ReturnType<typeof createElement>, path = "/", route = "*") =>
  render(createElement(RouterProvider, { router: createMemoryRouter([{ path: route, element: component }], { initialEntries: [path] }) }));

const evidence = { repo: "blog:blog.test", repoUrl: "https://blog.test/p/1", description: "글", releaseNotes: "Blog post: 글\n\n내용" };
const candidate = {
  id: 1,
  repo: "blog:blog.test",
  title: "글",
  type: "blog",
  key: "k",
  status: "new",
  evidence,
  createdAt: 1,
  updatedAt: 1,
};
const draft = { id: 9, candidateId: 1, channel: "x", lang: "ko", version: 1, body: "초안", lint: [], status: "proposed", model: "m" };
const job = { id: 3, kind: "judge", candidateId: 1, repo: "blog:blog.test", status: "pending", createdAt: 1 };
beforeEach(() => {
  resources.clear();
  post.mockReset().mockResolvedValue({});
  resources.set("/candidates", [candidate]);
  resources.set("/sources", []);
  resources.set("/settings", DEFAULT_SETTINGS);
  resources.set("/connectors", { github: { installations: [] }, sessions: { sessionCount14d: 0, sources: [] } });
});
afterEach(cleanup);

it("connects a blog typed without https://", async () => {
  show(createElement(Connectors));
  const button = screen.getByRole("button", { name: "블로그 연결" });
  expect(button).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("블로그 주소 또는 RSS 주소"), { target: { value: " blog.test " } });
  fireEvent.click(button);
  await waitFor(() => expect(post).toHaveBeenCalledWith("/sources", { kind: "blog", targets: ["https://blog.test"], enabled: true }));
});

it("shows the blog address and a waiting state while the draft is being prepared", () => {
  resources.set("/candidates", [{ ...candidate, evidence: { ...evidence, highlightsAt: 1 } }]);
  resources.set("/jobs/status", [job]);
  const { container } = show(createElement(Inbox));
  const row = container.querySelector(".story-row")!;
  expect(row.textContent).toContain("blog.test");
  expect(row.textContent).toContain("초안 준비 중");
  expect(row.textContent).not.toMatch(/판단 결과 없음|blog:/);
});

it("does not offer to prepare the same story twice while it is queued", () => {
  resources.set("/jobs/status", [{ ...job, kind: "digest" }]);
  show(createElement(Inbox));
  expect(screen.queryByRole("button", { name: "초안 준비" })).toBeNull();
  cleanup();
  resources.set("/jobs/status", []);
  show(createElement(Inbox));
  expect(screen.getByRole("button", { name: "초안 준비" })).toBeTruthy();
});

it.each([true, false])("keeps product and repository wording off a blog post (draft exists: %s)", (existing) => {
  const drafts = existing ? [{ ...draft, purpose: "introduction" } as unknown as Draft] : [];
  resources.set("/candidates/1", { candidate, judgments: [], drafts, publications: [], told: [], consistency: [] });
  const { container } = show(createElement(Candidate), "/c/1", "/c/:id");
  if (existing) for (const menu of screen.getAllByRole("button", { name: "더 보기" })) fireEvent.click(menu);
  expect(container.textContent).toContain("글의 요점");
  if (existing) expect(container.textContent).toContain("블로그 글 소개");
  expect(container.textContent).not.toMatch(
    /blog:blog|서비스 (처음 )?소개|변경 소식으로 쓰기|README|데모|릴리스 노트|프로젝트 (설명|원문)|링크 미리보기 점검/,
  );
  if (existing) expect(screen.getByRole("link", { name: "블로그 글 열기 ↗" })).toHaveProperty("href", "https://blog.test/p/1");
});

it.each([
  ["blog:blog.test", "blog", "글의 요점을 먼저 정리합니다", "알릴 만한 요점을 찾지 못했습니다"],
  ["a/b", "release", "변경 내용을 먼저 정리합니다", "알릴 만한 변경을 찾지 못했습니다"],
])("says %s was already gone through instead of promising to summarize it", (repo, type, before, after) => {
  const open = (highlightsAt?: number) => {
    const story = { ...candidate, repo, type, evidence: { ...evidence, repo, highlights: [], highlightsAt } };
    resources.set("/candidates/1", { candidate: story, judgments: [], drafts: [], publications: [], told: [], consistency: [] });
    const text = show(createElement(Candidate), "/c/1", "/c/:id").container.textContent;
    cleanup();
    return text;
  };
  expect(open()).toContain(`초안 쓰기를 누르면 ${type === "blog" ? "" : "이 글감의 "}${before}`);
  expect(open(1)).toContain(after);
  expect(open(1)).not.toContain(before);
});

it("offers only what can work when there is no change to announce", () => {
  const story = {
    ...candidate,
    repo: "a/b",
    type: "release",
    status: "judged",
    evidence: { ...evidence, repo: "a/b", highlights: [], highlightsAt: 1 },
  };
  const judgment = {
    id: 2,
    candidateId: 1,
    scores: { runnable: 2, numbers: 1, lesson: 2, novelty: 1, audience: 2 },
    total: 8,
    reasoning: "이유",
    decision: "ask",
    suggestedChannels: [],
    model: "m",
    createdAt: 1,
  };
  const open = (nothingToAnnounce: boolean, drafts: object[] = []) => {
    cleanup();
    resources.set("/candidates/1", {
      candidate: story,
      judgments: [judgment],
      drafts,
      publications: [],
      told: [],
      consistency: [],
      nothingToAnnounce,
    });
    show(createElement(Candidate), "/c/1", "/c/:id");
    for (const menu of screen.getAllByRole("button", { name: "더 보기" })) fireEvent.click(menu);
    return ["그래도 초안 쓰기", "초안 쓰기", "변경 소식으로 쓰기", "모든 채널 다시 쓰기", "서비스 처음 소개하기", "다시 분석하기"].filter(
      (name) => screen.queryByText(name)?.closest("button")?.disabled === false,
    );
  };
  expect(open(false)).toEqual([
    "그래도 초안 쓰기",
    "초안 쓰기",
    "변경 소식으로 쓰기",
    "모든 채널 다시 쓰기",
    "서비스 처음 소개하기",
    "다시 분석하기",
  ]);
  expect(screen.queryByText(/점수와 관계없이/)).toBeNull();
  expect(open(true)).toEqual(["서비스 처음 소개하기", "다시 분석하기"]);
  expect(screen.getByText(/점수와 관계없이/)).toBeTruthy();
  expect(open(true, [draft])).not.toContain("변경 소식으로 쓰기");
});

it("tells someone with only a blog what to do about an empty feed, without repository advice", () => {
  resources.set("/candidates", []);
  resources.set("/sources", [{ id: 1, kind: "blog", targets: ["https://blog.test/feed.xml"], enabled: true, lastPolledAt: 5 }]);
  const { container } = show(createElement(Inbox));
  expect(screen.getByText("아직 가져올 블로그 글이 없어요")).toBeTruthy();
  expect(container.querySelector(".next-action")!.textContent).not.toMatch(/README|PR|릴리스/);
});

it.each([
  ["the inbox", "/", "/", Inbox, "/jobs/status", ".story-row button"],
  ["the story", "/c/:id", "/c/1", Candidate, "/jobs/status?candidateId=1", ".cand-main button.primary"],
] as const)("removes the request notice in %s once the requested preparation has ended", async (_, path, at, page, status, button) => {
  post.mockResolvedValue({ started: "x:ko" });
  resources.set("/candidates/1", { candidate, judgments: [], drafts: [], publications: [], told: [], consistency: [] });
  let refresh!: () => void;
  const Page = () => {
    const [, tick] = useState(0);
    refresh = () => tick((n) => n + 1);
    return createElement(page);
  };
  show(createElement(Page), at, path);
  const jobs = async (list: object[]) => {
    resources.set(status, list);
    await act(async () => refresh());
  };
  await jobs([]);
  fireEvent.click(document.querySelector<HTMLButtonElement>(button)!);
  const notice = () => screen.queryByText(/^초안 준비를 요청했습니다/);
  await waitFor(() => expect(notice()).toBeTruthy());
  await jobs([job]);
  expect(notice()).toBeTruthy();
  await jobs([{ ...job, status: "failed", error: "offline" }]);
  expect(notice()).toBeNull();
});
