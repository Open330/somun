// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { clearToastTop, Toast } from "./ui";

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
const toast = box(400, 780, 400, 46); // 850 높이 화면의 평소 자리(아래 24)

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("평소 자리가 비어 있으면 옮기지 않는다", () => {
  expect(clearToastTop(toast, [], 850, 0)).toBeNull();
  // 옆에 있는 버튼과 바로 위 버튼은 겹치지 않는다.
  expect(clearToastTop(toast, [box(100, 780, 200, 40), box(400, 730, 200, 40)], 850, 0)).toBeNull();
});

test("아래에 버튼이 있으면 위로, 위에도 있으면 가장 가까운 빈 곳으로 간다", () => {
  const below = box(300, 770, 200, 36);
  expect(clearToastTop(toast, [below], 850, 0)).toBe(24);
  expect(clearToastTop(toast, [below], 850, 50)).toBe(74); // 좁은 화면의 위 메뉴 아래
  const top = clearToastTop(toast, [below, box(300, 30, 200, 36)], 850, 0)!;
  expect(top + 46).toBeLessThanOrEqual(770);
  expect(top).toBeGreaterThan(700);
});

test("빈 곳이 없으면 평소 자리에 둔다", () => {
  expect(clearToastTop(toast, [box(0, 0, 1200, 850)], 850, 0)).toBeNull();
});

test("새 알림마다 자리를 다시 정한다", () => {
  let covered = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const b =
      this.className === "toast" ? box(400, window.innerHeight - 70, 400, 46) : box(400, covered ? window.innerHeight - 80 : 300, 200, 36);
    return { ...b, width: b.right - b.left, height: b.bottom - b.top } as DOMRect;
  });
  const view = (msg: string) => (
    <>
      <button>게시했어요</button>
      <Toast msg={msg} />
    </>
  );
  const { rerender } = render(view("복사했습니다."));
  expect(screen.getByRole("status").style.top).toBe("24px");
  expect(screen.getByRole("status").style.bottom).toBe("auto");
  covered = false;
  rerender(view("저장했습니다."));
  expect(screen.getByRole("status").style.top).toBe("");
  expect(screen.getByRole("status").style.bottom).toBe("");
});

test("입력칸 이름도 덮지 않는다", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const b = this.className === "toast" ? box(400, window.innerHeight - 70, 400, 46) : box(400, window.innerHeight - 80, 200, 60);
    return { ...b, width: b.right - b.left, height: b.bottom - b.top } as DOMRect;
  });
  render(
    <>
      <label>게시한 계정</label>
      <Toast msg="복사했습니다." />
    </>,
  );
  expect(screen.getByRole("status").style.top).toBe("24px");
});
