// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { loadCatalog, setLocale } from "../i18n";
import ChannelPresets from "./ChannelPresets";
import { registerCheck, type LintFacts } from "../../core/lint";
import { DEFAULT_SETTINGS } from "../../app/settings";
import { channelSpec } from "../../core/channels";
import type { SettingsView } from "../../shared/types";
const settings = { ...DEFAULT_SETTINGS, llm: { ...DEFAULT_SETTINGS.llm, apiKeySet: false } } as SettingsView;
afterEach(cleanup);
it("shows known identities and creates an editable personal channel from Threads", async () => {
  const onSave = vi.fn().mockResolvedValue(true);
  const onDirty = vi.fn();
  render(createElement(ChannelPresets, { settings, onSave, onDirty }));
  expect(screen.getByText("Threads")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "커스텀 채널 추가" }));
  expect((screen.getByLabelText("시작 프리셋") as HTMLSelectElement).value).toBe("threads");
  fireEvent.change(screen.getByLabelText("채널 이름"), { target: { value: "개발 일지" } });
  fireEvent.change(screen.getByLabelText("대상 독자"), { target: { value: "프로젝트 기여자" } });
  fireEvent.change(screen.getByLabelText("최대 문장 수"), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("링크 위치"), { target: { value: "body" } });
  fireEvent.click(screen.getByRole("button", { name: "프리셋 저장" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  const patch = onSave.mock.calls[0][0];
  expect(patch.customChannels[0]).toMatchObject({
    label: "개발 일지",
    identity: { audience: "프로젝트 기여자" },
    linkPlacement: "body",
    maxSentences: 3,
  });
  expect(patch.customChannels[0].id).toMatch(/^custom_/);
  expect(patch.customChannels[0]).not.toHaveProperty("fixedLang");
  expect(patch.channelLangs[patch.customChannels[0].id]).toEqual(["ko"]);
  expect(patch.channelLangs.x).toEqual(["ko"]);
  await waitFor(() => expect(screen.queryByLabelText("채널 이름")).toBeNull());
});
it("retains the unsaved preset when saving fails", async () => {
  render(createElement(ChannelPresets, { settings, onSave: vi.fn().mockResolvedValue(false), onDirty: vi.fn() }));
  fireEvent.click(screen.getByRole("button", { name: "커스텀 채널 추가" }));
  fireEvent.change(screen.getByLabelText("채널 이름"), { target: { value: "My notes" } });
  fireEvent.click(screen.getByRole("button", { name: "프리셋 저장" }));
  await waitFor(() => expect((screen.getByLabelText("채널 이름") as HTMLInputElement).value).toBe("My notes"));
});
it("starts a personal channel on a plain http address, where randomUUID is missing", async () => {
  const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
  Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
  try {
    const onSave = vi.fn().mockResolvedValue(true);
    render(createElement(ChannelPresets, { settings, onSave, onDirty: vi.fn() }));
    fireEvent.click(screen.getByRole("button", { name: "커스텀 채널 추가" }));
    fireEvent.change(screen.getByLabelText("채널 이름"), { target: { value: "My notes" } });
    fireEvent.click(screen.getByRole("button", { name: "프리셋 저장" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    // 서버가 받는 모양(api.ts)과 같아야 한다.
    expect(onSave.mock.calls[0][0].customChannels[0].id).toMatch(/^custom_[a-z0-9-]{1,64}$/);
  } finally {
    if (original) Object.defineProperty(crypto, "randomUUID", original);
    else delete (crypto as { randomUUID?: unknown }).randomUUID;
  }
});

it("starts a personal channel in English on the English screen", async () => {
  await loadCatalog("en");
  setLocale("en", { choice: false });
  try {
    const onSave = vi.fn().mockResolvedValue(true);
    render(createElement(ChannelPresets, { settings, onSave, onDirty: vi.fn() }));
    fireEvent.click(screen.getByRole("button", { name: "Add custom channel" }));
    fireEvent.change(screen.getByLabelText("Channel name"), { target: { value: "My notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    const saved = onSave.mock.calls[0][0];
    const preset = saved.customChannels[0];
    expect(saved.channelLangs[preset.id]).toEqual(["en"]);
    // 말투 검사가 읽는 낱말만 한국어로 남고, 나머지 안내는 화면 언어로 들어간다.
    expect(JSON.stringify([preset.identity, preset.mediaHint, preset.runbook]).match(/[가-힣]+/g)).toEqual(["해요체"]);
    expect(registerCheck("새 기능을 추가했습니다.", preset, { language: "ko" } as LintFacts, "en")?.ok).toBe(false);
  } finally {
    setLocale("ko", { choice: false });
  }
});

it("shows built-in identities in English but a personal preset exactly as written", async () => {
  await loadCatalog("en");
  setLocale("en", { choice: false });
  try {
    const mine = {
      ...channelSpec("x"),
      id: "custom_mine" as const,
      label: "Mine",
      identity: { ...channelSpec("x").identity!, audience: "빠르게 훑어보는 사용자와 개발자" },
    };
    render(createElement(ChannelPresets, { settings: { ...settings, customChannels: [mine] }, onSave: vi.fn(), onDirty: vi.fn() }));
    expect(screen.getAllByText("Users and developers who skim")).toHaveLength(1);
    expect(screen.getAllByText("빠르게 훑어보는 사용자와 개발자")).toHaveLength(1);
  } finally {
    setLocale("ko", { choice: false });
  }
});
