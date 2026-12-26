// @vitest-environment jsdom
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import Products from "./pages/Products";
import { clearResourceCache } from "./lib/api";

vi.mock("./lib/events", () => ({ subscribeEvents: () => () => {}, resetEvents: vi.fn() }));
vi.mock("./lib/auth/context", () => ({ useAuth: () => ({ enabled: false }) }));
vi.mock("./lib/auth/manager", () => ({ getAuthManager: () => null }));
vi.mock("./pages/Inbox", () => ({ default: () => createElement("p", null, "Signed-in workspace") }));
vi.mock("./pages/Landing", () => ({ default: () => createElement("p", null, "Signed-out landing") }));
afterEach(() => {
  cleanup();
  clearResourceCache();
  vi.unstubAllGlobals();
});
const me = { accountId: "local", ownerId: "local", workspaces: [{ ownerId: "local", primary: true, hasData: true }] };
const serve = (answer: (url: string) => Response) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => answer(url)),
  );
const down = [
  [
    "does not answer",
    () => {
      throw new TypeError("Failed to fetch");
    },
  ],
  ["is restarting", () => new Response("bad gateway", { status: 502 })],
] as const;

it.each(down)(
  "offers a retry instead of the landing page while the server %s",
  async (_name, answer) => {
    serve(answer);
    render(createElement(MemoryRouter, null, createElement(App)));
    expect((await screen.findByRole("alert")).textContent).toContain("서버에 연결하지 못했습니다");
    expect(screen.queryByText("Signed-out landing")).toBeNull();
    serve((url) => (url === "/api/me" ? new Response(JSON.stringify(me)) : new Response("{}", { status: 404 })));
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await screen.findByText("Signed-in workspace", {}, { timeout: 10_000 });
  },
  15_000,
);

it("still shows the landing page to someone who is not signed in", async () => {
  serve(() => new Response('{"error":"unauthorized"}', { status: 401 }));
  render(createElement(MemoryRouter, null, createElement(App)));
  await screen.findByText("Signed-out landing");
});

it("opens the other repositories when no product can be announced yet", async () => {
  const quiet = { repo: "a/quiet", name: "quiet", status: "needs_line", stage: "beta" };
  serve(() => new Response(JSON.stringify([quiet])));
  const view = render(createElement(MemoryRouter, null, createElement(Products)));
  expect((await screen.findByText("quiet")).closest("details")?.open).toBe(true);
  view.unmount();
  clearResourceCache();
  serve(() => new Response(JSON.stringify([{ ...quiet, repo: "a/b", name: "ready one", status: "ready" }, quiet])));
  render(createElement(MemoryRouter, null, createElement(Products)));
  expect((await screen.findByText("quiet")).closest("details")?.open).toBe(false);
});

it("scrolls the narrow menu to the page that is open", async () => {
  serve((url) => (url === "/api/me" ? new Response(JSON.stringify(me)) : new Response("{}", { status: 404 })));
  const size = (name: "offsetLeft" | "offsetWidth", of: (el: HTMLElement) => number) =>
    vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function (this: HTMLElement) {
      return of(this);
    });
  const spies = [size("offsetWidth", () => 40), size("offsetLeft", (el) => (el.getAttribute("href") === "/settings" ? 420 : 0))];
  const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
  try {
    const { container } = render(createElement(MemoryRouter, null, createElement(App)));
    await screen.findByText("Signed-in workspace", {}, { timeout: 10_000 });
    const bar = container.querySelector(".topbar")!;
    fireEvent.click(bar.querySelector('a[href="/settings"]')!);
    await waitFor(() => expect(bar.scrollLeft).toBe(290));
  } finally {
    for (const spy of [...spies, width]) spy.mockRestore();
  }
}, 15_000);
