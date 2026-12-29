// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { Draft } from "@shared/types";
import { loadCatalog, setLocale } from "../../i18n";
import DraftPanel from "./DraftPanel";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("../../lib/api", async (original) => ({ ...(await original<object>()), post }));
vi.mock("../../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../../lib/useDraftReview", () => ({ useDraftReview: () => async () => undefined }));

const draft = (overrides: Partial<Draft> = {}): Draft => ({
  id: 1,
  candidateId: 1,
  channel: "x",
  lang: "ko",
  purpose: "introduction",
  version: 1,
  body: "제품으로 파일을 엽니다.",
  lint: [],
  status: "proposed",
  model: "gemini-3.5-flash-lite",
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});
const dirty = vi.fn();
const show = (drafts: Draft[], channel: Draft["channel"] = "x") =>
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: "/",
          element: (
            <DraftPanel
              cid={1}
              channel={channel}
              lang="ko"
              langs={["ko"]}
              onLang={() => undefined}
              drafts={drafts}
              busy={false}
              onRedraft={async () => true}
              showToast={() => undefined}
              onDirty={dirty}
            />
          ),
        },
      ])}
    />,
  );

afterEach(() => {
  cleanup();
  setLocale("ko");
});

it("shows the original generation source for edited text without claiming current verbatim identity", () => {
  setLocale("ko");
  show([
    draft({
      sourceExcerpt: { url: "https://example.com/official/" },
      body: "사용자가 이후 고친 본문입니다.",
      status: "edited",
      updatedAt: 2,
    }),
  ]);
  const link = screen.getByRole("link", { name: "공식 설명 발췌로 생성" });
  expect(link.getAttribute("href")).toBe("https://example.com/official/");
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(link.getAttribute("title")).toBe("초안 생성에 사용한 공식 설명입니다. 이후 편집한 내용과 다를 수 있습니다.");
});

it("uses the shown version's source rather than assigning provenance to legacy drafts", () => {
  setLocale("ko");
  show([draft({ sourceExcerpt: { url: "https://example.com/original/" } }), draft({ id: 2, version: 2 })]);
  expect(screen.queryByRole("link", { name: "공식 설명 발췌로 생성" })).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "버전" }), { target: { value: "1" } });
  expect(screen.getByRole("link", { name: "공식 설명 발췌로 생성" }).getAttribute("href")).toBe("https://example.com/original/");
});

it("translates the source provenance and its historical meaning into English", async () => {
  await loadCatalog("en");
  setLocale("en");
  show([draft({ sourceExcerpt: { url: "https://example.com/official/" } })]);
  const link = screen.getByRole("link", { name: "Created from official copy excerpts" });
  expect(link.getAttribute("title")).toBe("Official copy used to create this draft. Later edits may differ from the source.");
});

