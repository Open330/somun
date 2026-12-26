// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Draft, Publication } from "../../shared/types";
import { postLength } from "../../core/post-length";
import DraftPanel from "./candidate/DraftPanel";

const { post, patch, del } = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn(), del: vi.fn() }));
vi.mock("../lib/api", async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import("../lib/api")>()).ApiError,
  useResource: () => ({ reload() {} }),
  post,
  patch,
  del,
}));
vi.mock("../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));

const HOME = "https://tool.example.com";
const ko: Draft = {
  id: 1,
  candidateId: 1,
  channel: "x",
  lang: "ko",
  version: 1,
  body: `툴 소개 문장입니다.\n${HOME}`,
  status: "proposed",
  lint: [],
  model: "test",
  createdAt: 1,
  updatedAt: 1,
};
const en: Draft = { ...ko, id: 2, lang: "en", body: `Tool intro sentence.\n${HOME}` };
const panel = (d: Draft, extra: Partial<Parameters<typeof DraftPanel>[0]> = {}) =>
  createElement(DraftPanel, {
    key: `x:${d.lang}`,
    cid: 1,
    channel: "x",
    lang: d.lang,
    langs: ["ko", "en"],
    onLang: vi.fn(),
    drafts: [d],
    busy: false,
    onRedraft: async () => true,
    showToast: vi.fn(),
    homepage: HOME,
    ...extra,
  });
const wrap = (el: ReturnType<typeof createElement>) =>
  createElement(RouterProvider, { router: createMemoryRouter([{ path: "*", element: el }]) });
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const marks = () => post.mock.calls.filter(([, i]) => i.markCopied).map(([path, i]) => ({ path, body: i.body }));

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  post.mockReset();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("a copy whose save finishes after switching language copies and marks only the clicked draft", async () => {
  const save = deferred<Draft>();
  post
    .mockImplementationOnce(() => save.promise)
    .mockImplementation(async (_: string, i: { markCopied: boolean; body: string }) => ({
      ...ko,
      body: i.body,
      status: i.markCopied ? "copied" : "proposed",
      updatedAt: 20,
    }));
  const view = render(wrap(panel(ko)));
  fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
  view.rerender(wrap(panel(en)));
  await act(async () => save.resolve({ ...ko, updatedAt: 14 }));
  await waitFor(() => expect(marks()).toHaveLength(1));
  const copied = writeText.mock.calls[0][0] as string;
  expect(marks()[0]).toEqual({ path: "/drafts/1/edit", body: ko.body });
  // 클립보드 글은 검사·기록한 그 초안(한국어)의 추적 링크판이다. 영어 초안은 기록되지 않는다.
  expect(copied.startsWith("툴 소개 문장입니다.")).toBe(true);
  expect(postLength("x", copied)).toBe(postLength("x", ko.body));
  expect(post.mock.calls.every(([path]) => path === "/drafts/1/edit")).toBe(true);
  expect(screen.queryByText("복사 완료 · 이제 게시해 보세요")).toBeNull();
});

it("text typed while a copy is pending is neither copied nor recorded", async () => {
  const save = deferred<Draft>();
  post
    .mockImplementationOnce(() => save.promise)
    .mockImplementation(async (_: string, i: { markCopied: boolean; body: string }) => ({
      ...en,
      body: i.body,
      status: i.markCopied ? "copied" : "edited",
      updatedAt: 20,
    }));
  render(wrap(panel(en)));
  fireEvent.click(screen.getByRole("button", { name: "수정" }));
  const box = screen.getByRole("textbox", { name: "초안 본문" });
  const first = `Edited A.\n${HOME}`;
  fireEvent.change(box, { target: { value: first } });
  fireEvent.click(screen.getByRole("button", { name: "저장하고 복사" }));
  fireEvent.change(box, { target: { value: `Edited B, longer and different.\n${HOME}/other` } });
  await act(async () => save.resolve({ ...en, body: first, status: "edited", updatedAt: 14 }));
  await waitFor(() => expect(marks()).toHaveLength(1));
  expect(post.mock.calls[0][1].body).toBe(first);
  expect(marks()[0].body).toBe(first);
  const copied = writeText.mock.calls[0][0] as string;
  expect(copied.startsWith("Edited A.")).toBe(true);
  expect(copied).not.toContain("/other");
  expect(postLength("x", copied)).toBe(postLength("x", first));
});

it("a clipboard that resolves after a newer version arrives records the copied version, not the new one", async () => {
  const clip = deferred<void>();
  writeText.mockImplementationOnce(() => clip.promise);
  post.mockImplementation(async (_: string, i: { markCopied: boolean; body: string }) => ({
    ...en,
    body: i.body,
    status: i.markCopied ? "copied" : "proposed",
    updatedAt: i.markCopied ? 20 : 14,
  }));
  const view = render(wrap(panel(en)));
  fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  const v2: Draft = { ...en, id: 3, version: 2, body: `Second version.\n${HOME}`, createdAt: 30, updatedAt: 30 };
  view.rerender(
    wrap(
      createElement(DraftPanel, {
        key: "x:en",
        cid: 1,
        channel: "x",
        lang: "en",
        langs: ["ko", "en"],
        onLang: vi.fn(),
        drafts: [{ ...en, updatedAt: 14 }, v2],
        busy: false,
        onRedraft: async () => true,
        showToast: vi.fn(),
        homepage: HOME,
      }),
    ),
  );
  await act(async () => clip.resolve());
  await waitFor(() => expect(marks()).toHaveLength(1));
  expect(marks()[0]).toEqual({ path: "/drafts/2/edit", body: en.body });
  expect((writeText.mock.calls[0][0] as string).startsWith("Tool intro sentence.")).toBe(true);
  const href = screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href")!;
  const text = new URL(href).searchParams.get("text");
  // 작성 화면에 미리 채우는 글이 있다면 복사한 판이어야 한다(새 판을 확인 없이 채우지 않는다).
  if (text !== null) expect(text.startsWith("Tool intro sentence.")).toBe(true);
});

// 늦게 온 이전 복사가 그 뒤에 끝난 다른 언어 복사를 덮으면 안 된다(실제 Chromium·WebKit 하네스에서 재현한 순서).
it.each(["writeText", "ClipboardItem"])(
  "a copy superseded by another language's finished copy writes and records nothing (%s)",
  async (path) => {
    const written: string[] = [];
    if (path === "ClipboardItem") {
      class Item {
        constructor(readonly data: Record<string, Promise<Blob>>) {}
        getType(type: string) {
          return Promise.resolve(this.data[type]);
        }
      }
      vi.stubGlobal("ClipboardItem", Item);
      const write = vi.fn(async (items: Item[]) => {
        written.push(await (await items[0].getType("text/plain")).text());
      });
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write, writeText } });
    } else
      writeText.mockImplementation(async (s: string) => {
        written.push(s);
      });
    try {
      const save = deferred<Draft>();
      const showToast = vi.fn();
      post
        .mockImplementationOnce(() => save.promise)
        .mockImplementation(async (path: string, i: { markCopied: boolean; body: string }) => ({
          ...(path === "/drafts/1/edit" ? ko : en),
          body: i.body,
          status: i.markCopied ? "copied" : "proposed",
          updatedAt: 20,
        }));
      const view = render(wrap(panel(ko, { showToast })));
      fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
      view.rerender(wrap(panel(en, { showToast })));
      fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
      await waitFor(() => expect(marks()).toHaveLength(1));
      await act(async () => save.resolve({ ...ko, updatedAt: 14 }));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(marks()).toEqual([{ path: "/drafts/2/edit", body: en.body }]);
      expect(written).toHaveLength(1);
      expect(written[0].startsWith("Tool intro sentence.")).toBe(true);
      expect(showToast).toHaveBeenCalledOnce();
      expect(screen.getByText("복사 완료 · 이제 게시해 보세요")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

// 언어를 바꾸면 이전 패널은 사라지고 화면 공통 알림만 남는다. 알림만 보고 어느 글의 결과인지 알 수 있어야 한다.
const leaveWhileSaving = async (finish: (save: { resolve: (d: Draft) => void; reject: (e: unknown) => void }) => void) => {
  let resolve!: (d: Draft) => void, reject!: (e: unknown) => void;
  const pending = new Promise<Draft>((a, b) => {
    resolve = a;
    reject = b;
  });
  const showToast = vi.fn();
  post
    .mockImplementationOnce(() => pending)
    .mockImplementation(async (_: string, i: { markCopied: boolean; body: string }) => ({
      ...ko,
      body: i.body,
      status: i.markCopied ? "copied" : "proposed",
      updatedAt: 20,
    }));
  const view = render(wrap(panel(ko, { showToast })));
  fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
  view.rerender(wrap(panel(en, { showToast })));
  await act(async () => finish({ resolve, reject }));
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  expect(showToast).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
  return showToast.mock.calls[0][0] as string;
};

it("names the copied post after switching language", async () => {
  expect(await leaveWhileSaving((s) => s.resolve({ ...ko, updatedAt: 14 }))).toBe(
    "X · KO 글을 복사했습니다. 채널에 게시한 뒤 X · KO 화면에 링크를 남겨주세요.",
  );
  expect(writeText).toHaveBeenCalledOnce();
});

it("reports a copy that failed after switching language instead of dropping the error", async () => {
  writeText.mockRejectedValue(new Error("denied"));
  expect(await leaveWhileSaving((s) => s.resolve({ ...ko, updatedAt: 14 }))).toBe(
    "X · KO: 저장했지만 복사하지 못했습니다. 복사를 한 번 더 눌러 주세요.",
  );
});

it("reports a save that failed after switching language", async () => {
  expect(await leaveWhileSaving((s) => s.reject(new Error("offline")))).toBe("X · KO: 저장하지 못했습니다. offline");
  expect(writeText).not.toHaveBeenCalled();
});

it("does not call a held copy saved-and-done after switching language", async () => {
  const text = await leaveWhileSaving((s) => s.resolve({ ...ko, updatedAt: 14, lint: [{ rule: "numbers_need_review", ok: false }] }));
  expect(text).toMatch(/^X · KO: .*다시 복사를 눌러/);
  expect(writeText).not.toHaveBeenCalled();
});

it("names the language when the channel has several, and stays short when it has one", async () => {
  post.mockImplementation(async (_: string, i: { markCopied: boolean; body: string }) => ({
    ...ko,
    body: i.body,
    status: i.markCopied ? "copied" : "proposed",
    updatedAt: 20,
  }));
  for (const [langs, message] of [
    [["ko", "en"], "X · KO 글을 복사했습니다. 채널에 게시한 뒤 X · KO 화면에 링크를 남겨주세요."],
    [["ko"], "복사했습니다. 채널에 게시한 뒤 아래에 링크를 남겨주세요."],
  ] as const) {
    const showToast = vi.fn();
    render(wrap(panel(ko, { showToast, langs: [...langs] })));
    fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(message));
    cleanup();
  }
});

it.each([
  [
    "a failed publication record",
    (reject: (e: Error) => void) => reject(new Error("offline")),
    "X · KO: 게시 링크를 저장하지 못했습니다. offline",
  ],
  [
    "a saved publication record",
    (_: unknown, resolve: (v: { id: number }) => void) => resolve({ id: 7 }),
    "X · KO: 발행 기록에 저장했습니다.",
  ],
])("names the post for %s after switching language", async (_, finish, message) => {
  let resolve!: (v: { id: number }) => void, reject!: (e: Error) => void;
  const pending = new Promise<{ id: number }>((a, b) => {
    resolve = a;
    reject = b;
  });
  post.mockImplementation(() => pending);
  const showToast = vi.fn();
  const view = render(wrap(panel({ ...ko, status: "copied" }, { showToast })));
  const input = view.container.querySelector<HTMLInputElement>(".publication-form input[inputmode=url]")!;
  fireEvent.change(input, { target: { value: "https://x.com/example/status/1" } });
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(post).toHaveBeenCalledWith("/publications", expect.anything()));
  view.rerender(wrap(panel(en, { showToast })));
  await act(async () => finish(reject, resolve));
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(message));
});

