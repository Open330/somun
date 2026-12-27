// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Draft, SettingsView } from "../../shared/types";
import { ApiError } from "../lib/api";
import { DEFAULT_SETTINGS } from "../../app/settings";
import { loadCatalog, setLocale } from "../i18n";
import Inbox from "./Inbox";
import Published from "./Published";
import DraftPanel from "./candidate/DraftPanel";
import Candidate from "./Candidate";
import Connectors from "./Connectors";
import ProfileBlock from "./candidate/ProfileBlock";
import type { ConditionReviewState } from "../../shared/types";

const { resources, post, patch } = vi.hoisted(() => ({
  resources: new Map<string, { data?: unknown; error?: string; reload: () => void }>(),
  post: vi.fn(),
  patch: vi.fn(),
}));
vi.mock("../lib/api", async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import("../lib/api")>()).ApiError,
  useResource: (path: string) => resources.get(path) ?? { reload() {} },
  post,
  patch,
  del: vi.fn(),
}));
vi.mock("../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));
const set = (path: string, data: unknown) => resources.set(path, { data, reload: vi.fn() });
const wrap = (component: ReturnType<typeof createElement>) =>
  createElement(RouterProvider, { router: createMemoryRouter([{ path: "*", element: component }]) });
beforeEach(() => {
  resources.clear();
  post.mockReset().mockResolvedValue({});
  patch.mockReset().mockResolvedValue(undefined);
  set("/candidates", []);
  set("/sources", []);
  set("/settings", { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, apiKeySet: false } } as SettingsView);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows an actionable authentication failure instead of the raw server error", () => {
  set("/connectors", { github: { installations: [] }, sessions: { sessionCount14d: 0 } });
  set("/sources", [
    {
      id: 1,
      kind: "github",
      targets: ["me/tool"],
      enabled: true,
      lastError: "No GitHub token. Install the GitHub App or set GITHUB_TOKEN.",
    },
  ]);
  set("/github/app", { configured: true, installUrl: "https://github.com/apps/test/installations/new" });
  render(wrap(createElement(Connectors)));
  expect(screen.getByText(/GitHub 인증이 필요합니다/)).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "GitHub 연결하기 →" }).length).toBeGreaterThan(0);
  expect(screen.queryByText(/No GitHub token/)).toBeNull();
});

it("explains which profile edits survive regeneration and links back to the source", () => {
  render(
    wrap(
      createElement(ProfileBlock, {
        repo: "me/tool",
        showToast: vi.fn(),
        view: {
          repo: "me/tool",
          model: "m",
          updatedAt: 1,
          editedFields: ["limitations"],
          auto: { limitations: [] },
          profile: {
            what: "A tool",
            audience: "Developers",
            why: "",
            claims: [],
            limitations: ["A user-edited limitation"],
            avoid: [],
            unreleased: [],
            stage: "beta",
            naming: "tool",
          },
        },
      }),
    ),
  );
  expect(screen.getByText("직접 수정한 항목: 한계")).toBeTruthy();
  expect(screen.getByText(/이 값은 다시 생성해도 유지되며/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "README 원자료 확인 ↗" }).getAttribute("href")).toBe("https://github.com/me/tool#readme");
  expect(screen.getByText(/기존 초안은 다시 검토하거나 다시 써 주세요/)).toBeTruthy();
});

