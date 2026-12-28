// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Menu } from "./ui";

afterEach(cleanup);
const fail = [{ label: "보류", onClick: () => Promise.reject(new Error("연결이 끊겼습니다")) }];

it("keeps a failure until the story or draft it was about changes", async () => {
  const view = render(<Menu subject="judged" items={fail} />);
  fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "보류" }));
  expect((await screen.findByRole("alert")).textContent).toContain("연결이 끊겼습니다");
  // 화면이 다시 그려진 것만으로는 이유를 지우지 않는다.
  view.rerender(<Menu subject="judged" items={fail} />);
  expect(screen.queryByRole("alert")).not.toBeNull();
  view.rerender(<Menu subject="drafted" items={fail} />);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("lets the user close a failure that covers the page", async () => {
  render(<Menu subject="judged" items={fail} />);
  fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "보류" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(screen.queryByRole("alert")).toBeNull();
  // 닫기 버튼이 사라져도 키보드로 쓰던 자리를 잃지 않는다.
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "더 보기" }));
});
