// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
import { clearResourceCache } from "../lib/api";
import Candidate from "./Candidate";
import Connectors from "./Connectors";
import Inbox from "./Inbox";
import Products from "./Products";
import Published from "./Published";

const { listeners } = vi.hoisted(() => ({ listeners: new Set<(ev: { resource: string }) => void>() }));
vi.mock("../lib/events", () => ({
  subscribeEvents: (l: (ev: { resource: string }) => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  resetEvents: vi.fn(),
}));
vi.mock("../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("../lib/auth/manager", () => ({ getAuthManager: () => null }));

const evidence = { repo: "a/b", repoUrl: "https://example.test/a/b" };
const candidate = { id: 1, title: "A change", repo: "a/b", type: "release", status: "drafted", evidence, createdAt: 1, updatedAt: 1 };
const draft = {
  id: 1,
  candidateId: 1,
  channel: "x",
  lang: "en",
  version: 1,
  title: null,
  body: "First body",
  status: "proposed",
  lint: [],
  model: "m",
  createdAt: 1,
  updatedAt: 1,
};
const answers: Record<string, unknown> = {
  "/candidates": [candidate],
  "/candidates/1": { candidate, judgments: [], drafts: [draft], publications: [], signals: [], told: [], consistency: [] },
  "/sources": [{ id: 1, kind: "github", targets: ["a/b"], enabled: true }],
  "/connectors": { github: { installations: [] }, sessions: { sessionCount14d: 0 } },
  "/settings": { ...DEFAULT_SETTINGS, channelLangs: { x: ["en"] } },
  "/publications/summary": null,
  "/weekly-pick": null,
  "/model-availability": null,
};
let failure: number | "offline" | null = null;
beforeEach(() => {
  failure = null;
  vi.stubGlobal("fetch", async (url: string) => {
    if (failure === "offline") throw new TypeError("Failed to fetch");
    if (failure) return new Response("{}", { status: failure });
    const path = url.replace("/api", "");
    return new Response(JSON.stringify(path in answers ? answers[path] : []));
  });
});
afterEach(() => {
  cleanup();
  clearResourceCache();
  listeners.clear();
  vi.unstubAllGlobals();
});
const open = (page: () => ReturnType<typeof createElement>) =>
  render(
    createElement(RouterProvider, {
      router: createMemoryRouter([{ path: "/c/:id", element: createElement(page) }], { initialEntries: ["/c/1"] }),
    }),
  );
const refetch = async () => {
  await act(async () => {
    for (const l of [...listeners]) l({ resource: "resync" });
    await new Promise((done) => setTimeout(done, 250));
  });
};
const STALE = "최신 내용을 불러오지 못했습니다. 마지막으로 불러온 내용을 보여 줍니다.";

it.each([
  ["candidates", Inbox, "A change"],
  ["connections", Connectors, "연결 관리"],
  ["products", Products, "제품"],
  ["publications", Published, "발행 기록"],
] as const)("keeps %s on screen when reloading fails, and recovers on retry", async (_, page, text) => {
  open(page);
  await waitFor(() => expect(screen.getAllByText(text).length).toBeGreaterThan(0));
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  failure = 502;
  await refetch();
  expect(screen.getAllByText(text).length).toBeGreaterThan(0);
  expect(screen.getByText(STALE)).toBeTruthy();
  failure = null;
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  await waitFor(() => expect(screen.queryByText(STALE)).toBeNull());
});

it("keeps an unsaved edit when reloading the candidate fails", async () => {
  open(Candidate);
  fireEvent.click(await screen.findByRole("button", { name: /^수정$/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "초안 본문" }), { target: { value: "My unsaved words" } });
  failure = "offline";
  await refetch();
  expect(screen.getByText(STALE)).toBeTruthy();
  expect((screen.getByRole("textbox", { name: "초안 본문" }) as HTMLTextAreaElement).value).toBe("My unsaved words");
  failure = null;
  await refetch();
  expect(screen.queryByText(STALE)).toBeNull();
  expect((screen.getByRole("textbox", { name: "초안 본문" }) as HTMLTextAreaElement).value).toBe("My unsaved words");
});

it("tells the user a collection may have started when the connection drops, without hiding the list", async () => {
  open(Inbox);
  await screen.findAllByText("A change");
  failure = "offline";
  fireEvent.click(screen.getAllByRole("button", { name: /가져오기/ })[0]);
  expect(await screen.findByText(/요청이 이미 접수됐을 수 있으니/)).toBeTruthy();
  await refetch();
  expect(screen.getByText(/요청이 이미 접수됐을 수 있으니/)).toBeTruthy();
  expect(screen.getAllByText("A change").length).toBeGreaterThan(0);
});

it.each([403, 404])("does not keep content the user can no longer open (%s)", async (status) => {
  open(Candidate);
  await screen.findAllByText("A change");
  failure = status;
  await refetch();
  expect(screen.queryByText("A change")).toBeNull();
});

it("shows the error screen when nothing was loaded yet", async () => {
  failure = 502;
  open(Inbox);
  expect(await screen.findByText("글감을 불러오지 못했습니다")).toBeTruthy();
});