it.each([
  ["ko", "공식 설명을 바탕으로 작성", "초안 생성에 사용한 공식 설명입니다. 이후 편집한 내용과 다를 수 있습니다."],
  ["en", "Written based on official copy", "Official copy used to create this draft. Later edits may differ from the source."],
] as const)("labels adapted generation separately in %s without guaranteeing the edited body", async (locale, label, tooltip) => {
  await loadCatalog(locale);
  setLocale(locale);
  show([
    draft({
      sourceExcerpt: { url: "https://example.com/official/", adapted: true, sourceBody: "생성에 사용한 원문" },
      body: "생성 후 사용자가 편집한 내용입니다.",
      status: "edited",
    }),
  ]);
  const link = screen.getByRole("link", { name: label });
  expect(link.getAttribute("href")).toBe("https://example.com/official/");
  expect(link.getAttribute("title")).toBe(tooltip);
  expect(screen.queryByRole("link", { name: "공식 설명 발췌로 생성" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Created from official copy excerpts" })).toBeNull();
});

it("switches between adapted and legacy excerpt provenance with the shown version", () => {
  setLocale("ko");
  show([
    draft({ sourceExcerpt: { url: "https://example.com/literal/", sourceBody: "원문" } }),
    draft({ id: 2, version: 2, sourceExcerpt: { url: "https://example.com/adapted/", adapted: true } }),
  ]);
  expect(screen.getByRole("link", { name: "공식 설명을 바탕으로 작성" }).getAttribute("href")).toBe("https://example.com/adapted/");
  fireEvent.change(screen.getByRole("combobox", { name: "버전" }), { target: { value: "1" } });
  expect(screen.getByRole("link", { name: "공식 설명 발췌로 생성" }).getAttribute("href")).toBe("https://example.com/literal/");
  expect(screen.queryByRole("link", { name: "공식 설명을 바탕으로 작성" })).toBeNull();
});

it("prefills the X composer only with a copied version, never with an edited one", () => {
  setLocale("ko");
  show([draft({ status: "copied", body: "복사한 본문입니다." })]);
  const copied = screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href")!;
  expect(copied.startsWith("https://x.com/intent/post?text=")).toBe(true);
  expect(new URL(copied).searchParams.get("text")).toContain("복사한 본문입니다.");
  cleanup();
  // 복사한 뒤 고쳐 저장한 판(edited)은 확인 전 내용이므로 빈 작성 화면을 연다.
  show([draft({ status: "edited", body: "고친 뒤 복사하지 않은 본문입니다." })]);
  expect(screen.getByRole("link", { name: /X 작성 화면 열기/ }).getAttribute("href")).toBe("https://x.com/compose/post");
});

it.each([
  ["x", "비워 두면 게시 링크에서 읽습니다."],
  ["threads", "비워 두면 게시 링크에서 읽습니다."],
  ["linkedin", "비워 두면 발행 기록에 계정이 남지 않습니다."],
] as const)("says what really happens when the account is left empty on %s", (channel, hint) => {
  show([draft({ channel })], channel);
  expect(screen.getByLabelText(/게시한 계정/).closest("label")!.textContent).toContain(hint);
});

it("adds the author's remark to the end and shows only that as the change before saving", () => {
  setLocale("ko");
  show([draft({ body: "지난주 식단을 불러옵니다.\n\nhttps://example.com/a" })]);
  fireEvent.click(screen.getByRole("button", { name: "한마디 보태기" }));
  const add = screen.getByRole("button", { name: "붙여서 보기" }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: /글 끝에 붙일 한마디/ }), { target: { value: "저도 매주 옮겨 적었습니다." } });
  fireEvent.click(add);
  expect((screen.getByRole("textbox", { name: "초안 본문" }) as HTMLTextAreaElement).value).toBe(
    "지난주 식단을 불러옵니다. 저도 매주 옮겨 적었습니다.\n\nhttps://example.com/a",
  );
  expect(screen.getByRole("button", { name: "저장하고 복사" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByText(/저도 매주/)).toBeNull();
});

it("keeps the link form folded until the post is copied", () => {
  setLocale("ko");
  show([draft()]);
  const form = () => screen.getByText("이미 게시했나요? 게시글 링크").closest("details")!;
  expect(form().open).toBe(false);
  cleanup();
  show([draft({ status: "copied" })]);
  expect(form().open).toBe(true);
});

it("guards a typed remark and holds it while a copy is still running", () => {
  setLocale("ko");
  post.mockReturnValue(new Promise(() => undefined));
  show([draft()]);
  fireEvent.click(screen.getByRole("button", { name: "한마디 보태기" }));
  const input = screen.getByRole("textbox", { name: /글 끝에 붙일 한마디/ }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "내 말." } });
  expect(dirty).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "초안 복사" }));
  expect((screen.getByRole("button", { name: "붙여서 보기" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.submit(input.closest("form")!);
  expect(input.value).toBe("내 말.");
  expect(screen.queryByRole("textbox", { name: "초안 본문" })).toBeNull();
});

it("keeps the link form open when another version is chosen for the link", () => {
  setLocale("ko");
  show([draft({ status: "copied" }), draft({ id: 2, version: 2, createdAt: 2, updatedAt: 2 })]);
  const form = () => screen.getByText("이미 게시했나요? 게시글 링크").closest("details")!;
  expect(form().open).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /최신 v2/ }));
  expect(form().open).toBe(true);
});
