// @vitest-environment jsdom
import { EventEmitter } from "node:events";
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import pino from "pino";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppContext } from "../../app/context";
import { openDb, schema } from "../../infra/db/index";
import { getSettings, updateSettings } from "../../app/settings";
import { createApp } from "../../server/app";
import { loadConfig } from "../../server/config";
import { clearResourceCache } from "../lib/api";
import { hasUnsaved } from "../lib/unsaved";
import Voice from "./Voice";

// 진짜 화면·요청 코드·서버를 이어 붙인다. 네트워크와 이벤트 스트림만 메모리로 바꾼다.
let ctx: AppContext;
/** 다음 PATCH/POST 응답을 붙잡아 두는 문. */
let gate: Promise<void> | null;
/** 서버가 PATCH를 처리한 뒤 응답만 늦추는 문. */
let slow: Promise<void> | null;
beforeEach(() => {
  gate = null;
  slow = null;
  ctx = {
    db: openDb(":memory:"),
    log: pino({ level: "silent" }),
    env: { introductionEditor: false },
    bus: new EventEmitter(),
    usage: { record: vi.fn() } as unknown as AppContext["usage"],
  };
  const app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "t" }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (gate && ["PATCH", "POST"].includes(init.method ?? "") && !url.includes("/events")) await gate;
    const answer = await app.request(url, {
      ...init,
      signal: undefined,
      headers: { ...(init.headers as object), Authorization: "Bearer t" },
    });
    if (slow && init.method === "PATCH") await slow;
    return answer;
  });
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      private send = (event: unknown) => this.dispatchEvent(new MessageEvent("change", { data: JSON.stringify(event) }));
      constructor() {
        super();
        ctx.bus.on("change", this.send);
      }
      close() {
        ctx.bus.off("change", this.send);
      }
    },
  );
});
afterEach(() => {
  cleanup();
  clearResourceCache();
  vi.unstubAllGlobals();
  ctx.db.$client.close();
});

