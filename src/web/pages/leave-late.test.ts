// @vitest-environment jsdom
import { createElement, type ComponentType } from "react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
import { AppToastProvider } from "../components/ui";
import Connectors from "./Connectors";
import Settings from "./Settings";
import Voice from "./Voice";

const { resources, send } = vi.hoisted(() => ({ resources: new Map<string, unknown>(), send: vi.fn() }));
vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  api: send,
  post: send,
  patch: send,
  del: send,
  useResource: (path: string | null) => ({ data: path ? resources.get(path) : undefined, error: null, reload: () => undefined }),
}));

let answer: { resolve: (value: unknown) => void; reject: (error: Error) => void };
beforeEach(() => {
  resources.set("/settings", { ...DEFAULT_SETTINGS, notify: { weekly: false, discordWebhookSet: true }, llm: { provider: "local-agent" } });
  resources.set("/examples", []);
  resources.set("/sources", []);
  resources.set("/connectors", { github: { installations: [] }, sessions: { sessionCount14d: 0, sources: [] } });
  send.mockReset().mockImplementation(() => new Promise((resolve, reject) => (answer = { resolve, reject })));
});
afterEach(cleanup);

/** 화면에서 저장을 시작하고, 응답이 오기 전에 떠나거나(leave) 머문다. 보이는 알림을 돌려준다. */
const start = async (page: ComponentType, path: string, act1: () => HTMLElement, leave: boolean) => {
  const shell = createElement(AppToastProvider, null, createElement(Outlet));
  const router = createMemoryRouter(
    [
      {
        element: shell,
        children: [
          { path: "/page", element: createElement(page) },
          { path: "/", element: createElement("p", null, "글감 화면") },
        ],
      },
    ],
    { initialEntries: [`/page${path}`] },
  );
  const view = render(createElement(RouterProvider, { router }));
  await act(async () => fireEvent.click(act1()));
  expect(send).toHaveBeenCalledOnce();
  if (leave) {
    await act(() => router.navigate("/"));
    await screen.findByText("글감 화면");
  }
  const shown = () => [...view.container.querySelectorAll(".toast, [role=alert]")].map((x) => x.textContent);
  return {
    fail: async () => (await act(async () => answer.reject(new Error("시험 오류"))), shown()),
    succeed: async (value: unknown) => (await act(async () => answer.resolve(value)), shown()),
  };
};
const box = (name: RegExp) => () => screen.getByRole("checkbox", { name });
const button = (name: string) => () => screen.getByRole("button", { name });
const blog = () => {
  fireEvent.change(screen.getByLabelText("블로그 주소 또는 RSS 주소"), { target: { value: "https://blog.example.com/feed.xml" } });
  return screen.getByRole("button", { name: "블로그 연결" });
};
const cases = [
  ["설정", Settings, "?tab=notify", box(/월요일 10:00/), "설정을 저장하지 못했습니다. 시험 오류"],
  ["설정", Settings, "?tab=notify", button("지금 시험 발송"), "시험 발송을 하지 못했습니다. 시험 오류"],
  ["문체", Voice, "", box(/내가 복사한 글을/), "저장하지 못했습니다. 시험 오류"],
  ["연결 관리", Connectors, "", blog, "연결을 변경하지 못했습니다. 시험 오류"],
] as const;

it.each(cases)("%s: a failure that arrives after leaving is still shown (%#)", async (name, page, path, target, message) => {
  expect(await (await start(page, path, target, true)).fail()).toEqual([`${name} — ${message}`]);
  cleanup();
  send.mockClear();
  expect(await (await start(page, path, target, false)).fail()).toEqual([message]);
});

it("names the page when a success arrives after leaving", async () => {
  expect(await (await start(Settings, "?tab=notify", button("지금 시험 발송"), true)).succeed({})).toEqual([
    "설정 — 보냈습니다. Discord를 확인하세요.",
  ]);
});

it("does not pull the reader to GitHub when the install link arrives after leaving", async () => {
  resources.set("/github/app", { configured: true, installUrl: "https://github.com/apps/x" });
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  const install = () => screen.getAllByRole("button", { name: /GitHub 연결/ })[0];
  const link = { url: "https://github.com/apps/x/installations/new?state=s" };
  try {
    expect(await (await start(Connectors, "", install, true)).succeed(link)).toEqual([
      "연결 관리 — GitHub 연결 페이지로 이동하지 않았습니다. 계속하려면 연결 관리에서 다시 눌러 주세요.",
    ]);
    expect(assign).not.toHaveBeenCalled();
    cleanup();
    send.mockClear();
    expect(await (await start(Connectors, "", install, false)).succeed(link)).toEqual([]);
    expect(assign).toHaveBeenCalledExactlyOnceWith(link.url);
  } finally {
    vi.unstubAllGlobals();
  }
});