describe("first useful outcome", () => {
  it("names every channel in the screen's language", async () => {
    await loadCatalog("en");
    setLocale("en", { choice: false });
    try {
      render(wrap(createElement(Inbox)));
      const names = Array.from((screen.getByLabelText("First publication channel") as HTMLSelectElement).options, (o) => o.text);
      expect(names).toContain("Blog overview");
      expect(names.filter((name) => /[가-힣]/.test(name))).toEqual([]);
    } finally {
      setLocale("ko", { choice: false });
    }
  });
  it("starts with one channel and lets the first user choose its language without visiting Settings", async () => {
    render(wrap(createElement(Inbox)));
    expect((screen.getByLabelText("첫 게시 채널") as HTMLSelectElement).value).toBe("x");
    fireEvent.change(screen.getByLabelText("첫 게시 언어"), { target: { value: "en" } });
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/settings", { channelLangs: { x: ["en"] } }));
  });

  it("suggests ready drafts first and chooses the higher judgment score before recency", () => {
    const base = { repo: "a/b", type: "release", evidence: {}, status: "drafted", unpublishedDraftCount: 1 };
    set("/candidates", [
      { ...base, id: 1, title: "Newer lower value", updatedAt: 200, judgment: { total: 6, reasoning: "Low" } },
      { ...base, id: 2, title: "Higher reader value", updatedAt: 100, judgment: { total: 9, reasoning: "High" } },
    ]);
    render(wrap(createElement(Inbox)));
    expect(screen.getByRole("link", { name: "추천 글감 열기" }).getAttribute("href")).toBe("/c/2");
    expect(screen.queryByLabelText("첫 게시 채널")).toBeNull();
  });
  it("puts this week's pick on top with a link straight to its draft, and can pick another", async () => {
    set("/candidates", [
      { id: 3, repo: "a/b", title: "Release 2", type: "release", status: "drafted", unpublishedDraftCount: 1, updatedAt: 1, evidence: {} },
    ]);
    set("/weekly-pick", {
      candidateId: 3,
      week: "2026-10-12",
      pickedAt: 1,
      title: "Release 2",
      repo: "a/b",
      type: "release",
      total: 7,
      reason: "Readers can try it now.",
      draft: { id: 9, channel: "x", lang: "ko", status: "proposed" },
      preparing: false,
    });
    render(wrap(createElement(Inbox)));
    expect(screen.getByRole("heading", { name: "이번 주 한 편" })).toBeTruthy();
    expect(screen.getByText(/X 초안이 준비되어 있어요/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /초안 검토하기/ }).some((l) => l.getAttribute("href") === "/c/3?draft=9")).toBe(true);
    post.mockResolvedValue({ candidateId: 3 });
    fireEvent.click(screen.getByRole("button", { name: "다른 글감으로" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/weekly-pick", { again: true }));
    expect(await screen.findByText("다른 후보가 없어 지금 글감을 유지합니다.")).toBeTruthy();
  });
  it("offers to pick this week's post when none is chosen yet", async () => {
    set("/candidates", [{ id: 1, repo: "a/b", title: "A change", type: "release", status: "new", updatedAt: 1, evidence: {} }]);
    set("/weekly-pick", null);
    render(wrap(createElement(Inbox)));
    fireEvent.click(screen.getByRole("button", { name: "이번 주 한 편 고르기" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/weekly-pick", {}));
  });
  it("asks whether copied drafts were posted and offers notification setup once", async () => {
    set("/candidates", [
      {
        id: 4,
        repo: "a/b",
        title: "Copied story",
        type: "release",
        status: "drafted",
        unpublishedDraftCount: 1,
        awaitingPublication: 1,
        updatedAt: 1,
        evidence: {},
      },
    ]);
    render(wrap(createElement(Inbox)));
    expect(screen.getByText(/복사한 글 1개를 게시했나요/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Copied story" }).some((l) => l.getAttribute("href") === "/c/4")).toBe(true);
    expect(screen.getByRole("link", { name: "알림 설정" }).getAttribute("href")).toBe("/settings?tab=notify");
    fireEvent.click(screen.getAllByRole("button", { name: "알림 닫기" }).at(-1)!);
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/settings", { ui: { notifyTipDismissedAt: expect.any(Number) } }));
  });
  it("folds earlier weeks of the same repo and low-score stories", () => {
    const ask = { total: 2, reasoning: "Thin", decision: "ask" };
    set("/candidates", [
      { id: 10, repo: "a/b", title: "a/b (W41)", type: "in-progress", status: "new", updatedAt: 300, evidence: {} },
      { id: 11, repo: "a/b", title: "a/b (W40)", type: "in-progress", status: "new", updatedAt: 200, evidence: {} },
      { id: 12, repo: "a/b", title: "a/b (W39)", type: "in-progress", status: "new", updatedAt: 100, evidence: {} },
      {
        id: 13,
        repo: "c/d",
        title: "Weak story",
        type: "release",
        status: "judged",
        latestJudgmentId: 1,
        updatedAt: 50,
        evidence: { highlightsAt: 1, highlights: ["x"] },
        judgment: ask,
      },
    ]);
    render(wrap(createElement(Inbox)));
    expect(screen.getByRole("link", { name: "a/b (W41)" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "a/b (W40)" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "이전 주 2개" }));
    expect(screen.getByRole("link", { name: "a/b (W40)" })).toBeTruthy();
    expect(screen.getByText(/점수가 낮은 글감 1개/)).toBeTruthy();
  });
  it("offers a concrete first step instead of empty draft sections", () => {
    render(wrap(createElement(Inbox)));
    expect(screen.getByRole("link", { name: /첫 소스 연결하기/ }).getAttribute("href")).toBe("/connectors");
    expect(screen.queryByText("검수할 초안이 없습니다")).toBeNull();
    expect(screen.getByLabelText("초안 완성 예시")).toBeTruthy();
  });
  it("shows missing channel and model setup before the first generation", () => {
    set("/settings", { ...DEFAULT_SETTINGS, channelLangs: {}, llm: { ...DEFAULT_SETTINGS.llm, credentialsConfigured: false } });
    render(wrap(createElement(Inbox)));
    expect(screen.getByRole("link", { name: "초안을 만들 채널과 언어 선택 →" }).getAttribute("href")).toBe("/settings?tab=channels");
    expect(screen.getByRole("link", { name: "초안 생성 모델 연결 →" }).getAttribute("href")).toBe("/settings?tab=model");
  });
  it("directs draft preparation to channel setup without sending an empty request", async () => {
    set("/settings", { ...DEFAULT_SETTINGS, channelLangs: {} });
    set("/candidates", [{ id: 1, repo: "a/b", title: "A change", type: "release", status: "new", updatedAt: Date.now(), evidence: {} }]);
    render(wrap(createElement(Inbox)));
    fireEvent.click(screen.getByRole("button", { name: /^초안 준비$/ }));
    expect(screen.getByRole("alert").textContent).toContain("채널과 언어");
    expect(screen.getByRole("link", { name: "채널 선택하기" }).getAttribute("href")).toBe("/settings?tab=channels");
    expect(post).not.toHaveBeenCalled();
  });
  it("allows collection with a blog-only source and reports partial failure", async () => {
    set("/sources", [{ id: 1, kind: "blog", targets: ["https://blog.test/rss"], enabled: true }]);
    post.mockResolvedValue({ 1: { error: "offline" } });
    render(wrap(createElement(Inbox)));
    fireEvent.click(screen.getByRole("button", { name: /첫 글감 가져오기/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("일부 소스를 확인하지 못했습니다"));
    expect(post).toHaveBeenCalledWith("/collect");
    expect(screen.getByRole("link", { name: "연결 확인" })).toBeTruthy();
  });
  it("says what becomes a candidate when the first check found none", () => {
    const source = { id: 1, kind: "github", targets: ["a/b"], enabled: true, lastPolledAt: Date.now() };
    set("/sources", [source]);
    render(wrap(createElement(Inbox)));
    expect(screen.queryByText("연결 준비가 끝났어요")).toBeNull();
    expect(screen.getByText("아직 글감이 될 변경이 없어요")).toBeTruthy();
    expect(screen.getByText(/최근 7일에 병합된 PR 3개/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "다른 저장소나 블로그 연결" }).getAttribute("href")).toBe("/connectors");
    cleanup();
    // 읽지 못한 것을 변경이 없는 것으로 말하지 않는다.
    set("/sources", [{ ...source, lastError: "GitHub repository unavailable: a/b" }]);
    render(wrap(createElement(Inbox)));
    expect(screen.getByText("연결한 소스를 읽지 못했어요")).toBeTruthy();
  });
  it("says how many more merged PRs a repository needs, with and without other candidates", () => {
    set("/sources", [{ id: 1, kind: "github", targets: ["a/b"], enabled: true, lastPolledAt: Date.now() }]);
    set("/pr-progress", [{ repo: "a/b", merged: 2, needed: 1 }]);
    render(wrap(createElement(Inbox)));
    const hint = "a/b: 최근 7일에 병합된 PR 2개. 7일 안에 1개가 더 쌓이면 글감이 생깁니다.";
    expect(screen.getByText(hint)).toBeTruthy();
    cleanup();
    set("/candidates", [{ id: 1, title: "A change", repo: "a/x", type: "release", status: "new", evidence: {}, updatedAt: Date.now() }]);
    render(wrap(createElement(Inbox)));
    expect(screen.getByText(hint)).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "A change" } });
    expect(screen.queryByText(hint)).toBeNull();
  });
  it("does not ask the user to pick a candidate when the new changes made none", async () => {
    set("/sources", [{ id: 1, kind: "github", targets: ["a/b"], enabled: true }]);
    post.mockResolvedValue({ github: { "a/b": 1 } });
    const view = render(wrap(createElement(Inbox)));
    fireEvent.click(screen.getByRole("button", { name: /첫 글감 가져오기/ }));
    await waitFor(() => expect(screen.getByText("새 변경 1건을 가져왔습니다.")).toBeTruthy());
    set("/candidates", [{ id: 1, title: "A change", repo: "a/x", type: "release", status: "new", evidence: {}, updatedAt: Date.now() }]);
    view.rerender(wrap(createElement(Inbox)));
    expect(screen.getByText(/아래에서 글감을 골라보세요/)).toBeTruthy();
  });
  it("tells the user a long check continues in the background instead of failing", async () => {
    set("/sources", [{ id: 1, kind: "github", targets: ["a/b"], enabled: true }]);
    post.mockResolvedValue({ pending: true });
    render(wrap(createElement(Inbox)));
    fireEvent.click(screen.getByRole("button", { name: /첫 글감 가져오기/ }));
    await waitFor(() => expect(screen.getByText(/확인을 시작했습니다/)).toBeTruthy());
  });
  it("offers recovery when loading fails instead of an endless skeleton", () => {
    resources.set("/candidates", { error: "offline", reload: vi.fn() });
    render(wrap(createElement(Inbox)));
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(resources.get("/candidates")!.reload).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert")).toBeTruthy();
  });
  it("puts low-evidence candidates under attention, not processing", () => {
    set("/candidates", [
      {
        id: 1,
        title: "A change",
        repo: "a/x",
        type: "release",
        status: "judged",
        latestJudgmentId: 1,
        evidence: { highlightsAt: 1 },
        updatedAt: Date.now(),
        judgment: { total: 2, decision: "ask", reasoning: "More evidence needed" },
      },
    ]);
    render(wrap(createElement(Inbox)));
    expect(screen.getByText("추가 근거 필요")).toBeTruthy();
    expect(screen.queryByText("초안 작성 중")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
    expect(screen.getByText("검색 결과가 없어요")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "전체 글감 보기" }));
    expect(screen.getByRole("link", { name: "A change" })).toBeTruthy();
  });
});

it("confirms actual publication without requiring a URL and allows correcting its time", async () => {
  post.mockResolvedValue({ id: 7 });
  render(panel());
  const time = "2026-01-02T09:30";
  fireEvent.change(screen.getByLabelText("실제 게시 시각"), { target: { value: time } });
  fireEvent.click(screen.getByRole("button", { name: "게시했어요 · 링크는 나중에" }));
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      "/publications",
      expect.objectContaining({ draftId: 1, url: "", publishedAt: new Date(time).getTime() }),
    ),
  );
  expect(screen.getByText("게시 확인됨 · 링크 미등록")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "링크 고치기" }));
  const corrected = "2026-01-01T09:30";
  fireEvent.change(screen.getByLabelText("실제 게시 시각"), { target: { value: corrected } });
  fireEvent.click(screen.getByRole("button", { name: "링크 저장" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/publications/7", { url: "", publishedAt: new Date(corrected).getTime() }));
  expect(screen.queryByRole("link", { name: "" })).toBeNull();
});

it("records conversions alongside automatic reactions without inventing zero for unmeasured fields", async () => {
  set("/publications", [
    {
      id: 7,
      candidateId: 1,
      repo: "a/b",
      candidateTitle: "Post",
      channel: "x",
      url: "",
      publishedAt: Date.now(),
      series: [],
      autoStats: { likes: 3, source: "fixture" },
    },
  ]);
  render(wrap(createElement(Published)));
  fireEvent.click(screen.getByRole("button", { name: "성과·반응 입력" }));
  fireEvent.change(screen.getByLabelText("게시글 방문 수"), { target: { value: "12" } });
  fireEvent.change(screen.getByLabelText("게시글 설치 수"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/publications/7/stats", { visits: 12, installs: 0 }));
  expect(screen.getByText(/게시글 방문 수 12/)).toBeTruthy();
  expect(screen.queryByText(/게시글 가입 수 0/)).toBeNull();
});

it("explains a failed blog fetch without mentioning access rights", () => {
  const source = { options: {}, enabled: true, lastPolledAt: Date.now(), lastError: "blog feed → 503" };
  set("/connectors", { github: { installations: [] }, sessions: { sessionCount14d: 0 } });
  set("/sources", [{ ...source, id: 1, kind: "blog", targets: ["https://blog.example.com/rss"] }]);
  const { unmount } = render(wrap(createElement(Connectors)));
  expect(screen.getByText(/블로그 글 목록을 읽지 못했습니다/)).toBeTruthy();
  expect(screen.queryByText(/접근 권한/)).toBeNull();
  unmount();
  set("/sources", [{ ...source, id: 2, kind: "github", targets: ["a/b"], lastError: "boom" }]);
  render(wrap(createElement(Connectors)));
  expect(screen.getByText(/주소와 접근 권한을 확인/)).toBeTruthy();
});

it("does not talk about stars for a published blog post", () => {
  const post = {
    id: 7,
    candidateId: 1,
    repo: "blog:blog.example.com",
    candidateTitle: "Blog post",
    channel: "threads",
    url: "",
    publishedAt: Date.now(),
    series: [],
  };
  set("/publications", [post]);
  set("/publications/summary", {
    byChannel: [
      { key: "threads", label: "threads", count: 1, repoPosts: 0, measured: 0 },
      { key: "x", label: "x", count: 1, repoPosts: 0, measured: 0, avgLikes: 5 },
    ],
    byVoice: [{ key: "unknown", count: 2, repoPosts: 0, avgLikes: 5 }],
  });
  const { container, unmount } = render(wrap(createElement(Published)));
  expect(screen.getByText("Blog post")).toBeTruthy();
  expect(container.textContent).toContain("누적 반응 평균 5");
  expect(container.textContent).not.toMatch(/스타|GitHub|지표 2개|관측/);
  unmount();
  // 저장소 글이 함께 있으면 그 글의 스타는 그대로 보인다.
  set("/publications", [post, { ...post, id: 8, repo: "a/b", candidateTitle: "Release", baselineStars: 3, latestStars: 5 }]);
  set("/publications/summary", {
    byChannel: [
      { key: "threads", label: "threads", count: 1, repoPosts: 0, measured: 0, avgLikes: 4 },
      { key: "x", label: "x", count: 1, repoPosts: 1, measured: 1, avgStarDelta: 2 },
    ],
    byVoice: [],
  });
  const mixed = render(wrap(createElement(Published)));
  // 블로그 글만 있는 채널 줄에는 스타 칸을 두지 않는다.
  expect(mixed.container.textContent).not.toContain("스타 -");
  expect(mixed.container.textContent).not.toContain("관측 완료 0건");
  expect(mixed.container.textContent).toContain("관측 완료 1건");
  expect(mixed.container.textContent).toContain("스타 3 → 5");
  expect(mixed.container.textContent).not.toContain("?");
});

it("discards cancelled stats and adopts fresh server values after a local save", async () => {
  const publication = {
    id: 7,
    candidateId: 1,
    repo: "a/b",
    candidateTitle: "Post",
    channel: "x",
    url: "",
    publishedAt: Date.now(),
    series: [],
    manualStats: { visits: 12 },
  };
  set("/publications", [publication]);
  render(wrap(createElement(Published)));
  fireEvent.click(screen.getByRole("button", { name: "성과·반응 입력" }));
  fireEvent.change(screen.getByLabelText("게시글 방문 수"), { target: { value: "99" } });
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  fireEvent.click(screen.getByRole("button", { name: "성과·반응 입력" }));
  expect((screen.getByLabelText("게시글 방문 수") as HTMLInputElement).value).toBe("12");
  fireEvent.change(screen.getByLabelText("게시글 방문 수"), { target: { value: "13" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(screen.getByText(/게시글 방문 수 13/)).toBeTruthy());
  set("/publications", [{ ...publication, manualStats: { visits: 20 } }]);
  fireEvent.click(screen.getByRole("button", { name: "반응 새로 받기" }));
  await waitFor(() => expect(screen.getByText(/게시글 방문 수 20/)).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "성과·반응 입력" }));
  expect((screen.getByLabelText("게시글 방문 수") as HTMLInputElement).value).toBe("20");
});

const draft: Draft = {
  id: 1,
  candidateId: 1,
  channel: "x",
  lang: "en",
  version: 1,
  body: "Original draft",
  status: "proposed",
  lint: [],
  model: "test",
  createdAt: 1,
  updatedAt: 1,
};
const panel = (drafts = [draft]) =>
  wrap(
    createElement(DraftPanel, {
      cid: 1,
      channel: "x",
      lang: "en",
      langs: ["en"],
      onLang: vi.fn(),
      drafts,
      busy: false,
      onRedraft: async () => true,
      showToast: vi.fn(),
    }),
  );

it("shows the selected version's length and lint instead of the newest version's results", () => {
  render(
    panel([
      { ...draft, body: "a".repeat(405), lint: [{ rule: "length", ok: false, detail: "405/280" }] },
      { ...draft, id: 2, version: 2, body: "a".repeat(121), lint: [{ rule: "length", ok: true, detail: "121/280" }] },
    ]),
  );
  expect(screen.getByText("121 / 280자")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("버전"), { target: { value: "1" } });
  expect(screen.getByText("405 / 280자")).toBeTruthy();
  expect(screen.queryByText("형식 점검 통과")).toBeNull();
  expect(screen.getByText("405/280")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "현재 판으로" }));
  expect(screen.getByText("121 / 280자")).toBeTruthy();
  expect(screen.getByText("형식 점검 통과")).toBeTruthy();
});
describe("draft to publication", () => {
  it("lets users register an already-published post without copying first", async () => {
    render(panel());
    fireEvent.change(screen.getByRole("textbox", { name: /게시글 링크/ }), { target: { value: "https://example.test/post" } });
    fireEvent.click(screen.getByRole("button", { name: "게시 링크 저장" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/publications", expect.objectContaining({ url: "https://example.test/post", draftId: 1 })),
    );
    expect(screen.getByRole("heading", { name: "게시 기록을 남겼어요" })).toBeTruthy();
  });
  it("keeps local edits when server data refreshes", () => {
    const view = render(panel());
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "My unsaved edit" } });
    view.rerender(panel([{ ...draft, body: "Background refresh" }]));
    expect((screen.getByRole("textbox", { name: "초안 본문" }) as HTMLTextAreaElement).value).toBe("My unsaved edit");
  });
  it("retains text and exposes a recoverable error when saving fails", async () => {
    post.mockRejectedValue(new Error("offline"));
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "Keep my words" } });
    fireEvent.click(screen.getByRole("button", { name: "변경 저장" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("저장하지 못했습니다"));
    expect((screen.getByRole("textbox", { name: "초안 본문" }) as HTMLTextAreaElement).value).toBe("Keep my words");
  });
  it("shows the saved response immediately without waiting for SSE", async () => {
    post.mockResolvedValue({ ...draft, body: "Saved words", updatedAt: 2, status: "edited" });
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "Saved words" } });
    fireEvent.click(screen.getByRole("button", { name: "변경 저장" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "초안 본문" })).toBeNull());
    expect(screen.getByText("Saved words")).toBeTruthy();
    expect(screen.queryByText("Original draft")).toBeNull();
  });
  it("copies homepage links with the channel tag but keeps the saved draft untouched", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const linked = { ...draft, body: "Try it: https://somun.jiun.dev/" };
    post.mockResolvedValue({ ...linked, status: "copied" });
    render(
      wrap(
        createElement(DraftPanel, {
          cid: 1,
          channel: "x",
          lang: "en",
          langs: ["en"],
          onLang: vi.fn(),
          drafts: [linked],
          busy: false,
          onRedraft: async () => true,
          showToast: vi.fn(),
          homepage: "https://somun.jiun.dev",
        }),
      ),
    );
    expect(screen.getByText(/utm_source=x/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "초안 복사" })));
    expect(writeText).toHaveBeenCalledWith("Try it: https://somun.jiun.dev/?utm_source=x&utm_medium=social&utm_campaign=somun");
    expect(post).toHaveBeenCalledWith("/drafts/1/edit", expect.objectContaining({ body: "Try it: https://somun.jiun.dev/" }));
  });
  it("copies the checked text without the channel tag when the tag would pass the channel limit", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const link = "https://somun.jiun.dev/";
    const body = `${"a".repeat(3000 - link.length - 1)}\n${link}`;
    const linked = { ...draft, channel: "linkedin" as const, body };
    post.mockResolvedValue({ ...linked, status: "copied" });
    render(
      wrap(
        createElement(DraftPanel, {
          cid: 1,
          channel: "linkedin",
          lang: "en",
          langs: ["en"],
          onLang: vi.fn(),
          drafts: [linked],
          busy: false,
          onRedraft: async () => true,
          showToast: vi.fn(),
          homepage: "https://somun.jiun.dev",
        }),
      ),
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "초안 복사" })));
    expect(writeText).toHaveBeenCalledWith(body);
  });
  it("does not claim copying succeeded when the clipboard is denied", async () => {
    post.mockResolvedValue({ ...draft, status: "copied" });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    render(panel());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "초안 복사" })));
    expect(screen.getByRole("alert").textContent).toContain("복사하지 못했습니다");
    expect(post).toHaveBeenCalledWith("/drafts/1/edit", expect.objectContaining({ copyIfClean: true }));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/drafts/1/edit", expect.objectContaining({ markCopied: false }));
    expect(screen.queryByText("복사 완료 · 이제 게시해 보세요")).toBeNull();
    expect(screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href")).not.toContain("text=");
  });
  it("on a plain http address, copies at once on the second press when the first waited too long", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    let copied = "";
    let allowed = false;
    const exec = vi.fn(() => {
      if (!allowed) return false;
      const clipboardData = { setData: (_type: string, value: string) => (copied = value) };
      document.dispatchEvent(Object.assign(new Event("copy", { cancelable: true }), { clipboardData }));
      return true;
    });
    Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
    post.mockResolvedValue({ ...draft, status: "copied" });
    const marks = () => post.mock.calls.filter(([, body]) => (body as { markCopied?: boolean }).markCopied);
    const press = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: "초안 복사" })));
    try {
      render(panel());
      await press();
      expect(screen.getByRole("alert").textContent).toContain("한 번 더 눌러 주세요");
      expect(post).toHaveBeenCalledTimes(1);
      // 바로 눌러도 막히면 이 주소에서는 복사할 수 없는 것이다.
      await press();
      expect(screen.getByRole("alert").textContent).toContain("이 주소에서 복사를 막았습니다");
      expect(post).toHaveBeenCalledTimes(1);
      expect(marks()).toHaveLength(0);
      // 서버 확인 → 막힘 → 다시 누르면 기다림 없이 복사하고 그 뒤에 기록한다.
      await press();
      expect(post).toHaveBeenCalledTimes(2);
      allowed = true;
      fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
      expect(copied).toBe("Original draft");
      expect(post).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(marks()).toHaveLength(1));
    } finally {
      Object.defineProperty(document, "execCommand", { configurable: true, value: undefined });
    }
  });
  it("does not record or prefill a copy until the clipboard resolves, then marks only that revision", async () => {
    const saved = { ...draft, status: "proposed" as const, updatedAt: 14 };
    post.mockResolvedValueOnce(saved).mockResolvedValueOnce({ ...saved, status: "copied", updatedAt: 16 });
    let complete!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenNthCalledWith(1, "/drafts/1/edit", expect.objectContaining({ markCopied: false }));
    expect(screen.queryByText("복사 완료 · 이제 게시해 보세요")).toBeNull();
    const href = () => screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href");
    expect(href()).not.toContain("text=");
    await act(async () => complete());
    expect(post).toHaveBeenNthCalledWith(
      2,
      "/drafts/1/edit",
      expect.objectContaining({
        markCopied: true,
        base: expect.objectContaining({ body: saved.body, updatedAt: saved.updatedAt }),
      }),
    );
    expect(screen.getByText("복사 완료 · 이제 게시해 보세요")).toBeTruthy();
    expect(new URL(href()!).searchParams.get("text")).toBe(saved.body);
  });

  it("waits for the browser before sending the copy marker even when a ClipboardItem is used", async () => {
    class Item {
      constructor(readonly data: Record<string, Promise<Blob>>) {}
    }
    vi.stubGlobal("ClipboardItem", Item);
    try {
      const write = vi.fn(async (items: Item[]) => {
        await items[0].data["text/plain"];
        if (write.mock.calls.length === 1) throw new Error("denied");
      });
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
      post.mockImplementation(async (_: string, input: { markCopied: boolean }) => ({
        ...draft,
        status: input.markCopied ? "copied" : "proposed",
        updatedAt: 14 + post.mock.calls.length,
      }));
      render(panel());
      fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("복사하지 못했습니다"));
      expect(post.mock.calls.map(([, input]) => input.markCopied)).toEqual([false]);
      expect(screen.queryByText("복사 완료 · 이제 게시해 보세요")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
      expect(await screen.findByText("복사 완료 · 이제 게시해 보세요")).toBeTruthy();
      expect(post.mock.calls.map(([, input]) => input.markCopied)).toEqual([false, false, true]);
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("waits for the save even if creating a ClipboardItem fails synchronously", async () => {
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor() {
          throw new TypeError("unsupported");
        }
      },
    );
    try {
      post.mockResolvedValueOnce({ ...draft, updatedAt: 12 });
      const write = vi.fn();
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
      render(panel());
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "초안 복사" })));
      expect(screen.getByRole("alert").textContent).toContain("저장했지만 복사하지 못했습니다");
      expect(post.mock.calls.map(([, input]) => input.markCopied)).toEqual([false]);
      expect(write).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("holds a new warning even if the save response has no copyHeld flag", async () => {
    post.mockResolvedValue({ ...draft, lint: [{ rule: "numbers_need_review", ok: false }] });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(panel());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "초안 복사" })));
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("다시 복사를 눌러");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("preserves the save conflict when the browser declines a pending item without reading it", async () => {
    vi.stubGlobal("ClipboardItem", class {});
    try {
      post.mockRejectedValueOnce({ status: 409 });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { write: vi.fn().mockRejectedValue(new Error("denied")) },
      });
      render(panel());
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "초안 복사" })));
      expect(screen.getByRole("alert").textContent).toContain("편집하는 사이");
      expect(post).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not offer to overwrite another tab when the clipboard succeeded but marking the copy conflicted", async () => {
    post.mockResolvedValueOnce(draft).mockRejectedValueOnce({ status: 409 });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("복사는 완료했지만 저장하지 못했습니다."));
    expect(post).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: /덮어/ })).toBeNull();
    expect(screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href")).not.toContain("text=");
  });

  it("does not prefill a copied draft while its source needs confirmation", () => {
    render(panel([{ ...draft, status: "copied", conditionReview: { required: true, revision: "sample", sources: [] } }]));
    expect(screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href")).not.toContain("text=");
    expect(screen.queryByText("복사 완료 · 이제 게시해 보세요")).toBeNull();
  });

  it("never prefills over-limit historical text", () => {
    render(panel([{ ...draft, status: "copied", body: "x".repeat(281) }]));
    expect(screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href")).not.toContain("text=");
  });
});