const edited = `고친 문장 30% 빨라졌습니다.\n${HOME}`;
const editThen = (button: string) => {
  fireEvent.click(screen.getByRole("button", { name: "수정" }));
  fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: edited } });
  fireEvent.click(screen.getByRole("button", { name: button }));
};

it("keeps the unverified-number warning visible when an edit is saved after switching language", async () => {
  const save = deferred<Draft>();
  post.mockImplementation(() => save.promise);
  const showToast = vi.fn();
  const view = render(wrap(panel(ko, { showToast })));
  editThen("변경 저장");
  view.rerender(wrap(panel(en, { showToast })));
  await act(async () =>
    save.resolve({ ...ko, body: edited, status: "edited", updatedAt: 14, lint: [{ rule: "numbers_need_review", ok: false }] }),
  );
  await waitFor(() => expect(showToast).toHaveBeenCalled());
  // 알림 칸은 하나라 마지막 문구만 보인다.
  expect(showToast.mock.lastCall![0]).toMatch(/^X · KO: 저장했습니다\. .*수치가 있습니다/);
});

it("does not claim the typed text is kept when a conflict arrives after switching language", async () => {
  const save = deferred<Draft>();
  post.mockImplementation(() =>
    save.promise.then(() => {
      throw Object.assign(new Error("conflict"), { status: 409 });
    }),
  );
  const showToast = vi.fn();
  const view = render(wrap(panel(ko, { showToast })));
  editThen("저장하고 복사");
  view.rerender(wrap(panel(en, { showToast })));
  await act(async () => save.resolve(ko));
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith("X · KO: 다른 곳에서 이 초안을 먼저 바꿔 처리하지 못했습니다. 최신 내용을 확인해 주세요."),
  );
});

