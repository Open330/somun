import { getEventListeners } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { turnSignal } from "./generation-worker.js";

afterEach(() => vi.useRealTimers());

it("끝난 차례는 서버 신호와 타이머에 아무것도 남기지 않는다", () => {
  vi.useFakeTimers();
  const server = new AbortController();
  for (let i = 0; i < 1000; i++) turnSignal(server.signal, 180_000).done();
  expect(getEventListeners(server.signal, "abort")).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("제한 시간이 지나면 TimeoutError로 멈춘다", () => {
  vi.useFakeTimers();
  const { signal, done } = turnSignal(new AbortController().signal, 180_000);
  vi.advanceTimersByTime(179_999);
  expect(signal.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect((signal.reason as Error).name).toBe("TimeoutError");
  done();
});

it("서버가 멈추면 도는 중인 차례도 같은 까닭으로 멈추고, 이미 멈췄으면 바로 멈춘다", () => {
  const server = new AbortController(), running = turnSignal(server.signal, 180_000);
  server.abort(new Error("shutdown"));
  expect((running.signal.reason as Error).message).toBe("shutdown");
  running.done();
  const late = turnSignal(server.signal, 180_000);
  expect(late.signal.aborted).toBe(true);
  late.done();
});