const guideBox = () => screen.getByPlaceholderText<HTMLTextAreaElement>("비워 두면 프리셋 지침만 씁니다.");
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const click = (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
const suggest = (rule: string) =>
  ctx.db
    .insert(schema.guideSuggestions)
    .values({ ownerId: "local", rule, normalized: rule, category: "voice", sources: [], createdAt: 1, updatedAt: 1 })
    .run();
const examples = () =>
  ctx.db
    .select()
    .from(schema.examples)
    .all()
    .map((e) => e.body);
const saved = () => getSettings(ctx, "local").voice;
const open = async () => {
  const router = createMemoryRouter(
    [
      { path: "/voice", element: createElement(Voice) },
      { path: "/", element: createElement("p", null, "글감 화면") },
    ],
    { initialEntries: ["/voice"] },
  );
  render(createElement(RouterProvider, { router }));
  await screen.findByRole("button", { name: "지침 저장" });
  return router;
};
const leaveBlocked = async (router: Awaited<ReturnType<typeof open>>) => {
  const reload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(reload);
  await act(() => router.navigate("/"));
  return [reload.defaultPrevented, hasUnsaved(), router.state.location.pathname === "/voice"];
};

it("asks before leaving with an unsaved guide, and keeps it when the answer is to stay", async () => {
  const router = await open();
  type(guideBox(), "링크는 마지막 줄에");
  expect(await leaveBlocked(router)).toEqual([true, true, true]);
  expect(document.activeElement?.textContent).toBe("계속 수정");
  await click("계속 수정");
  expect(guideBox().value).toBe("링크는 마지막 줄에");
  await act(() => router.navigate("/"));
  await click("수정 내용 버리고 이동");
  expect(router.state.location.pathname).toBe("/");
  expect(hasUnsaved()).toBe(false);
});

it("asks before leaving with an unsaved example, but not after it is saved", async () => {
  const router = await open();
  await click("예시 직접 추가");
  type(screen.getByPlaceholderText("내가 실제로 올렸거나 올리고 싶은 문장"), "내가 쓴 문장입니다.");
  expect(await leaveBlocked(router)).toEqual([true, true, true]);
  await click("계속 수정");
  await click("추가");
  await screen.findByText("추가했습니다");
  expect(examples()).toContain("내가 쓴 문장입니다.");
  expect(await leaveBlocked(router)).toEqual([false, false, false]);
});

it("does not ask when nothing was typed or the guide was saved", async () => {
  const router = await open();
  type(guideBox(), "링크는 마지막 줄에");
  await click("지침 저장");
  await screen.findByText("문체를 저장했습니다. 다음 초안부터 적용됩니다.");
  expect(saved().guide).toBe("링크는 마지막 줄에");
  expect(guideBox().value).toBe("링크는 마지막 줄에");
  expect(await leaveBlocked(router)).toEqual([false, false, false]);
});

it("keeps an accepted suggestion when an unsaved guide is saved afterwards", async () => {
  suggest("이모지를 쓰지 않기");
  await open();
  await screen.findByText("이모지를 쓰지 않기");
  type(guideBox(), "링크는 마지막 줄에");
  await click("지침에 추가");
  await screen.findByText("지침에 추가했습니다.");
  await waitFor(() => expect(guideBox().value).toBe("링크는 마지막 줄에\n이모지를 쓰지 않기"));
  await click("지침 저장");
  await screen.findByText("문체를 저장했습니다. 다음 초안부터 적용됩니다.");
  expect(saved().guide).toBe("링크는 마지막 줄에\n이모지를 쓰지 않기");
});

it("does not overwrite a guide that changed just before saving", async () => {
  suggest("이모지를 쓰지 않기");
  await open();
  await screen.findByText("이모지를 쓰지 않기");
  type(guideBox(), "링크는 마지막 줄에");
  // 승인 응답 뒤 새 설정이 도착하기 전에 저장을 누른다.
  await click("지침에 추가");
  await click("지침 저장");
  await screen.findByText(/지침이 그사이 바뀌었습니다/);
  expect(saved().guide).toBe("이모지를 쓰지 않기");
  await waitFor(() => expect(guideBox().value).toBe("링크는 마지막 줄에\n이모지를 쓰지 않기"));
  await click("지침 저장");
  await waitFor(() => expect(saved().guide).toBe("링크는 마지막 줄에\n이모지를 쓰지 않기"));
});

it("keeps an accepted suggestion when another voice option is changed right after", async () => {
  suggest("이모지를 쓰지 않기");
  await open();
  await screen.findByText("이모지를 쓰지 않기");
  await click("지침에 추가");
  await act(async () => fireEvent.click(screen.getByRole("checkbox")));
  await waitFor(() => expect(saved().useExamples).toBe(false));
  expect(saved().guide).toBe("이모지를 쓰지 않기");
});

it("shows a guide rewritten elsewhere instead of silently replacing either text", async () => {
  updateSettings(ctx, "local", { voice: { guide: "처음 지침" } });
  await open();
  type(guideBox(), "여기서 쓴 지침");
  await elsewhere("다른 창의 지침");
  const notice = await screen.findByText(/다른 곳에서 지침이 바뀌었습니다/);
  expect(notice.parentElement!.textContent).toContain("다른 창의 지침");
  expect(guideBox().value).toBe("여기서 쓴 지침");
  await click("지침 저장");
  await waitFor(() => expect(saved().guide).toBe("여기서 쓴 지침"));
  await waitFor(() => expect(screen.queryByText(/다른 곳에서 지침이 바뀌었습니다/)).toBeNull());
});

it("does not take typing that the save in progress would discard", async () => {
  await open();
  let release = () => undefined as void;
  gate = new Promise((done) => (release = done));
  type(guideBox(), "링크는 마지막 줄에");
  await click("지침 저장");
  expect(guideBox().readOnly).toBe(true);
  gate = null;
  release();
  await waitFor(() => expect(guideBox().readOnly).toBe(false));
  await click("예시 직접 추가");
  const box = screen.getByPlaceholderText<HTMLTextAreaElement>("내가 실제로 올렸거나 올리고 싶은 문장");
  gate = new Promise((done) => (release = done));
  type(box, "예시 하나");
  await click("추가");
  await click("추가");
  expect(box.readOnly).toBe(true);
  gate = null;
  release();
  await screen.findByText("추가했습니다");
  expect(examples().filter((body) => body === "예시 하나")).toHaveLength(1);
});

const elsewhere = (guide: string) => act(async () => void updateSettings(ctx, "local", { voice: { guide } }));
const conflict = /다른 곳에서 지침이 바뀌었습니다/;

it("keeps showing a guide rewritten elsewhere when a suggestion is accepted on top of it", async () => {
  updateSettings(ctx, "local", { voice: { guide: "처음 지침" } });
  suggest("이모지를 쓰지 않기");
  await open();
  await screen.findByText("이모지를 쓰지 않기");
  type(guideBox(), "여기서 쓴 지침");
  await elsewhere("다른 창의 지침");
  await screen.findByText(conflict);
  await click("지침에 추가");
  await waitFor(() => expect(guideBox().value).toBe("여기서 쓴 지침\n이모지를 쓰지 않기"));
  expect(screen.getByText(conflict).parentElement!.textContent).toContain("다른 창의 지침");
});

it("stops showing the other guide once it is the same as the text here", async () => {
  updateSettings(ctx, "local", { voice: { guide: "처음 지침" } });
  await open();
  type(guideBox(), "여기서 쓴 지침");
  await elsewhere("다른 창의 지침");
  await screen.findByText(conflict);
  await elsewhere("여기서 쓴 지침");
  await waitFor(() => expect(screen.queryByText(conflict)).toBeNull());
  type(guideBox(), "여기서 더 쓴 지침");
  expect(screen.queryByText(conflict)).toBeNull();
});

it("can still save when another window adds a line before a slow save answers", async () => {
  await open();
  type(guideBox(), "링크는 마지막 줄에");
  let release = () => undefined as void;
  slow = new Promise((done) => (release = done));
  await click("지침 저장");
  await waitFor(() => expect(saved().guide).toBe("링크는 마지막 줄에"));
  await elsewhere("링크는 마지막 줄에\n이모지를 쓰지 않기");
  // 이벤트로 새 설정이 응답보다 먼저 도착하게 한다.
  await act(() => new Promise((done) => setTimeout(done, 300)));
  slow = null;
  release();
  await waitFor(() => expect(guideBox().readOnly).toBe(false));
  expect(guideBox().value).toBe("링크는 마지막 줄에\n이모지를 쓰지 않기");
  type(guideBox(), "새로 쓴 지침");
  await click("지침 저장");
  await waitFor(() => expect(saved().guide).toBe("새로 쓴 지침"));
});

it("moves focus to the question every time leaving is blocked, and drops it once saved", async () => {
  const router = await open();
  type(guideBox(), "링크는 마지막 줄에");
  for (let i = 0; i < 2; i++) {
    guideBox().focus();
    await act(() => router.navigate("/"));
    expect(document.activeElement?.textContent).toBe("계속 수정");
  }
  await click("지침 저장");
  await waitFor(() => expect(saved().guide).toBe("링크는 마지막 줄에"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "계속 수정" })).toBeNull());
  expect(router.state.location.pathname).toBe("/voice");
  await act(() => router.navigate("/"));
  expect(router.state.location.pathname).toBe("/");
});

