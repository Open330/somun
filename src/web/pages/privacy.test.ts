// @vitest-environment jsdom
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { getTableName, is, Table } from "drizzle-orm";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as schema from "../../infra/db/schema";
import { setLocale } from "../i18n";
import { PRIVACY, PRIVACY_EFFECTIVE_DATE } from "../i18n/privacy";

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

/** 계정 로그인 서버와 토큰 모드 서버 모두 "로그인하지 않음"으로 답한다. */
const signedOut = async () => Response.json({ error: "unauthorized" }, { status: 401 });
const offline = () => Promise.reject(new TypeError("offline"));
const WHO = { operator: "예시 운영자", contact: "privacy@example.com" };
/** 서버가 붙이는 표시(server/seo.ts)와 /api/privacy 응답을 흉내 낸다. */
const open = async (
  path: string,
  {
    on = true,
    authUrl = "",
    other = offline,
    answer = async () => Response.json(WHO),
  }: { on?: boolean; authUrl?: string; other?: () => Promise<Response>; answer?: () => Promise<Response> } = {},
) => {
  document.head.innerHTML = on ? '<meta name="somun-privacy" content="on" />' : "";
  vi.stubEnv("VITE_AUTH_URL", authUrl);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => (String(url).endsWith("/api/privacy") ? answer() : other())),
  );
  const [{ default: App }, { AuthProvider }] = await Promise.all([import("../App"), import("../lib/auth/context")]);
  render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(AuthProvider, null, createElement(App))));
};

it.each(["/privacy", "/Privacy/"])("opens %s without signing in", async (path) => {
  await open(path);
  expect(await screen.findByRole("heading", { level: 1, name: "개인정보 안내" })).toBeTruthy();
  expect(screen.getByText("시행일 2026-12-31")).toBeTruthy();
  expect(await screen.findByText(WHO.operator)).toBeTruthy();
  expect(screen.getByRole("link", { name: WHO.contact }).getAttribute("href")).toBe(`mailto:${WHO.contact}`);
});

it.each([
  ["signed out", signedOut],
  ["account server unreachable", offline],
])("shows the contact on the account build: %s", async (_, other) => {
  await open("/privacy", { authUrl: "https://auth.example.com", other });
  expect(await screen.findByText(WHO.operator)).toBeTruthy();
  // 로그아웃이 확정된 뒤에 다시 열어도 같다(토큰을 기다리거나 거절당하지 않는다).
  cleanup();
  const { default: Privacy } = await import("./Privacy");
  render(createElement(Privacy));
  expect(await screen.findByText(WHO.operator)).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.filter(([u]) => String(u) === "/api/privacy")).toHaveLength(2);
});

it("says what the shared model never receives, in both languages", () => {
  expect(PRIVACY_EFFECTIVE_DATE).toBe("2026-12-31");
  const text = (l: "ko" | "en") => JSON.stringify(PRIVACY[l]);
  for (const s of [
    "비공개 저장소의 내용은 공유 모델로 보내지 않습니다",
    "영국, 스위스에서는 공유 모델을 쓸 수 없습니다",
    "국가 코드와 IP 주소를 저장하지 않습니다",
    "최근 14일 안의 마지막 접속",
    "만 14세 이상만",
    "만 18세 이상이라고 확인한 뒤에만",
    "각 회사 약관의 나이 기준",
  ])
    expect(text("ko")).toContain(s);
  for (const s of [
    "do not send private repository content to the shared model",
    "the United Kingdom or Switzerland",
    "does not store this country code or your IP address",
    "last visit within the past 14 days",
    "14 or older",
    "confirm that you are 18 or older",
    "each provider’s age requirements",
  ])
    expect(text("en")).toContain(s);
  expect(text("ko") + text("en")).not.toContain("—");
});

const AGE = "만 14세 이상만 로그인할 수 있습니다.";
it.each([true, false])("tells the age limit next to account sign-in (notice open: %s)", async (on) => {
  await open("/", { on, authUrl: "https://auth.example.com", other: signedOut });
  const note = await screen.findByText(AGE, { exact: false });
  expect(screen.getByRole("button", { name: "GitHub로 시작하기" }).closest(".hero-copy")?.contains(note)).toBe(true);
  expect(note.querySelector('a[href="/privacy"]') !== null).toBe(on);
});

it.each([true, false])("does not show the age limit for token sign-in (notice open: %s)", async (on) => {
  await open("/", { on, other: signedOut });
  const enter = await screen.findByRole("button", { name: "토큰으로 들어가기" });
  expect(document.body.textContent).not.toContain(AGE);
  fireEvent.click(enter);
  expect(await screen.findByPlaceholderText("SOMUN_TOKEN")).toBeTruthy();
  expect(document.body.textContent).not.toContain(AGE);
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
