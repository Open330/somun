// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
import Candidate from "./Candidate";
import Inbox from "./Inbox";
import { stageOf } from "../components/ui";
import { loadCatalog, setLocale } from "../i18n";

/** "초안 준비"를 누른 뒤: 초안을 달라고 요청하고, 초안 없이 끝났으면 이유를 알린다. */
const { resources, post, listeners, reloaded } = vi.hoisted(() => ({
  reloaded: vi.fn(),
  resources: new Map<string, unknown>(),
  post: vi.fn(),
  listeners: new Set<() => void>(),
}));
vi.mock("../lib/api", async (original) => {
  const { useReducer, useEffect } = await import("react");
  return {
    ...(await original<object>()),
    post,
    useResource: (path: string) => {
      const [, again] = useReducer((n: number) => n + 1, 0);
      useEffect(() => {
        listeners.add(again);
        return () => void listeners.delete(again);
      }, []);
      return { data: resources.get(path), error: resources.get(`${path} error`) ?? null, reload: () => reloaded(path) };
    },
  };
});
vi.mock("../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));
const set = (path: string, value: unknown) =>
  act(() => {
    resources.set(path, value);
    for (const again of listeners) again();
  });
const evidence = { repo: "a/b", repoUrl: "https://example.test/a/b" };
const candidate = { id: 1, repo: "a/b", title: "Fix", type: "release", status: "new", evidence, updatedAt: 1 };
const low = { decision: "ask", total: 2, scores: {}, reasoning: "알릴 만한 근거가 없습니다.\n자세히", model: "m", createdAt: 1 };
const job = (kind: string, status: string) => ({ id: 1, kind, candidateId: 1, status, createdAt: 1 });
beforeEach(() => {
  resources.clear();
  post.mockReset().mockResolvedValue({});
  resources.set("/candidates", [candidate]);
  resources.set("/sources", []);
  resources.set("/settings", DEFAULT_SETTINGS);
  resources.set("/jobs/status", []);
});
afterEach(cleanup);
const show = (component: Parameters<typeof createElement>[0], path = "/", route = "*") =>
  render(
    createElement(RouterProvider, {
      router: createMemoryRouter([{ path: route, element: createElement(component) }], { initialEntries: [path] }),
    }),
  );
const prepare = async () => {
  show(Inbox);
  fireEvent.click(screen.getByRole("button", { name: "초안 준비" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/candidates/judge", { ids: [1], draft: true }));
  await screen.findByText(/초안 준비를 요청했습니다/);
  set("/jobs/status", [job("digest", "claimed")]);
};

it("asks for a draft and says why when the analysis ended without one", async () => {
  await prepare();
  set("/jobs/status", [job("digest", "done"), { ...job("judge", "done"), id: 2 }]);
  expect(screen.queryByText(/초안을 쓰지 않았습니다/)).toBeNull();
  set("/candidates", [
    { ...candidate, status: "judged", latestJudgmentId: 1, evidence: { ...evidence, highlightsAt: 1, highlights: [] }, judgment: low },
  ]);
  const notice = screen.getByText(/초안을 쓰지 않았습니다/).closest(".inline-notice")!;
  expect(notice.textContent).toContain("알릴 만한 근거가 없습니다.");
  expect(notice.querySelector("a")!.getAttribute("href")).toBe("/c/1");
  expect(screen.queryByText(/초안 준비를 요청했습니다/)).toBeNull();
  fireEvent.click(notice.querySelector("button")!);
  expect(screen.queryByText(/초안을 쓰지 않았습니다/)).toBeNull();
});

it("stays busy from the press until the job list shows the new job, even if the list is late", async () => {
  post.mockResolvedValue({ started: 1, jobs: [7] });
  // 같은 글감의 예전 작업은 이번 요청이 아니다.
  resources.set("/jobs/status", [{ ...job("digest", "done"), id: 3 }]);
  show(Inbox);
  fireEvent.click(screen.getByRole("button", { name: "초안 준비" }));
  await screen.findByText(/초안 준비를 요청했습니다/);
  const press = () => screen.queryByRole("button", { name: /초안 준비|요청 중/ });
  expect(press()).toBeNull();
  expect(screen.getByText("초안 준비 중")).toBeTruthy();
  expect(reloaded).toHaveBeenCalledWith("/jobs/status");
  set("/jobs/status", [{ ...job("digest", "claimed"), id: 7 }]);
  expect(press()).toBeNull();
  // 실패하면 다시 누를 수 있다.
  set("/jobs/status", [{ ...job("digest", "failed"), id: 7 }]);
  expect(press()?.textContent).toBe("초안 준비");
  // 끝난 작업이 목록에서 빠져도 다시 "준비 중"이 되지 않는다.
  set("/jobs/status", []);
  expect(press()?.textContent).toBe("초안 준비");
});

it("gives the button back when the job list cannot be read", async () => {
  post.mockResolvedValue({ started: 1, jobs: [7] });
  show(Inbox);
  fireEvent.click(screen.getByRole("button", { name: "초안 준비" }));
  await screen.findByText("초안 준비 중");
  set("/jobs/status error", "연결하지 못했습니다.");
  expect(screen.getByRole("button", { name: "초안 준비" })).toBeTruthy();
});

it("reports each story when two are asked for one after another", async () => {
  resources.set("/candidates", [candidate, { ...candidate, id: 2, repo: "a/c", title: "Second" }]);
  // 예전에 실패한 작업이 있어도 이번 요청의 결과는 알린다.
  resources.set("/jobs/status", [{ ...job("draft", "failed"), id: 1 }]);
  show(Inbox);
  fireEvent.click(screen.getAllByRole("button", { name: "초안 준비" })[0]);
  await screen.findByText(/초안 준비를 요청했습니다/);
  set("/jobs/status", [
    { ...job("draft", "failed"), id: 1 },
    { ...job("digest", "claimed"), id: 2 },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "초안 준비" }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
  await screen.findByText(/초안 준비를 요청했습니다/);
  const judged = { status: "judged", latestJudgmentId: 1, evidence: { ...evidence, highlightsAt: 1 }, judgment: low };
  set("/candidates", [
    { ...candidate, ...judged },
    { ...candidate, ...judged, id: 2, repo: "a/c", title: "Second" },
  ]);
  expect(screen.queryByText(/초안을 쓰지 않았습니다/)).toBeNull();
  set("/jobs/status", [
    { ...job("draft", "failed"), id: 1 },
    { ...job("judge", "done"), id: 3 },
    { ...job("judge", "done"), id: 4, candidateId: 2 },
  ]);
  expect(screen.getAllByText(/초안을 쓰지 않았습니다/)).toHaveLength(2);
  // 다시 시도해 초안을 쓰기 시작하면 거둔다.
  set("/jobs/status", [
    { ...job("judge", "done"), id: 4, candidateId: 2 },
    { ...job("draft", "claimed"), id: 5, candidateId: 2 },
  ]);
  expect(screen.queryByText(/초안을 쓰지 않았습니다/)).toBeNull();
});

it.each([
  ["written", "done"],
  ["failed", "failed"],
])("does not claim that no draft was written when the draft job was %s", async (_name, status) => {
  await prepare();
  set("/candidates", [{ ...candidate, status: "judged", judgment: low, evidence: { ...evidence, highlightsAt: 1 } }]);
  set("/jobs/status", [job("judge", "done"), { ...job("draft", status), id: 3, channel: "x", lang: "ko" }]);
  expect(screen.queryByText(/초안을 쓰지 않았습니다|초안 준비를 요청했습니다/)).toBeNull();
});

it.each([
  ["a requested draft", undefined, 1, false],
  ["no draft", undefined, 0, true],
  ["a restored story with a draft", "drop", 1, false],
  ["a restored story without a draft", "drop", 0, true],
])("offers to write anyway only when needed: low score with %s", (_name, overriddenDecision, count, offered) => {
  resources.set("/candidates/1", {
    candidate: { ...candidate, status: "drafted" },
    judgments: [{ ...low, overriddenDecision }],
    consistency: [],
    told: [],
    publications: [],
    drafts: count
      ? [{ id: 9, candidateId: 1, channel: "x", lang: "ko", version: 1, body: "초안", lint: [], status: "proposed", model: "m" }]
      : [],
  });
  show(Candidate, "/c/1", "/c/:id");
  expect(Boolean(screen.queryByRole("button", { name: "그래도 초안 쓰기" }))).toBe(offered);
  expect(Boolean(screen.queryByText(/추천 기준보다 점수가 낮은 글감입니다/))).toBe(!offered);
});

it("waits for the job list after a reload before offering to prepare a draft again", () => {
  resources.delete("/jobs/status");
  show(Inbox);
  const button = () => screen.queryByRole<HTMLButtonElement>("button", { name: "초안 준비" });
  expect(button()!.disabled).toBe(true);
  // 목록을 받지 못했으면 막아 두지 않는다.
  set("/jobs/status error", "offline");
  expect(button()!.disabled).toBe(false);
  set("/jobs/status error", null);
  set("/jobs/status", [job("digest", "claimed")]);
  expect(button()).toBeNull();
  set("/jobs/status", []);
  expect(button()!.disabled).toBe(false);
});

it.each([
  ["archived", "dropped", "drop", "ko", "합 2 · 보관 · 기준 초안 6 / 보류 4 · 수동 보관"],
  ["restored after archiving", "judged", "drop", "ko", "합 2 · 추가 근거 필요 · 기준 초안 6 / 보류 4"],
  ["deferred", "deferred", "defer", "ko", "합 2 · 보류 · 기준 초안 6 / 보류 4 · 수동 보류"],
  ["asked to be written", "judged", "draft", "ko", "합 2 · 초안 · 기준 초안 6 / 보류 4 · 수동 초안"],
  ["archived", "dropped", "drop", "en", /· Archived ·.*· Set manually: Archived$/],
] as const)("names the decision of a story that was %s (%s, %s, %s)", async (_name, status, overriddenDecision, locale, line) => {
  await loadCatalog(locale);
  setLocale(locale);
  try {
    resources.set("/candidates/1", {
      candidate: { ...candidate, status },
      judgments: [{ ...low, overriddenDecision }],
      consistency: [],
      told: [],
      publications: [],
      drafts: [],
    });
    const { container } = show(Candidate, "/c/1", "/c/:id");
    expect(container.querySelector(".cand-judge .small")!.textContent).toMatch(typeof line === "string" ? new RegExp(`^${line}$`) : line);
    if (status === "dropped") expect(stageOf({ status, evidence } as never).label).toBe(locale === "ko" ? "보관" : "Archived");
  } finally {
    setLocale("ko");
  }
});

it("shows a restored story in the same state as before it was archived", () => {
  const story = { status: "judged", evidence: { ...evidence, highlightsAt: 1 }, latestJudgmentId: 1 };
  const stage = (overriddenDecision?: string) => stageOf({ ...story, judgment: { ...low, overriddenDecision } } as never);
  expect(stage("drop")).toEqual(stage());
  expect(stage("drop").key).toBe("ask");
});

it("folds the sources and verdict once a draft is ready", () => {
  const detail = (drafts: unknown[]) => ({
    candidate: { ...candidate, status: "drafted" },
    drafts,
    judgments: [low],
    publications: [],
    consistency: [],
    told: [],
  });
  const made = {
    id: 1,
    candidateId: 1,
    channel: "x",
    lang: "ko",
    version: 1,
    body: "글",
    lint: [],
    status: "proposed",
    model: "m",
    createdAt: 1,
    updatedAt: 1,
  };
  resources.set("/candidates/1", detail([]));
  show(Candidate, "/c/1", "/c/:id");
  const why = () => screen.getByText("글의 근거와 판단").closest("details")!;
  expect(why().open).toBe(true);
  set("/candidates/1", detail([made]));
  expect(why().open).toBe(false);
  // 낮은 점수 안내는 접힌 칸 밖에 남는다.
  expect(screen.getByText(/추천 기준보다 점수가 낮은 글감입니다/).closest("details")).toBeNull();
});
