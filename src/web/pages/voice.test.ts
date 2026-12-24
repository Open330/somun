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
beforeEach(() => {
  gate = null;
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
    return app.request(url, { ...init, signal: undefined, headers: { ...(init.headers as object), Authorization: "Bearer t" } });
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
  await act(async () => {
    await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice: { ...saved(), guide: "다른 창의 지침" } }),
    });
  });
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