it("blocks browser back navigation until unsaved edits are explicitly discarded", async () => {
  const router = createMemoryRouter(
    [
      { path: "/before", element: createElement("p", null, "Previous page") },
      {
        path: "/edit",
        element: createElement(DraftPanel, {
          cid: 1,
          channel: "x",
          lang: "en",
          langs: ["en"],
          onLang: vi.fn(),
          drafts: [draft],
          busy: false,
          onRedraft: async () => true,
          showToast: vi.fn(),
        }),
      },
    ],
    { initialEntries: ["/before", "/edit"], initialIndex: 1 },
  );
  render(createElement(RouterProvider, { router }));
  fireEvent.click(screen.getByRole("button", { name: "수정" }));
  fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "Keep this edit" } });
  await act(async () => {
    await router.navigate(-1);
  });
  fireEvent.click(screen.getByRole("button", { name: "계속 수정" }));
  expect((screen.getByRole("textbox", { name: "초안 본문" }) as HTMLTextAreaElement).value).toBe("Keep this edit");
  expect(router.state.location.pathname).toBe("/edit");
  await act(async () => {
    await router.navigate(-1);
  });
  fireEvent.click(screen.getByRole("button", { name: "수정 내용 버리고 이동" }));
  await waitFor(() => expect(screen.getByText("Previous page")).toBeTruthy());
});