it("says a superseded copy was only saved when the newer copy failed", async () => {
  const save = deferred<Draft>();
  post.mockImplementationOnce(() => save.promise).mockRejectedValue(new Error("offline"));
  const showToast = vi.fn();
  const view = render(wrap(panel(ko, { showToast })));
  fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
  view.rerender(wrap(panel(en, { showToast })));
  fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("offline"));
  await act(async () => save.resolve({ ...ko, updatedAt: 14 }));
  await waitFor(() => expect(showToast).toHaveBeenCalledWith("X · KO: 저장했지만 복사하지 않았습니다. 뒤에 누른 다른 복사가 있습니다."));
  expect(writeText).not.toHaveBeenCalled();
});

it.each([
  ["fails", true, "X · KO: 저장하지 못했습니다. offline"],
  ["succeeds", false, "X · KO: 링크를 고쳤습니다."],
])("names the post when correcting its link %s after switching language", async (_, fails, message) => {
  const save = deferred<void>();
  patch.mockImplementation(() =>
    save.promise.then(() => {
      if (fails) throw new Error("offline");
      return {};
    }),
  );
  const showToast = vi.fn();
  const published = {
    id: 5,
    candidateId: 1,
    draftId: 1,
    channel: "x",
    lang: "ko",
    url: "https://x.com/example/status/1",
    publishedAt: 1,
  } as unknown as Publication;
  const view = render(wrap(panel(ko, { showToast, publications: [published] })));
  fireEvent.click(screen.getByRole("button", { name: "링크 고치기" }));
  fireEvent.click(screen.getByRole("button", { name: "링크 저장" }));
  view.rerender(wrap(panel(en, { showToast })));
  await act(async () => save.resolve());
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(message));
});