it("does not let a tab from before the update replace a guide it has not seen", async () => {
  // 예전 화면은 문체 전체를 보내고, 고치기 시작한 지침(guideBase)은 보내지 않는다.
  const old = (voice: object) =>
    fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voice }) });
  const opened = saved();
  updateSettings(ctx, "local", { voice: { guide: "다른 창의 지침" } });
  for (const voice of [
    { ...opened, guide: "옛 탭에서 쓴 지침" },
    { ...opened, guide: "처음 지침", useExamples: false },
  ]) {
    const answer = await old(voice);
    expect(answer.status).toBe(409);
    expect((await answer.json()).error).toContain("새로고침");
  }
  expect(saved()).toMatchObject({ guide: "다른 창의 지침", useExamples: true });
  expect((await old({ ...saved(), useExamples: false })).status).toBe(200);
  expect((await old({ preset: "plain" })).status).toBe(200);
  expect(saved()).toMatchObject({ guide: "다른 창의 지침", useExamples: false, preset: "plain" });
});

it("does not let a tab from before the update bring back a guide cleared elsewhere", async () => {
  const old = (voice: object) =>
    fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ voice }) });
  updateSettings(ctx, "local", { voice: { guide: "지운 지침" } });
  const opened = saved();
  await open();
  type(guideBox(), "");
  await click("지침 저장");
  await waitFor(() => expect(saved().guide).toBe(""));
  // 예전 화면은 프리셋이나 예시 설정만 바꿔도 열 때 받은 지침을 함께 보낸다.
  for (const voice of [
    { ...opened, useExamples: false },
    { ...opened, guide: "지운 지침에 덧붙인 줄" },
  ])
    expect((await old(voice)).status).toBe(409);
  expect(saved()).toMatchObject({ guide: "", useExamples: true });
  // 지침을 건드리지 않는 저장은 예전 화면에서도 된다.
  expect((await old({ ...saved(), useExamples: false })).status).toBe(200);
  expect(saved()).toMatchObject({ guide: "", useExamples: false });
});