it("shows actionable evidence warnings without requiring hover", () => {
  render(
    panel([
      {
        ...draft,
        lint: [{ rule: "numbers_need_review", ok: false, detail: "제공된 근거에서 찾지 못한 수치: 99%. 원문과 단위를 확인해 주세요." }],
      },
    ]),
  );
  fireEvent.click(screen.getByText("초안에서 확인할 부분"));
  expect(screen.getByText(/제공된 근거에서 찾지 못한 수치: 99%/)).toBeTruthy();
  expect(screen.getByText(/수정 후 저장하면 다시 점검/)).toBeTruthy();
});

describe("service introduction", () => {
  it("rejects a pending ClipboardItem when server review holds an already-copied draft", async () => {
    class Item {
      constructor(readonly data: Record<string, Promise<Blob>>) {}
    }
    vi.stubGlobal("ClipboardItem", Item);
    try {
      const completed: Blob[] = [];
      const write = vi.fn(async (items: Item[]) => {
        completed.push(await items[0].data["text/plain"]);
      });
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
      post.mockResolvedValue({
        ...draft,
        status: "copied",
        copyHeld: true,
        lint: [{ rule: "source_conditions_need_review", ok: false, detail: "PR #42 원문 조건을 확인하세요." }],
      });
      render(panel([{ ...draft, status: "copied" }]));
      fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
      await waitFor(() => expect(screen.getByText(/확인했다면 다시 복사를 눌러 주세요/)).toBeTruthy());
      expect(write).toHaveBeenCalledOnce();
      expect(completed).toEqual([]);
      expect(screen.queryByText("복사 완료 · 이제 게시해 보세요")).toBeNull();
      expect(screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href")).not.toContain("text=");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("holds unchanged, already-copied text when the server finds a new source condition", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const old = { ...draft, status: "copied" as const, lint: [{ rule: "length", ok: true }] };
    post.mockResolvedValue({
      ...old,
      copyHeld: true,
      lint: [{ rule: "source_conditions_need_review", ok: false, detail: "PR #42 원문 조건을 확인하세요." }],
    });
    render(panel([old]));
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(expect.stringContaining("/edit"), expect.objectContaining({ copyIfClean: true })),
    );
    await waitFor(() => expect(screen.getByText(/확인했다면 다시 복사를 눌러 주세요/)).toBeTruthy());
    expect(writeText).not.toHaveBeenCalled();
  });
  it("requires confirmation before copying a draft with source conditions", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      panel([
        { ...draft, lint: [{ rule: "source_conditions_need_review", ok: false, detail: "PR #42 원문 조건의 적용 여부를 확인하세요." }] },
      ]),
    );
    expect(screen.getByText("원문 조건 확인")).toBeTruthy();
    expect(screen.queryByText("형식 점검 통과")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("PR #42"));
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });
  it.each([true, false])("requests an introduction with an existing draft: %s", async (existing) => {
    const onRedraft = vi.fn().mockResolvedValue(true);
    render(
      wrap(
        createElement(DraftPanel, {
          cid: 1,
          channel: "x",
          lang: "en",
          langs: ["en"],
          onLang: vi.fn(),
          drafts: existing ? [draft] : [],
          busy: false,
          onRedraft,
          showToast: vi.fn(),
        }),
      ),
    );
    // 초안이 있으면 드물게 쓰는 동작이라 초안 메뉴에 둔다. 초안이 없으면 바로 보이는 버튼이다.
    if (existing) fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
    fireEvent.click(screen.getByRole(existing ? "menuitem" : "button", { name: "서비스 처음 소개하기" }));
    await waitFor(() => expect(onRedraft).toHaveBeenCalledWith(undefined, true));
    if (existing) expect(screen.getByRole("button", { name: "다시 쓰기" })).toBeTruthy();
  });
  it("explains the introduction budget before generating a Threads draft", () => {
    render(
      wrap(
        createElement(DraftPanel, {
          cid: 1,
          channel: "threads",
          lang: "ko",
          langs: ["ko"],
          onLang: vi.fn(),
          drafts: [],
          busy: false,
          onRedraft: vi.fn(),
          showToast: vi.fn(),
        }),
      ),
    );
    expect(screen.getByRole("button", { name: "서비스 처음 소개하기" }).getAttribute("title")).toContain("최대 6문장 · 500자");
  });
  it("disables introduction while a request is in progress", () => {
    render(
      wrap(
        createElement(DraftPanel, {
          cid: 1,
          channel: "x",
          lang: "en",
          langs: ["en"],
          onLang: vi.fn(),
          drafts: [draft],
          busy: true,
          onRedraft: vi.fn(),
          showToast: vi.fn(),
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
    expect((screen.getByRole("menuitem", { name: "서비스 처음 소개하기" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("menuitem", { name: "변경 소식으로 쓰기" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

it("shows the saved purpose on an introduction draft", () => {
  render(panel([{ ...draft, purpose: "introduction" }]));
  expect(screen.getByText("서비스 소개")).toBeTruthy();
});

it("keeps language switching available on the published screen", () => {
  const onLang = vi.fn();
  render(
    wrap(
      createElement(DraftPanel, {
        cid: 1,
        channel: "x",
        lang: "en",
        langs: ["en", "ko"],
        onLang,
        drafts: [draft],
        publications: [{ id: 7, draftId: draft.id, url: "https://example.test/old" }],
        busy: false,
        onRedraft: vi.fn(),
        showToast: vi.fn(),
      }),
    ),
  );
  expect(screen.getByText("게시 기록을 남겼어요")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "KO" }));
  expect(onLang).toHaveBeenCalledWith("ko");
});

it("lets a new version be published while preserving the old version's publication", async () => {
  const publications = [{ id: 7, draftId: draft.id, url: "https://example.test/old" }];
  const newer = { ...draft, id: 2, version: 2, body: "New unpublished draft" };
  const props = {
    cid: 1,
    channel: "x" as const,
    lang: "en",
    langs: ["en"],
    onLang: vi.fn(),
    publications,
    busy: false,
    onRedraft: vi.fn(),
    showToast: vi.fn(),
  };
  const view = render(wrap(createElement(DraftPanel, { ...props, drafts: [draft] })));
  expect(screen.getByText("게시 기록을 남겼어요")).toBeTruthy();
  view.rerender(wrap(createElement(DraftPanel, { ...props, drafts: [draft, newer] })));
  expect(screen.getByText("New unpublished draft")).toBeTruthy();
  expect(screen.queryByText("이미 게시한 초안입니다.")).toBeNull();
  post.mockResolvedValue({ id: 8 });
  fireEvent.change(screen.getByRole("textbox", { name: /게시글 링크/ }), { target: { value: "https://example.test/new" } });
  fireEvent.click(screen.getByRole("button", { name: "게시 링크 저장" }));
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith("/publications", expect.objectContaining({ draftId: 2, url: "https://example.test/new" })),
  );
  expect(screen.getByRole("link", { name: "https://example.test/new" })).toBeTruthy();
  // A reload with both records must still match the latest draft, regardless of record order.
  view.rerender(
    wrap(
      createElement(DraftPanel, {
        ...props,
        drafts: [draft, newer],
        publications: [...publications, { id: 8, draftId: 2, url: "https://example.test/new" }],
      }),
    ),
  );
  expect(screen.getByRole("link", { name: "https://example.test/new" })).toBeTruthy();
});

it("does not apply an unlinked legacy publication to a new draft", () => {
  render(
    wrap(
      createElement(DraftPanel, {
        cid: 1,
        channel: "x",
        lang: "en",
        langs: ["en"],
        onLang: vi.fn(),
        drafts: [draft],
        publications: [{ id: 7, url: "https://example.test/legacy" }],
        busy: false,
        onRedraft: vi.fn(),
        showToast: vi.fn(),
      }),
    ),
  );
  expect(screen.getByRole("button", { name: "게시했어요 · 링크는 나중에" })).toBeTruthy();
});

it("keeps partially published candidates in the review list", () => {
  set("/candidates", [
    {
      id: 1,
      title: "Other channel ready",
      repo: "a/b",
      type: "release",
      status: "published",
      unpublishedDraftCount: 1,
      evidence: {},
      updatedAt: Date.now(),
      judgment: null,
    },
  ]);
  render(wrap(createElement(Inbox)));
  expect(screen.getByRole("link", { name: "Other channel ready" })).toBeTruthy();
  expect(screen.getByText("검수 대기")).toBeTruthy();
  expect(screen.getByRole("link", { name: "초안 검토" })).toBeTruthy();
});

describe("inbox model setup preflight", () => {
  it.each(["missing-key", "settings-error"])("blocks generation and offers the correct recovery for %s", async (condition) => {
    set("/candidates", [{ id: 1, title: "A change", repo: "a/x", type: "release", status: "new", evidence: {}, updatedAt: Date.now() }]);
    if (condition === "missing-key")
      set("/settings", { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, credentialsConfigured: false } });
    else resources.set("/settings", { error: "offline", reload: vi.fn() });
    render(wrap(createElement(Inbox)));
    fireEvent.click(screen.getByRole("button", { name: "초안 준비" }));
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "모델 설정" }).getAttribute("href")).toBe("/settings?tab=model");
    expect(screen.queryByRole("link", { name: "연결 확인" })).toBeNull();
    if (condition === "settings-error") {
      fireEvent.click(screen.getByRole("button", { name: "설정 다시 불러오기" }));
      expect(resources.get("/settings")!.reload).toHaveBeenCalledOnce();
    }
  });
});

describe("draft version and publication consistency", () => {
  it("saves to the version being edited when a generated version arrives", async () => {
    const view = render(panel());
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "Edit of version one" } });
    view.rerender(panel([{ ...draft, id: 2, version: 2, body: "New generated version", updatedAt: 2 }, draft]));
    expect(screen.getByText("새 버전이 도착했습니다. 수정 내용은 편집을 시작한 v1에 저장됩니다.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "변경 저장" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/drafts/1/edit", expect.objectContaining({ body: "Edit of version one" })));
    expect(post).not.toHaveBeenCalledWith("/drafts/2/edit", expect.anything());
  });

  it("moves to a newly generated version after an earlier edit was saved", async () => {
    post.mockResolvedValue({ ...draft, body: "Saved edit", updatedAt: 2, status: "edited" });
    const view = render(panel());
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "Saved edit" } });
    fireEvent.click(screen.getByRole("button", { name: "변경 저장" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "초안 본문" })).toBeNull());
    view.rerender(
      panel([
        { ...draft, id: 2, version: 2, body: "Rewritten version", updatedAt: 3 },
        { ...draft, body: "Saved edit", updatedAt: 2, status: "edited" },
      ]),
    );
    expect((screen.getByTitle("버전") as HTMLSelectElement).value).toBe("2");
    expect(screen.getByText("Rewritten version")).toBeTruthy();
  });

  it("records the publication against the older version that was edited and copied", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
    post.mockImplementation(async (path: string) =>
      path === "/drafts/1/edit" ? { ...draft, body: "Edited v1", updatedAt: 2, status: "copied" } : { id: 9 },
    );
    const view = render(panel());
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "Edited v1" } });
    view.rerender(panel([{ ...draft, id: 2, version: 2, body: "New generated version", updatedAt: 3 }, draft]));
    fireEvent.click(screen.getByRole("button", { name: "저장하고 복사" }));
    await waitFor(() => expect((screen.getByTitle("버전") as HTMLSelectElement).value).toBe("1"));
    fireEvent.change(screen.getByRole("textbox", { name: /게시글 링크/ }), { target: { value: "https://example.test/v1" } });
    fireEvent.click(screen.getByRole("button", { name: "게시 링크 저장" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/publications", expect.objectContaining({ draftId: 1, url: "https://example.test/v1" })),
    );
  });

  it("keeps the edit and asks before overwriting a draft another tab saved first", async () => {
    post
      .mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409 }))
      .mockResolvedValue({ ...draft, body: "My tab text", updatedAt: 3, status: "edited" });
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "My tab text" } });
    fireEvent.click(screen.getByRole("button", { name: "변경 저장" }));
    await screen.findByText("편집하는 사이 다른 곳에서 이 초안이 먼저 저장되었습니다. 입력한 내용은 그대로 있습니다.");
    expect(post).toHaveBeenLastCalledWith(
      "/drafts/1/edit",
      expect.objectContaining({ body: "My tab text", base: { title: undefined, body: "Original draft" } }),
    );
    expect((screen.getByRole("textbox", { name: "초안 본문" }) as HTMLTextAreaElement).value).toBe("My tab text");
    fireEvent.click(screen.getByRole("button", { name: "내 내용으로 덮어쓰기" }));
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith("/drafts/1/edit", expect.objectContaining({ body: "My tab text", base: undefined })),
    );
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "초안 본문" })).toBeNull());
  });

  it("shows a corrected publication URL immediately after recording a publication", async () => {
    post.mockResolvedValue({ id: 7 });
    render(panel());
    fireEvent.change(screen.getByRole("textbox", { name: /게시글 링크/ }), { target: { value: "https://example.test/original" } });
    fireEvent.click(screen.getByRole("button", { name: "게시 링크 저장" }));
    await screen.findByRole("heading", { name: "게시 기록을 남겼어요" });
    fireEvent.click(screen.getByRole("button", { name: "링크 고치기" }));
    fireEvent.change(screen.getByRole("textbox", { name: "게시글 링크" }), { target: { value: "https://example.test/corrected" } });
    fireEvent.click(screen.getByRole("button", { name: "링크 저장" }));
    await screen.findByRole("link", { name: "https://example.test/corrected" });
    expect(screen.queryByRole("link", { name: "https://example.test/original" })).toBeNull();
  });

  it("opens the requested published version even when a newer unpublished version exists", async () => {
    render(
      wrap(
        createElement(DraftPanel, {
          cid: 1,
          channel: "x",
          lang: "en",
          langs: ["en"],
          onLang: vi.fn(),
          drafts: [{ ...draft, id: 2, version: 2, body: "New version" }, draft],
          publications: [{ id: 7, draftId: 1, url: "https://example.test/published" }],
          initialDraftId: 1,
          busy: false,
          onRedraft: async () => true,
          showToast: vi.fn(),
        }),
      ),
    );
    expect(screen.getByRole("heading", { name: "게시 기록을 남겼어요" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "초안 다시 보기" }));
    expect((screen.getByTitle("버전") as HTMLSelectElement).value).toBe("1");
    expect(screen.getByText("Original draft")).toBeTruthy();
  });
});

