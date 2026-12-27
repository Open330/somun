// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import VideoBridges from "./VideoBridges";

const mocks = vi.hoisted(() => ({ api: vi.fn(), post: vi.fn() }));
vi.mock("../lib/api", () => ({
  ...mocks,
  useResource: (path: string | null) => ({
    data:
      path === "/video"
        ? { enabled: true, bridgeUrl: "wss://video.example" }
        : [
            { id: "b1", label: "맥북", connected: false, createdAt: 1 },
            { id: "b2", label: "서버", connected: false, createdAt: 1 },
          ],
    reload: vi.fn(),
  }),
}));
afterEach(cleanup);

it("shows why a token could not be made or revoked next to that button", async () => {
  render(<VideoBridges showToast={vi.fn()} />);
  mocks.api.mockRejectedValueOnce(new Error("끊겼습니다."));
  fireEvent.click(screen.getAllByRole("button", { name: "폐기" })[1]);
  const note = await screen.findByText("토큰을 폐기하지 못했습니다. 끊겼습니다.");
  expect(note.closest(".row")!.textContent).toContain("서버");
  mocks.post.mockRejectedValueOnce(new Error("한도를 넘었습니다."));
  fireEvent.click(screen.getByRole("button", { name: "토큰 만들기" }));
  await screen.findByText("토큰을 만들지 못했습니다. 한도를 넘었습니다.");
  expect(screen.queryByText(/폐기하지 못했습니다/)).toBeNull();
  mocks.post.mockResolvedValueOnce({ id: "b3", token: "synthetic", label: "bridge" });
  fireEvent.click(screen.getByRole("button", { name: "토큰 만들기" }));
  await waitFor(() => expect(screen.queryByText(/만들지 못했습니다/)).toBeNull());
});
