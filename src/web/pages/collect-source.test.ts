// @vitest-environment jsdom
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppToastProvider } from "../components/ui";
import { ApiError } from "../lib/api";
import Connectors from "./Connectors";

const { resources, send, reload } = vi.hoisted(() => ({ resources: new Map<string, unknown>(), send: vi.fn(), reload: vi.fn() }));
vi.mock("../lib/api", async (original) => ({
  ...(await original<object>()),
  post: send,
  useResource: (path: string) => ({ data: resources.get(path), error: null, reload }),
}));

beforeEach(() => {
  send.mockReset();
  reload.mockReset();
  resources.set("/connectors", { github: { installations: [] }, sessions: { sessionCount14d: 0, sources: [] } });
  resources.set("/sources", [{ id: 7, kind: "github", targets: ["me/one", "me/two"], options: {}, enabled: true }]);
});
afterEach(cleanup);

const collect = async (button: string) => {
  const { container } = render(createElement(MemoryRouter, null, createElement(AppToastProvider, null, createElement(Connectors))));
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(container.querySelector(".inline-notice")).not.toBeNull());
  const notice = container.querySelector(".inline-notice")!;
  return { role: notice.getAttribute("role"), text: notice.querySelector("span")!.textContent };
};

// 서버는 읽지 못한 저장소나 피드를 오류 응답이 아니라 결과 안의 -1 또는 error로 알린다.
const failed = "가져오지 못한 변경이 있습니다. 아래 소스의 안내를 확인한 뒤 다시 시도해 주세요.";
it.each([
  ["이 소스만 가져오기", { 7: { "me/one": -1, "me/two": 2 } }, "alert", failed],
  ["이 소스만 가져오기", { 7: { error: "GitHub /repos/me/one → 401" } }, "alert", failed],
  ["one만", { 7: { "me/one": -1 } }, "alert", failed],
  ["이 소스만 가져오기", { 7: { "me/one": 1, "me/two": 2 } }, "status", "이 소스의 새 변경을 가져왔습니다."],
  ["one만", { 7: { "me/one": 1 } }, "status", "me/one의 새 변경을 가져왔습니다."],
  ["이 소스만 가져오기", { 7: { "me/one": 0, "me/two": 0 } }, "status", "확인을 마쳤습니다. 새로 가져올 변경은 없습니다."],
  [
    "이 소스만 가져오기",
    { pending: true },
    "status",
    "확인을 시작했습니다. 저장소가 많아 몇 분 걸릴 수 있습니다. 끝나면 새 글감이 목록에 자동으로 나타납니다.",
  ],
])("says what collecting one source did: %s %j", async (button, result, role, text) => {
  send.mockResolvedValue(result);
  expect(await collect(button)).toEqual({ role, text });
  expect(reload).toHaveBeenCalled();
});

it("does not call a failed collection a failed connection change", async () => {
  send.mockRejectedValue(new Error("시험 오류"));
  expect(await collect("이 소스만 가져오기")).toEqual({ role: "alert", text: "변경을 가져오지 못했습니다. 시험 오류" });
});

it("says a collection may still be running when no answer came back", async () => {
  send.mockRejectedValue(new ApiError("offline", 0));
  expect((await collect("이 소스만 가져오기")).text).toContain("요청이 이미 접수됐을 수 있으니");
  // 연결이 끊긴 채 다시 읽으면 화면 전체가 오류로 바뀌어 이 안내가 사라진다.
  expect(reload).not.toHaveBeenCalled();
});
