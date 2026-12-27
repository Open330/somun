// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
import { hasUnsaved } from "../lib/unsaved";
import Candidate from "./Candidate";

const { resources, patch } = vi.hoisted(() => ({ resources: new Map<string, unknown>(), patch: vi.fn() }));
vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  useResource: (path: string) => ({ data: resources.get(path), reload: () => undefined }),
  post: vi.fn(async () => ({})),
  patch,
}));
vi.mock("../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../components/GenerationStatus", () => ({ GenerationStatus: () => null }));
vi.mock("./candidate/VideoBlock", () => ({ default: () => null }));
vi.mock("./candidate/LaunchCheckBlock", () => ({ default: () => null }));

beforeEach(() => {
  patch.mockReset().mockResolvedValue({});
  resources.set("/settings", DEFAULT_SETTINGS);
  const profile = { what: "A tool", audience: "Devs", why: "", claims: [], limitations: [], avoid: [], unreleased: [], stage: "beta" };
  for (const id of [1, 2])
    resources.set(`/candidates/${id}`, {
      candidate: {
        id,
        title: `글감 ${id}`,
        type: "release",
        status: "drafted",
        repo: "a/b",
        evidence: { repo: "a/b", repoUrl: "https://example.test" },
      },
      judgments: [],
      consistency: [],
      told: [],
      publications: [],
      profile: { repo: "a/b", model: "m", updatedAt: 1, editedFields: [], auto: {}, profile },
      drafts: [
        {
          id,
          candidateId: id,
          channel: "x",
          lang: "ko",
          version: 1,
          status: "proposed",
          body: "원문",
          lint: [],
          model: "m",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
});
afterEach(cleanup);

const open = async () => {
  const router = createMemoryRouter(
    [
      { path: "/before", element: createElement("p", null, "이전 화면") },
      { path: "/c/:id", element: createElement(Candidate) },
    ],
    { initialEntries: ["/before", "/c/1"], initialIndex: 1 },
  );
  render(createElement(RouterProvider, { router }));
  await screen.findByRole("heading", { name: "글감 1" });
  return { go: (to: string | number) => act(() => router.navigate(to as string)), at: () => router.state.location };
};
const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const reloadAsks = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

const EDITS = [
  { what: "초안", start: "수정", label: "초안 본문" },
  { what: "프로필", start: "고치기", label: "무엇인가" },
];
it.each(EDITS)("asks before leaving with an unsaved $what", async ({ start, label }) => {
  const { go, at } = await open();
  await click(start);
  // 칸을 열기만 했으면 묻지 않는다.
  expect([reloadAsks(), hasUnsaved()]).toEqual([false, false]);
  type(label, "적던 내용");
  expect([reloadAsks(), hasUnsaved()]).toEqual([true, true]);
  await go(-1);
  expect(document.activeElement?.textContent).toBe("계속 수정");
  await click("계속 수정");
  expect((screen.getByLabelText(label) as HTMLTextAreaElement).value).toBe("적던 내용");
  await go("/c/2");
  expect(at().pathname).toBe("/c/1");
  await click("수정 내용 버리고 이동");
  await screen.findByRole("heading", { name: "글감 2" });
  expect([reloadAsks(), hasUnsaved()]).toEqual([false, false]);
  await go("/before");
  expect(screen.getByText("이전 화면")).toBeTruthy();
});

it("keeps asking for the draft when only the profile edit is dropped", async () => {
  const { go, at } = await open();
  await click("수정");
  type("초안 본문", "적던 초안");
  await click("고치기");
  type("무엇인가", "적던 설명");
  const profile = screen.getByLabelText("무엇인가").closest("section")!;
  await act(async () => fireEvent.click([...profile.querySelectorAll("button")].find((b) => b.textContent === "취소")!));
  expect(hasUnsaved()).toBe(true);
  await go("/before");
  expect(at().pathname).toBe("/c/1");
});

it("does not ask when a profile edit survives the move or was saved", async () => {
  const { go, at } = await open();
  await click("고치기");
  type("무엇인가", "적던 설명");
  await go("/c/1?from=1");
  expect(at().search).toBe("?from=1");
  expect((screen.getByLabelText("무엇인가") as HTMLTextAreaElement).value).toBe("적던 설명");
  await click("저장");
  await waitFor(() => expect(screen.queryByLabelText("무엇인가")).toBeNull());
  expect(patch).toHaveBeenCalledWith("/profiles/a/b", { what: "적던 설명" });
  await go("/before");
  expect(screen.getByText("이전 화면")).toBeTruthy();
});

it("asks before a link to another draft replaces the one being edited", async () => {
  const { go, at } = await open();
  await click("수정");
  type("초안 본문", "적던 초안");
  await go("/c/1?draft=1");
  expect(at().search).toBe("");
  expect((screen.getByLabelText("초안 본문") as HTMLTextAreaElement).value).toBe("적던 초안");
});
