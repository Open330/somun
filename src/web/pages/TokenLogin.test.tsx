// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import TokenLogin from "./TokenLogin";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function submit(answer: (url: string) => Promise<Response>) {
  const onDone = vi.fn();
  const fetch = vi.fn((url: string) => answer(url));
  vi.stubGlobal("fetch", fetch);
  render(createElement(TokenLogin, { onDone }));
  fireEvent.change(screen.getByLabelText("접근 토큰"), { target: { value: "a-token" } });
  fireEvent.click(screen.getByRole("button", { name: "들어가기" }));
  return { onDone, fetch };
}
const status =
  (session: number, me = 200) =>
  async (url: string) =>
    new Response("{}", { status: url === "/api/session" ? session : me });

it.each([
  ["a wrong token", status(401), /토큰이 맞지 않습니다/],
  ["an address the server does not know", async () => new Response('{"error":"origin mismatch"}', { status: 403 }), /SOMUN_PUBLIC_URL/],
  ["a firewall in front", async () => new Response("blocked", { status: 403 }), /방화벽이나 프록시/],
  ["a server error", status(502), /서버가 제대로 응답하지 않아/],
  ["no connection", () => Promise.reject(new TypeError("failed")), /서버가 제대로 응답하지 않아/],
  ["a dropped cookie", status(200, 401), /로그인 쿠키를 저장하지 않았습니다/],
])("names the reason after %s and lets the person try again", async (_name, answer, message) => {
  const { onDone } = submit(answer);
  expect((await screen.findByRole("alert")).textContent).toMatch(message);
  expect(onDone).not.toHaveBeenCalled();
  expect((screen.getByRole("button", { name: "들어가기" }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByLabelText("접근 토큰") as HTMLInputElement).value).toBe("a-token");
});

it("sends the token once while the answer is pending", async () => {
  let release: (res: Response) => void = () => {};
  const { onDone, fetch } = submit((url) =>
    url === "/api/session" ? new Promise((resolve) => (release = resolve)) : Promise.resolve(new Response("{}")),
  );
  const button = screen.getByRole("button", { name: "확인 중…" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.submit(button.closest("form")!);
  expect(fetch).toHaveBeenCalledTimes(1);
  release(new Response("{}"));
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
});