it.each([
  ["done", "X, 자동 점검에서 확인할 부분이 있습니다"],
  ["claimed", "X, 쓰는 중"],
  ["failed", "X, 생성 상태를 확인해 주세요"],
])("keeps channel status icons accessible when the job is %s", async (status, label) => {
  set("/jobs/status?candidateId=1", [{ id: 9, candidateId: 1, kind: "draft", channel: "x", lang: "en", executor: "server", status }]);
  set("/settings", { ...DEFAULT_SETTINGS, channelLangs: { x: ["en"], linkedin: ["ko"], show_hn: ["en"] } } as SettingsView);
  set("/keys", []);
  set("/candidates/1", {
    candidate: {
      id: 1,
      title: "A change",
      repo: "a/b",
      type: "release",
      status: "drafted",
      evidence: { repo: "a/b", repoUrl: "https://example.test/a/b" },
      latestJudgmentId: null,
      createdAt: 1,
      updatedAt: 1,
    },
    judgments: [],
    drafts: [
      { ...draft, lint: [{ rule: "no_exclamation", ok: false, detail: "Remove !" }] },
      { ...draft, id: 2, channel: "linkedin", lang: "ko", lint: [{ rule: "has_link", ok: true }] },
    ],
    publications: [],
    signals: [],
    told: [],
    consistency: [],
  });
  render(
    createElement(RouterProvider, {
      router: createMemoryRouter([{ path: "/c/:id", element: createElement(Candidate) }], { initialEntries: ["/c/1"] }),
    }),
  );
  await waitFor(() => expect(screen.getByRole("button", { name: label })).toBeTruthy());
  expect(screen.getByRole("button", { name: /LinkedIn, 초안 준비됨/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show HN, 초안 없음" })).toBeTruthy();
  expect(screen.getByRole("button", { name: label }).getAttribute("title")).toBe(label.slice(3));
  expect(screen.queryByText("생성 작업이 완료됐어요")).toBeNull();
});

it("copies the Threads reply link without recording a draft copy or publication", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const draft = {
    id: 1,
    candidateId: 1,
    channel: "threads",
    lang: "ko",
    version: 1,
    model: "fixture",
    body: "어떤 작업에 쓰시나요?",
    status: "proposed",
    lint: [],
    purpose: "introduction",
    createdAt: 1,
    updatedAt: 1,
  } as Draft;
  render(
    wrap(
      createElement(DraftPanel, {
        cid: 1,
        channel: "threads",
        lang: "ko",
        langs: ["ko"],
        onLang: vi.fn(),
        drafts: [draft],
        busy: false,
        onRedraft: async () => true,
        showToast: vi.fn(),
        homepage: "https://example.test",
        sourceLink: "https://github.com/me/tool",
      }),
    ),
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "답글 링크 복사" })));
  expect(writeText).toHaveBeenCalledWith("https://example.test");
  expect(post).not.toHaveBeenCalled();
});

