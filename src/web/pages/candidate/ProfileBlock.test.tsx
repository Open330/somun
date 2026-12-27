// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RepoProfileView } from "@shared/types";
import ProfileBlock from "./ProfileBlock";

const mocks = vi.hoisted(() => ({ patch: vi.fn(), post: vi.fn() }));
vi.mock("../../lib/api", () => ({ patch: mocks.patch, post: mocks.post }));

/** 서버에서 다시 받은 것처럼 내용은 같고 객체는 새것이다. */
const view = (audience = "Developers"): RepoProfileView => ({
  repo: "me/tool",
  model: "m",
  updatedAt: 1,
  editedFields: [],
  auto: {},
  profile: {
    what: "A tool",
    audience,
    why: "",
    claims: ["Fast", "Small"],
    limitations: ["No Windows"],
    avoid: [],
    unreleased: [],
    stage: "beta",
    naming: "tool",
  },
});
const block = (v = view()) => <ProfileBlock repo="me/tool" view={v} showToast={vi.fn()} />;
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
beforeEach(() => {
  mocks.patch.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

it("keeps what the user is typing when the page refetches the same profile", () => {
  const { rerender } = render(block());
  fireEvent.click(screen.getByRole("button", { name: "고치기" }));
  fireEvent.change(field("무엇인가"), { target: { value: "적는 중인 설명" } });
  rerender(block(view()));
  expect(field("무엇인가").value).toBe("적는 중인 설명");
});

it("sends only the edited fields so the rest can still be regenerated", async () => {
  const { rerender } = render(block());
  fireEvent.click(screen.getByRole("button", { name: "고치기" }));
  fireEvent.change(field("핵심 주장 (한 줄에 하나)"), { target: { value: "Fast\n\n Tiny " } });
  // 적는 사이 다시 만들어진 다른 칸을 예전 값으로 되돌리지 않는다.
  rerender(block(view("Teams")));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledWith("/profiles/me/tool", { claims: ["Fast", "Tiny"] }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "저장" })).toBeNull());
});

it("sends nothing when nothing changed and drops cancelled edits", () => {
  render(block());
  fireEvent.click(screen.getByRole("button", { name: "고치기" }));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(mocks.patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "고치기" }));
  fireEvent.change(field("무엇인가"), { target: { value: "버릴 내용" } });
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  fireEvent.click(screen.getByRole("button", { name: "고치기" }));
  expect(field("무엇인가").value).toBe("A tool");
});

it("keeps the form open with the text when saving fails", async () => {
  mocks.patch.mockRejectedValue(new Error("HTTP 500"));
  render(block());
  fireEvent.click(screen.getByRole("button", { name: "고치기" }));
  fireEvent.change(field("누구를 위한 것인가"), { target: { value: "팀" } });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect((screen.getByRole("button", { name: "저장" }) as HTMLButtonElement).disabled).toBe(false));
  expect(field("누구를 위한 것인가").value).toBe("팀");
});

it("keeps the reason beside the button until the next try", async () => {
  render(block());
  mocks.post.mockRejectedValueOnce(new Error("한도를 넘었습니다."));
  fireEvent.click(screen.getByRole("button", { name: "다시 생성" }));
  await screen.findByText("프로필을 만들지 못했습니다. 한도를 넘었습니다.");
  fireEvent.click(screen.getByRole("button", { name: "고치기" }));
  expect(screen.queryByText(/만들지 못했습니다/)).toBeNull();
  fireEvent.change(field("무엇인가"), { target: { value: "새 설명" } });
  mocks.patch.mockRejectedValueOnce(new Error("끊겼습니다."));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await screen.findByText("저장하지 못했습니다. 끊겼습니다.");
  expect(field("무엇인가").value).toBe("새 설명");
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await waitFor(() => expect(screen.queryByText(/저장하지 못했습니다/)).toBeNull());
});
