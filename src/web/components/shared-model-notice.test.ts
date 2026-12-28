// @vitest-environment jsdom
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import type { ModelAvailability } from "@shared/types";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { clearResourceCache, useResource } from "../lib/api";
import { SharedModelNotice } from "./SharedModelNotice";

afterEach(() => {
  cleanup();
  clearResourceCache();
  vi.unstubAllGlobals();
});

function Screen() {
  const { data } = useResource<ModelAvailability>("/model-availability", ["settings"]);
  const block = data?.blocked;
  return createElement(MemoryRouter, null, data ? "ready" : "loading", createElement(SharedModelNotice, { block }));
}

it("clears the 18+ notice after confirming even when no change event arrives", async () => {
  let adult = false;
  // 새로고침 직후처럼 변경 알림 연결이 아직 없다.
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.includes("/events")) return new Promise(() => {});
      if (url.endsWith("/shared-model/adult")) adult = true;
      return Promise.resolve(Response.json({ mode: "shared", models: [], ...(adult ? {} : { blocked: "age" }) }));
    }),
  );
  render(createElement(Screen));
  fireEvent.click(await screen.findByRole("button", { name: "만 18세 이상입니다" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "만 18세 이상입니다" })).toBeNull());
  expect(document.body.textContent).toBe("ready");
});
