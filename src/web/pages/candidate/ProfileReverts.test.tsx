// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RepoProfile, RepoProfileView } from "@shared/types";
import ProfileReverts from "./ProfileReverts";

const mocks = vi.hoisted(() => ({ api: vi.fn(), patch: vi.fn() }));
vi.mock("../../lib/api", () => mocks);

const profile: RepoProfile = {
  what: "A tool",
  audience: "내가 적은 독자",
  why: "",
  claims: ["빠름", "작음"],
  limitations: [],
  avoid: [],
  unreleased: ["비공개 기능"],
  stage: "beta",
  naming: "tool",
};
const view = (editedFields: (keyof RepoProfile)[], auto: Partial<RepoProfile>): RepoProfileView => ({
  repo: "me/tool",
  model: "m",
  updatedAt: 1,
  editedFields,
  auto,
  profile,
});
const full = view(["what", "audience", "unreleased"], { what: "A tool", audience: "Developers", unreleased: [] });
const row = (name: string) => within(screen.getByText(name, { selector: "b" }).closest("li")!);
beforeEach(() => {
  mocks.api.mockReset().mockResolvedValue({});
  mocks.patch.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

it("shows both values, says when nothing would change, and warns before emptying a field", () => {
  render(<ProfileReverts repo="me/tool" view={full} />);
  expect(row("무엇인가").getByText("자동 값과 같습니다: A tool")).toBeTruthy();
  expect(row("누구를 위한 것인가").getByText("내가 적은 값: 내가 적은 독자")).toBeTruthy();
  expect(row("누구를 위한 것인가").getByText("자동 값: Developers")).toBeTruthy();
  expect(row("누구를 위한 것인가").queryByText(/비워집니다/)).toBeNull();
  expect(row("공개하지 않은 기능").getByText(/비워집니다/)).toBeTruthy();
});

it("returns only the pressed field and can undo it after the page refetches", async () => {
  const { rerender } = render(<ProfileReverts repo="me/tool" view={full} />);
  fireEvent.click(screen.getByRole("button", { name: "누구를 위한 것인가: 자동으로 되돌리기" }));
  await waitFor(() => expect(mocks.api.mock.calls).toEqual([["/profiles/me/tool/edits/audience", { method: "DELETE" }]]));
  rerender(
    <ProfileReverts
      repo="me/tool"
      view={{ ...view(["what", "unreleased"], { what: "A tool", unreleased: [] }), profile: { ...profile, audience: "Developers" } }}
    />,
  );
  expect(row("누구를 위한 것인가").getByText("자동 값으로 되돌렸습니다.")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "누구를 위한 것인가: 되돌리기 취소" }));
  await waitFor(() => expect(mocks.patch).toHaveBeenCalledWith("/profiles/me/tool", { audience: "내가 적은 독자" }));
  expect(await screen.findByRole("button", { name: "누구를 위한 것인가: 자동으로 되돌리기" })).toBeTruthy();
});

it("keeps the value and says why when the change fails", async () => {
  mocks.api.mockRejectedValue(new Error("HTTP 500"));
  render(<ProfileReverts repo="me/tool" view={full} />);
  fireEvent.click(screen.getByRole("button", { name: "무엇인가: 자동으로 되돌리기" }));
  expect((await screen.findByRole("alert")).textContent).toContain("HTTP 500");
  expect(screen.getByRole("button", { name: "무엇인가: 자동으로 되돌리기" })).toBeTruthy();
});

it("shows nothing when no field was edited", () => {
  const { container } = render(<ProfileReverts repo="me/tool" view={view([], {})} />);
  expect(container.innerHTML).toBe("");
});