it.each([true, false])("lets the editor explicitly choose an update with an existing draft: %s", async (existing) => {
  const onRedraft = vi.fn().mockResolvedValue(true);
  render(
    wrap(
      createElement(DraftPanel, {
        cid: 1,
        channel: "threads",
        lang: "ko",
        langs: ["ko"],
        onLang: vi.fn(),
        drafts: existing ? [{ ...draft, channel: "threads", purpose: "introduction" }] : [],
        busy: false,
        onRedraft,
        showToast: vi.fn(),
      }),
    ),
  );
  if (existing) fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
  fireEvent.click(screen.getByRole(existing ? "menuitem" : "button", { name: "변경 소식으로 쓰기" }));
  await waitFor(() => expect(onRedraft).toHaveBeenCalledWith(undefined, false));
  expect(post).not.toHaveBeenCalledWith("/publications", expect.anything());
});

it("shows an actionable introduction question warning instead of an internal rule name", () => {
  const detail = "소개 끝의 일반적인 습관 질문을 삭제하세요. 근거가 있는 사용 흐름을 더하거나 간결하게 끝내세요.";
  render(panel([{ ...draft, purpose: "introduction", lint: [{ rule: "introduction_habit_question", ok: false, detail }] }]));
  expect(screen.getByText("소개 질문 확인").getAttribute("title")).toBe(detail);
  expect(screen.queryByText("introduction_habit_question")).toBeNull();
  fireEvent.click(screen.getByText("초안에서 확인할 부분"));
  expect(screen.getByText(detail)).toBeTruthy();
});

