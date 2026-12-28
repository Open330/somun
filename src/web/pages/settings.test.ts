// @vitest-environment jsdom
import { createElement } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../app/settings";
import { DEFAULT_MODEL } from "../../core/models";
import type { SettingsView } from "../../shared/types";
import { loadCatalog, setLocale } from "../i18n";
import Settings from "./Settings";

const { resource, patch, api, post } = vi.hoisted(() => ({
  resource: { data: undefined as unknown, error: null as string | null, reload: vi.fn() },
  patch: vi.fn(),
  api: vi.fn(),
  post: vi.fn(),
}));
vi.mock("../lib/api", () => ({ useResource: (path: string) => (path === "/settings" ? resource : { data: [] }), patch, api, post }));
const initial = (): SettingsView => ({
  ...structuredClone(DEFAULT_SETTINGS),
  notify: undefined,
  llm: { ...DEFAULT_SETTINGS.llm, apiKeySet: false },
});
function setup(tab = "model") {
  const router = createMemoryRouter(
    [
      { path: "/settings", element: createElement(Settings) },
      { path: "/", element: createElement("p", null, "inbox") },
    ],
    {
      initialEntries: [`/settings?tab=${tab}`],
    },
  );
  const tree = () => createElement(RouterProvider, { router });
  render(tree());
  return {
    router,
    refresh: () =>
      act(async () => {
        await router.navigate(router.state.location.pathname + router.state.location.search, { replace: true });
      }),
  };
}
beforeEach(() => {
  resource.data = initial();
  resource.error = null;
  vi.resetAllMocks();
  patch.mockResolvedValue(initial());
});
afterEach(cleanup);
const value = (name: string) => (screen.getByLabelText(name) as HTMLInputElement).value;

it("shows one fixed Gemini model for analysis and drafting, including saved legacy overrides", () => {
  resource.data = { ...initial(), llm: { ...initial().llm, model: "gemini-3.7-flash", draftModel: "gemini-3.7-flash" } };
  setup();
  for (const label of ["분석 모델 (다이제스트·판단)", "초안 모델 (글 생성만)"]) {
    expect(value(label)).toBe(DEFAULT_MODEL.gemini);
    expect((screen.getByLabelText(label) as HTMLInputElement).disabled).toBe(true);
  }
  expect(screen.getByText(/Gemini는 요약·판단·초안 모두/)).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
});

it("explains that a local worker requires saving and running", () => {
  setup();
  fireEvent.click(screen.getByRole("button", { name: "로컬 에이전트" }));
  expect(screen.getByText(/설정을 저장한 뒤 본인 컴퓨터/)).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
});

