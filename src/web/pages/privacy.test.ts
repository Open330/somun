// @vitest-environment jsdom
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { getTableName, is, Table } from "drizzle-orm";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as schema from "../../infra/db/schema";
import { setLocale } from "../i18n";
import { PRIVACY } from "../i18n/privacy";

afterEach(() => {
  cleanup();
  setLocale("ko");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
  vi.resetModules();
});

it("keeps both languages in step", () => {
  const shape = (l: "ko" | "en") => PRIVACY[l].map((s) => [s.id, s.paragraphs?.length ?? 0, s.items?.length ?? 0]);
  expect(shape("en")).toEqual(shape("ko"));
  expect(JSON.stringify(PRIVACY.en)).not.toMatch(/[가-힣]/);
});

it("is reviewed whenever a table is added or removed", () => {
  // 목록이 달라지면 새 테이블이 담는 정보를 안내(i18n/privacy.ts)에 적었는지 확인하고 고친다.
  const tables = (Object.values(schema) as unknown[]).filter((v): v is Table => is(v, Table)).map((v) => getTableName(v));
  expect(tables.sort()).toEqual(
    "app_state bridge_tokens candidates change_ledger draft_edits draft_reviews drafts examples feedback github_installations guide_suggestions judgments llm_jobs llm_key_state metric_snapshots publications repo_profiles settings signals sources usage_outbox videos".split(
      " ",
    ),
  );
});

const WHO = { operator: "예시 운영자", contact: "privacy@example.com" };
/** 서버가 붙이는 표시(server/seo.ts)와 /api/privacy 응답을 흉내 낸다. */
const open = async (
  path: string,
  { on = true, answer = async () => Response.json(WHO) }: { on?: boolean; answer?: () => Promise<Response> } = {},
) => {
  document.head.innerHTML = on ? '<meta name="somun-privacy" content="on" />' : "";
  vi.stubEnv("VITE_AUTH_URL", "");
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => (String(url).endsWith("/api/privacy") ? answer() : Promise.reject(new TypeError("offline")))),
  );
  const [{ default: App }, { AuthProvider }] = await Promise.all([import("../App"), import("../lib/auth/context")]);
  render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(AuthProvider, null, createElement(App))));
};

it.each(["/privacy", "/Privacy/"])("opens %s without signing in", async (path) => {
  await open(path);
  expect(await screen.findByRole("heading", { level: 1, name: "개인정보 안내" })).toBeTruthy();
  expect(await screen.findByText(WHO.operator)).toBeTruthy();
  expect(screen.getByRole("link", { name: WHO.contact }).getAttribute("href")).toBe(`mailto:${WHO.contact}`);
});

it("stays closed when the server has no operator and contact", async () => {
  await open("/privacy", { on: false });
  await vi.waitFor(() => expect(document.body.textContent).toContain("서비스 서버에 연결하지 못했습니다"));
  expect(screen.queryByRole("heading", { name: "개인정보 안내" })).toBeNull();
});

it("offers a retry when the contact cannot be loaded", async () => {
  let up = false;
  await open("/privacy", { answer: async () => (up ? Response.json(WHO) : Response.json({ error: "x" }, { status: 503 })) });
  expect(await screen.findByText("운영자와 문의처를 불러오지 못했습니다.")).toBeTruthy();
  up = true;
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  expect(await screen.findByText(WHO.operator)).toBeTruthy();
});