describe("explicit source-condition confirmation", () => {
  const pending: ConditionReviewState = {
    required: true,
    revision: "a".repeat(64),
    sources: [{ kind: "readme", ref: "README", excerpts: ["Cross-device sync, when enabled, uses personal iCloud."] }],
  };
  const confirmed = { ...pending, confirmedAt: 100 };
  const evidence = { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: pending.sources[0].excerpts[0] };
  const props = {
    cid: 1,
    channel: "x" as const,
    lang: "en",
    langs: ["en"],
    onLang: vi.fn(),
    busy: false,
    onRedraft: async () => true,
    showToast: vi.fn(),
    evidence,
  };
  beforeEach(() => {
    vi.stubGlobal("ClipboardItem", undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows source and draft together, blocks repeat copy, and copies only after an explicit confirmation", async () => {
    post.mockImplementation(async (path: string) =>
      path.endsWith("/conditions/confirm") ? confirmed : { ...draft, status: "copied", conditionReview: confirmed },
    );
    render(wrap(createElement(DraftPanel, { ...props, drafts: [{ ...draft, conditionReview: pending }] })));
    expect(screen.getAllByText("Original draft").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cross-device sync, when enabled, uses personal iCloud.").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    expect(post).not.toHaveBeenCalled();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "원문 조건을 확인했습니다" }));
    await waitFor(() => expect(screen.getAllByText("사용자 확인 완료").length).toBeGreaterThan(0));
    expect(post).toHaveBeenCalledWith("/drafts/1/conditions/confirm", { revision: pending.revision });
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledOnce());
    expect(screen.queryByText("자동 정확성 검증 완료")).toBeNull();
  });

  it("does not put a previously copied draft on the clipboard when the server holds a stale view", async () => {
    post.mockResolvedValue({ ...draft, status: "copied", copyHeld: true, conditionReview: pending });
    render(wrap(createElement(DraftPanel, { ...props, drafts: [{ ...draft, status: "copied" }] })));
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    await waitFor(() => expect(screen.getByText("저장했습니다. 원문 조건을 확인한 뒤 복사해 주세요.")).toBeTruthy());
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "원문 조건을 확인했습니다" })).toBeTruthy();
  });

  it("requires a saved edit to be reviewed again and ignores an old local confirmation after source refresh", async () => {
    post.mockResolvedValue(confirmed);
    const view = render(wrap(createElement(DraftPanel, { ...props, drafts: [{ ...draft, conditionReview: pending }] })));
    fireEvent.click(screen.getByRole("button", { name: "원문 조건을 확인했습니다" }));
    await waitFor(() => expect(screen.getAllByText("사용자 확인 완료").length).toBeGreaterThan(0));
    view.rerender(
      wrap(createElement(DraftPanel, { ...props, drafts: [{ ...draft, conditionReview: { ...pending, revision: "b".repeat(64) } }] })),
    );
    expect(screen.queryByText("사용자 확인 완료")).toBeNull();
    expect(screen.getByRole("button", { name: "원문 조건을 확인했습니다" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^수정$/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "Changed draft" } });
    expect((screen.getByRole("button", { name: "원문 조건을 확인했습니다" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("수정 내용을 먼저 저장한 뒤 원문 조건을 확인하세요.")).toBeTruthy();
  });
});

it("explains that a disconnected collection POST may already be running without resending it", async () => {
  set("/sources", [{ id: 3, kind: "github", targets: ["me/tool"], enabled: true }]);
  post.mockRejectedValue(new ApiError("service offline", 0));
  render(wrap(createElement(Inbox)));
  fireEvent.click(screen.getAllByRole("button", { name: /(?:새 변경|첫 글감|새 글감).*가져오기/ })[0]);
  await waitFor(() =>
    expect(
      screen.getByText("수집 서버의 응답을 받지 못했습니다. 요청이 이미 접수됐을 수 있으니 잠시 후 글감 목록과 연결 상태를 확인해 주세요."),
    ).toBeTruthy(),
  );
  expect(post).toHaveBeenCalledTimes(1);
  expect(resources.get("/candidates")!.reload).toHaveBeenCalledOnce();
  expect(resources.get("/sources")!.reload).toHaveBeenCalledOnce();
});

it("shows X weighted length consistently while viewing and editing a Korean body", () => {
  render(panel([{ ...draft, body: `${"가".repeat(130)} https://example.com` }]));
  expect(screen.getByText("284 / 280자").className).toContain("over");
  fireEvent.click(screen.getByRole("button", { name: "수정" }));
  expect(screen.getByText("284/280자")).toBeTruthy();
});
