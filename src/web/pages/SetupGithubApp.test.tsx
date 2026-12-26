// @vitest-environment jsdom
import { createElement } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { clearResourceCache } from "../lib/api";
import Connectors from "./Connectors";
import SetupGithubApp from "./SetupGithubApp";

vi.mock("../lib/events", () => ({ subscribeEvents: () => () => {}, resetEvents: vi.fn() }));
vi.mock("../lib/auth/manager", () => ({ getAuthManager: () => null }));
vi.mock("../lib/auth/context", () => ({ useAuth: () => ({ user: null }) }));
afterEach(() => {
  cleanup();
  clearResourceCache();
  vi.unstubAllGlobals();
});
const Where = () => createElement("output", null, useLocation().search);
function open(page: () => React.ReactNode, path: string, answers: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const answer = answers[url.replace("/api", "")];
      return answer === undefined ? new Response('{"error":"down"}', { status: 502 }) : new Response(JSON.stringify(answer));
    }),
  );
  render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(page), createElement(Where)));
}
const app = (rest: object) => ({ "/github/app": { configured: false, canConfigure: false, ...rest }, "/me": { ownerId: "op-1" } });

it("tells a self-hoster exactly which setting is missing", async () => {
  open(SetupGithubApp, "/setup/github-app", app({ setupBlock: "no-admin" }));
  await screen.findByText("SOMUN_ADMIN_OWNER_ID=op-1");
  cleanup();
  clearResourceCache();
  open(SetupGithubApp, "/setup/github-app", app({ setupBlock: "anonymous" }));
  await screen.findByText("SOMUN_ALLOW_ANONYMOUS=true");
});

it("explains a failed return from GitHub next to the button that starts again", async () => {
  open(SetupGithubApp, "/setup/github-app?error=expired", app({ canConfigure: true }));
  expect((await screen.findByRole("alert")).textContent).toContain("다시 시작해 주세요");
  expect(screen.getByRole("button", { name: "GitHub에서 만들기" })).toBeTruthy();
});

it("shows an error with a retry instead of a blank page", async () => {
  const answers: Record<string, unknown> = {};
  open(SetupGithubApp, "/setup/github-app", answers);
  const retry = await screen.findByRole("button", { name: "다시 시도" });
  Object.assign(answers, app({ canConfigure: true }));
  fireEvent.click(retry);
  await screen.findByRole("button", { name: "GitHub에서 만들기" });
});

const github = { mode: "none", appConfigured: false, installations: [], manualTargets: [] };
const sessions = { sessionCount14d: 0 };
it("links to the setup page only while an app is missing and this person can act on it", async () => {
  for (const [rest, shown] of [
    [{ setupBlock: "no-admin" }, true],
    [{ canConfigure: true }, true],
    [{ setupBlock: "not-admin" }, false],
    [{ configured: true, installUrl: "https://github.com/apps/x" }, false],
  ] as const) {
    open(Connectors, "/connectors", { ...app(rest), "/connectors": { github, sessions }, "/sources": [] });
    await screen.findByText("저장소 직접 지정");
    if (shown)
      expect((await screen.findByRole("link", { name: "이 서버의 GitHub App 만들기" })).getAttribute("href")).toBe("/setup/github-app");
    else expect(screen.queryByRole("link", { name: "이 서버의 GitHub App 만들기" })).toBeNull();
    cleanup();
    clearResourceCache();
  }
});

it("says what to do next after the app is created, once", async () => {
  open(Connectors, "/connectors?app=created", {
    ...app({ configured: true, installUrl: "https://github.com/apps/x" }),
    "/connectors": { github: { ...github, appConfigured: true }, sessions },
    "/sources": [],
  });
  await screen.findByText(/GitHub App을 만들었습니다/);
  await waitFor(() => expect(document.querySelector("output")?.textContent).toBe(""));
  expect(screen.getByText(/GitHub App을 만들었습니다/)).toBeTruthy();
});