it("protects settings on navigation and reload, preserving them when navigation is cancelled", async () => {
  const { router } = setup();
  fireEvent.click(screen.getByRole("button", { name: "OpenAI 호환" }));
  fireEvent.change(screen.getByLabelText("분석 모델 (다이제스트·판단)"), { target: { value: "my-unsaved-model" } });
  const reload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(reload);
  expect(reload.defaultPrevented).toBe(true);
  await act(async () => {
    await router.navigate("/");
  });
  expect(router.state.location.pathname).toBe("/settings");
  fireEvent.click(screen.getByRole("button", { name: "계속 수정" }));
  expect(value("분석 모델 (다이제스트·판단)")).toBe("my-unsaved-model");
  await act(async () => {
    await router.navigate("/");
  });
  fireEvent.click(screen.getByRole("button", { name: "수정 내용 버리고 이동" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
});

it("clears the leave guard after a successful save", async () => {
  const { router } = setup();
  fireEvent.click(screen.getByRole("button", { name: "OpenAI 호환" }));
  fireEvent.change(screen.getByLabelText("분석 모델 (다이제스트·판단)"), { target: { value: "saved-model" } });
  fireEvent.change(screen.getByLabelText(/API 키/), { target: { value: "test-key" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await screen.findByText("저장했습니다");
  await waitFor(() => expect(screen.queryByText("저장하지 않은 설정 변경이 있습니다.")).toBeNull());
  const reload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(reload);
  expect(reload.defaultPrevented).toBe(false);
  await act(async () => {
    await router.navigate("/");
  });
  expect(router.state.location.pathname).toBe("/");
});

it("preserves unsaved model and judgment inputs across background updates and tab changes", async () => {
  const { refresh } = setup();
  fireEvent.click(screen.getByRole("button", { name: "OpenAI 호환" }));
  fireEvent.change(screen.getByLabelText("분석 모델 (다이제스트·판단)"), { target: { value: "my-model" } });
  fireEvent.click(screen.getByRole("button", { name: "판단" }));
  fireEvent.change(screen.getByLabelText("금지 표현"), { target: { value: "my phrase" } });
  resource.data = { ...initial(), bannedPhrases: ["background"], llm: { ...initial().llm, model: "remote-model" } };
  await refresh();
  expect(value("금지 표현")).toBe("my phrase");
  fireEvent.click(screen.getByRole("button", { name: "모델 · 키" }));
  expect(value("분석 모델 (다이제스트·판단)")).toBe("my-model");
});

it("keeps inputs visible when a background fetch fails", async () => {
  const { refresh } = setup();
  fireEvent.click(screen.getByRole("button", { name: "OpenAI 호환" }));
  fireEvent.change(screen.getByLabelText("분석 모델 (다이제스트·판단)"), { target: { value: "keep-me" } });
  resource.error = "offline";
  await refresh();
  expect(value("분석 모델 (다이제스트·판단)")).toBe("keep-me");
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  expect(resource.reload).toHaveBeenCalledOnce();
});

it("prevents duplicate saves and applies the response even if SSE arrives before it", async () => {
  let resolve!: (value: SettingsView) => void;
  patch.mockImplementation(
    () =>
      new Promise<SettingsView>((done) => {
        resolve = done;
      }),
  );
  const { refresh } = setup();
  fireEvent.click(screen.getByRole("button", { name: "OpenAI 호환" }));
  fireEvent.change(screen.getByLabelText("분석 모델 (다이제스트·판단)"), { target: { value: "new-model" } });
  fireEvent.change(screen.getByLabelText(/^API 키/), { target: { value: "test-input" } });
  const save = screen.getByRole("button", { name: "저장" });
  fireEvent.click(save);
  fireEvent.click(save);
  expect(patch).toHaveBeenCalledOnce();
  resource.data = initial();
  await refresh();
  await act(async () =>
    resolve({ ...initial(), llm: { ...initial().llm, provider: "openai", model: "new-model", apiKeySet: true, apiKeyHint: "nput" } }),
  );
  expect(value("분석 모델 (다이제스트·판단)")).toBe("new-model");
  expect((screen.getByLabelText(/^API 키/) as HTMLInputElement).value).toBe("");
  expect(screen.getByText("저장했습니다")).toBeTruthy();
});

it("retains model input on save failure and allows retry", async () => {
  patch.mockRejectedValueOnce(new Error("offline"));
  setup();
  fireEvent.click(screen.getByRole("button", { name: "OpenAI 호환" }));
  fireEvent.change(screen.getByLabelText("분석 모델 (다이제스트·판단)"), { target: { value: "retry-model" } });
  fireEvent.change(screen.getByLabelText(/API 키/), { target: { value: "test-key" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("offline"));
  expect(value("분석 모델 (다이제스트·판단)")).toBe("retry-model");
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
});

it("keeps tab navigation in the URL and follows browser history", async () => {
  const { router } = setup("channels");
  fireEvent.click(screen.getByRole("button", { name: "모델 · 키" }));
  expect(router.state.location.search).toBe("?tab=model");
  await act(async () => {
    await router.navigate(-1);
  });
  expect(screen.getByRole("button", { name: "채널" }).getAttribute("aria-pressed")).toBe("true");
});

it.each(["export", "delete"])("shows recoverable account %s errors", async (action) => {
  api.mockRejectedValue(new Error("offline"));
  post.mockRejectedValue(new Error("offline"));
  setup("account");
  if (action === "delete") fireEvent.change(screen.getByLabelText("현재 작업 공간 데이터 삭제 확인"), { target: { value: "삭제" } });
  fireEvent.click(screen.getByRole("button", { name: action === "export" ? "JSON 내려받기" : "모두 삭제" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("작업을 완료하지 못했습니다"));
  if (action === "delete") expect(value("현재 작업 공간 데이터 삭제 확인")).toBe("삭제");
});

it("saves multi-digit days and decimal weights once, with the save button", async () => {
  setup("judge");
  const days = screen.getByLabelText("일 수");
  fireEvent.change(days, { target: { value: "1" } });
  fireEvent.change(days, { target: { value: "14" } });
  const weight = screen.getByLabelText(/새로움/);
  fireEvent.change(weight, { target: { value: "1.5" } });
  expect(patch).not.toHaveBeenCalled();
  expect(screen.getByText("저장하지 않은 설정 변경이 있습니다.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  const sent = patch.mock.calls[0][1];
  expect(sent.watch).toEqual({ ...initial().watch, recentDays: 14 });
  expect(sent.rubricWeights).toEqual({ ...initial().rubricWeights, novelty: 1.5 });
  await waitFor(() => expect(screen.queryByText("저장하지 않은 설정 변경이 있습니다.")).toBeNull());
});

it("keeps the saved number when a field is left empty and explains all-zero weights", async () => {
  setup("judge");
  fireEvent.change(screen.getByLabelText("일 수"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(patch.mock.calls[0][1].watch.recentDays).toBe(initial().watch.recentDays);
  for (const input of document.querySelectorAll(".weight-input")) fireEvent.change(input, { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(await screen.findByText(/가중치를 모두 0으로/)).toBeTruthy();
  expect(patch).toHaveBeenCalledTimes(1);
});

it("starts a new provider with its own model and key instead of the previous provider's", async () => {
  resource.data = {
    ...initial(),
    llm: { ...initial().llm, model: DEFAULT_MODEL.gemini, draftModel: DEFAULT_MODEL.gemini, apiKeySet: true, apiKeyHint: "9999" },
  };
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Anthropic" }));
  expect(value("분석 모델 (다이제스트·판단)")).toBe("");
  expect(value("초안 모델 (글 생성만)")).toBe("");
  expect(screen.getByText(/지금 저장된 키\(…9999\)는 지워집니다/)).toBeTruthy();
  const save = screen.getByRole("button", { name: "저장" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "저장된 키 삭제" })).toBeNull();
  fireEvent.change(screen.getByLabelText(/API 키/), { target: { value: " new-key " } });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(patch.mock.calls[0][1]).toEqual({ llm: { provider: "anthropic", agentCli: "claude", apiKey: "new-key" }, keepApiKey: false });
});

it("restores the saved model when switching back", () => {
  resource.data = { ...initial(), llm: { ...initial().llm, provider: "openai", model: "saved-model", apiKeySet: true } };
  setup();
  fireEvent.click(screen.getByRole("button", { name: "Anthropic" }));
  fireEvent.click(screen.getByRole("button", { name: "OpenAI 호환" }));
  expect(value("분석 모델 (다이제스트·판단)")).toBe("saved-model");
  expect((screen.getByRole("button", { name: "저장" }) as HTMLButtonElement).disabled).toBe(false);
});

it("asks for a new key when the address changes, and keeps typed values while looking at other providers", async () => {
  const llm = {
    ...initial().llm,
    provider: "openai" as const,
    model: "m",
    baseUrl: "https://one.example.com/v1",
    apiKeySet: true,
    apiKeyHint: "1111",
  };
  resource.data = { ...initial(), llm };
  setup();
  const save = () => (screen.getByRole("button", { name: "저장" }) as HTMLButtonElement).disabled;
  expect(save()).toBe(false);
  fireEvent.change(screen.getByLabelText("Base URL (선택)"), { target: { value: "https://two.example.com/v1" } });
  expect(save()).toBe(true);
  expect(screen.getByText(/지금 저장된 키\(…1111\)는 지워집니다/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Anthropic" }));
  expect(screen.queryByLabelText("Base URL (선택)")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "OpenAI 호환" }));
  expect(value("Base URL (선택)")).toBe("https://two.example.com/v1");
});

it("deletes only the key, keeping the saved address and unsaved edits", async () => {
  const llm = { ...initial().llm, provider: "openai" as const, model: "m", baseUrl: "https://one.example.com/v1", apiKeySet: true };
  resource.data = { ...initial(), llm };
  patch.mockResolvedValue({ ...initial(), llm: { ...llm, apiKeySet: false } });
  setup();
  fireEvent.change(screen.getByLabelText("분석 모델 (다이제스트·판단)"), { target: { value: "typed" } });
  fireEvent.click(screen.getByRole("button", { name: "저장된 키 삭제" }));
  await screen.findByText("저장된 키를 삭제했습니다.");
  expect(patch.mock.calls[0][1]).toMatchObject({
    llm: { provider: "openai", model: "m", baseUrl: "https://one.example.com/v1" },
    keepApiKey: false,
  });
  expect(value("분석 모델 (다이제스트·판단)")).toBe("typed");
});

it("applies typed days when switching to auto, and keeps thresholds left empty", async () => {
  setup("judge");
  fireEvent.change(screen.getByLabelText("일 수"), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("radio", { name: "자동" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/settings", { watch: { mode: "auto", recentDays: 3 } }));
  await waitFor(() => expect((screen.getByLabelText("보류 임계") as HTMLInputElement).closest("fieldset")!.disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("보류 임계"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  expect(patch.mock.calls[1][1].deferThreshold).toBe(initial().deferThreshold);
});

it.each([
  ["en", ["en"]],
  ["ko", ["ko"]],
] as const)("turns a channel on in the language of the %s screen", async (locale, langs) => {
  await loadCatalog(locale);
  setLocale(locale, { choice: false });
  try {
    setup("channels");
    fireEvent.click(screen.getByRole("checkbox", { name: "LinkedIn" }));
    await waitFor(() => expect(patch).toHaveBeenCalledOnce());
    expect(patch.mock.calls[0][1]).toMatchObject({ channelLangs: { linkedin: langs } });
  } finally {
    setLocale("ko", { choice: false });
  }
});

it("states the shared model limits only while the server key is the choice", () => {
  setup();
  const limits = () => screen.queryByText(/비공개 저장소를 분석하지 않습니다.*EEA·영국·스위스/);
  expect(limits()).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/^API 키/), { target: { value: "my-key" } });
  expect(limits()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "로컬 에이전트" }));
  expect(limits()).toBeNull();
});
