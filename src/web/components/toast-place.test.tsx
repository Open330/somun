// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { clearToastTop, Toast } from "./ui";

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
const toast = box(400, 780, 400, 46); // 850 높이 화면의 평소 자리(아래 24)

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

test("떠 있는 동안 새로 생긴 버튼을 덮으면 옮기고, 직접 스크롤하면 그대로 둔다", () => {
  vi.useFakeTimers();
  let buttonTop = 300;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const b =
      this.className === "toast"
        ? box(400, this.style.top ? parseFloat(this.style.top) : window.innerHeight - 70, 400, 46)
        : box(400, buttonTop, 200, 36);
    return { ...b, width: b.right - b.left, height: b.bottom - b.top } as DOMRect;
  });
  render(
    <>
      <button>끄기</button>
      <Toast msg="추가했습니다" />
    </>,
  );
  const toast = screen.getByRole("status");
  expect(toast.style.top).toBe("");
  buttonTop = window.innerHeight - 80;
  act(() => vi.advanceTimersByTime(200));
  expect(toast.style.top).toBe("24px");
  // 평소 자리가 다시 비어도 지금 자리가 괜찮으면 움직이지 않는다.
  buttonTop = 300;
  act(() => vi.advanceTimersByTime(200));
  expect(toast.style.top).toBe("24px");
  fireEvent.wheel(window);
  buttonTop = 30;
  act(() => vi.advanceTimersByTime(500));
  expect(toast.style.top).toBe("24px");
});

test("접혀서 보이지 않는 버튼은 자리를 막지 않는다", () => {
  const proto = Element.prototype as Partial<Element>;
  const original = proto.checkVisibility;
  proto.checkVisibility = function (this: Element) {
    return !this.closest("details:not([open])");
  };
  try {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const b =
        this.className === "toast"
          ? box(400, window.innerHeight - 70, 400, 46)
          : this.textContent === "접힌 버튼"
            ? box(400, 0, 200, window.innerHeight)
            : box(400, window.innerHeight - 80, 200, 36);
      return { ...b, width: b.right - b.left, height: b.bottom - b.top } as DOMRect;
    });
    render(
      <>
        <details>
          <button>접힌 버튼</button>
        </details>
        <button>게시했어요</button>
        <Toast msg="복사했습니다." />
      </>,
    );
    expect(screen.getByRole("status").style.top).toBe("24px");
  } finally {
    if (original) proto.checkVisibility = original;
    else delete proto.checkVisibility;
  }
});

test("휴대폰 키보드가 올라와 있으면 그 위에 뜨고, 나중에 올라와도 비킨다", () => {
  vi.useFakeTimers();
  const view = { scale: 1, offsetTop: 0, height: 400 };
  vi.stubGlobal("visualViewport", view);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const b = box(0, this.style.top ? parseFloat(this.style.top) : window.innerHeight - 70, 343, 46);
    return { ...b, width: 343, height: 46 } as DOMRect;
  });
  try {
    const { rerender } = render(<Toast msg="저장했습니다." />);
    const toast = screen.getByRole("status");
    expect(toast.style.top).toBe("330px");
    view.height = 300;
    act(() => vi.advanceTimersByTime(200));
    expect(toast.style.top).toBe("230px");
    // 키보드가 없거나 손으로 확대한 화면이면 평소 자리.
    view.height = window.innerHeight;
    rerender(<Toast msg="다시 저장했습니다." />);
    expect(toast.style.top).toBe("");
    Object.assign(view, { scale: 2, height: window.innerHeight / 2 });
    rerender(<Toast msg="또 저장했습니다." />);
    expect(toast.style.top).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("목록이 바뀌거나 화면이 밀려 버튼을 덮으면 다음 확인을 기다리지 않고 비킨다", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); // 간격 확인은 돌지 않는다.
  let buttonTop = 300;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const b =
      this.className === "toast"
        ? box(400, this.style.top ? parseFloat(this.style.top) : window.innerHeight - 70, 400, 46)
        : box(400, buttonTop, 200, 36);
    return { ...b, width: b.right - b.left, height: b.bottom - b.top } as DOMRect;
  });
  const view = (names: string[], msg: string) => (
    <>
      {names.map((name) => (
        <button key={name}>{name}</button>
      ))}
      <Toast msg={msg} />
    </>
  );
  const { rerender } = render(view(["끄기"], "추가했습니다"));
  const toast = screen.getByRole("status");
  expect(toast.style.top).toBe("");
  buttonTop = window.innerHeight - 80;
  rerender(view(["끄기", "새 예시 끄기"], "추가했습니다"));
  await Promise.resolve();
  expect(toast.style.top).toBe("24px");
  buttonTop = 30;
  fireEvent.scroll(window);
  expect(toast.style.top).toBe("");
  // 직접 스크롤하면 따라다니지 않는다.
  fireEvent.wheel(window);
  buttonTop = window.innerHeight - 80;
  fireEvent.scroll(window);
  expect(toast.style.top).toBe("");
});