it("names a custom channel by the label the user gave it", async () => {
  post.mockImplementation(async (_: string, i: { markCopied: boolean; body: string }) => ({
    ...ko,
    body: i.body,
    status: i.markCopied ? "copied" : "proposed",
    updatedAt: 20,
  }));
  const showToast = vi.fn();
  const preset = {
    id: "custom_team",
    label: "팀 뉴스레터",
    defaultLangs: ["ko", "en"],
    maxChars: null,
    hasTitle: false,
    rules: "Facts only.",
    mediaHint: "",
    composeUrl: "",
    runbook: [],
  } as unknown as Parameters<typeof DraftPanel>[0]["preset"];
  render(wrap(panel({ ...ko, channel: "custom_team" }, { showToast, channel: "custom_team", preset })));
  fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
  await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/^팀 뉴스레터 · KO 글을 복사했습니다/)));
});

const review: NonNullable<Draft["conditionReview"]> = {
  revision: "r1",
  required: true,
  sources: [{ kind: "readme", ref: "README", excerpts: ["동기화는 켠 경우에만 동작합니다."] }],
};
const evidence = { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: "동기화는 켠 경우에만 동작합니다." };
const link = {
  id: 5,
  candidateId: 1,
  draftId: 1,
  channel: "x",
  lang: "ko",
  url: "https://x.com/example/status/1",
  publishedAt: 1,
} as unknown as Publication;
const REST: [string, () => void, Partial<Draft>, Publication[], string, string | null, string, () => void][] = [
  [
    "dropping a draft",
    () => {
      fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "버리기 (사유 선택)" }));
      fireEvent.click(screen.getByRole("button", { name: "버리기" }));
    },
    {},
    [],
    "/drafts/1/drop",
    "버렸습니다. 사유가 다음 초안에 반영됩니다.",
    "버리지 못했습니다. 사유는 학습에 쓰이니 다시 시도해 주세요. offline",
    () => expect(screen.queryByRole("button", { name: "버리기" })).toBeNull(),
  ],
  [
    "confirming source conditions",
    () => fireEvent.click(screen.getByRole("button", { name: "원문 조건을 확인했습니다" })),
    { conditionReview: review },
    [],
    "/drafts/1/conditions/confirm",
    null,
    "조건 확인을 저장하지 못했습니다. offline",
    () => expect(screen.getByText("사용자 확인 완료")).toBeTruthy(),
  ],
  [
    "removing a publication record",
    () => fireEvent.click(screen.getByRole("button", { name: "기록 지우기" })),
    {},
    [link],
    "/publications/5",
    "게시 기록을 지웠습니다.",
    "저장하지 못했습니다. offline",
    () => {
      expect(window.confirm).toHaveBeenCalledOnce();
      expect(screen.queryByRole("button", { name: "기록 지우기" })).toBeNull();
    },
  ],
];
describe.each(REST)("%s", (_, act_, draft, publications, path, done, failed, finished) => {
  it.each([
    ["succeeds", false],
    ["fails", true],
  ] as const)("%s: stays on the panel, or names the post after leaving", async (_name, fails) => {
    for (const leave of [false, true]) {
      vi.spyOn(window, "confirm").mockReset().mockReturnValue(true);
      const wait = deferred<void>(),
        showToast = vi.fn();
      const request = vi.fn<(path: string) => Promise<unknown>>(() =>
        wait.promise.then(() => {
          if (fails) throw new Error("offline");
          return { ...review, confirmedAt: 5 };
        }),
      );
      post.mockImplementation(request);
      del.mockImplementation(request);
      const view = render(wrap(panel({ ...ko, ...draft }, { showToast, publications, evidence })));
      act_();
      await waitFor(() => expect(request.mock.calls.map(([p]) => p)).toContain(path));
      if (leave) view.rerender(wrap(panel(en, { showToast })));
      await act(async () => {
        wait.resolve();
        await new Promise((r) => setTimeout(r, 5));
      });
      const shown = fails ? failed : done;
      if (leave) {
        expect(showToast.mock.calls).toEqual(shown === null ? [] : [[`X · KO: ${shown}`]]);
        expect(screen.queryByRole("alert")).toBeNull();
      } else if (fails) {
        expect(screen.getByRole("alert").textContent).toContain(shown);
        expect(showToast).not.toHaveBeenCalled();
      } else {
        expect(showToast.mock.calls).toEqual(shown === null ? [] : [[shown]]);
        expect(screen.queryByRole("alert")).toBeNull();
        finished();
      }
      cleanup();
    }
  });
});
