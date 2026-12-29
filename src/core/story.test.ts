import { describe, expect, it } from "vitest";
import { introductionEvidence } from "./condition-review.js";
import { missingStory, storyBlock, storyHash, storySource, tells, verifyStory } from "./story.js";

const pr = { number: 11, title: "겹치는 작업 찾기", body: "처음에는 정확히 같은 분만 찾았는데 02:58과 03:00에 시작하는 백업 둘을 놓쳐서 --within 옵션을 넣었습니다.", url: "https://github.com/a/cronpeek/pull/11" };
const ev = {
  repo: "a/cronpeek", repoUrl: "https://github.com/a/cronpeek", description: "crontab을 읽어 다음 실행 시각을 보여 주는 도구",
  readmeForChecks: "# cronpeek\n\ncrontab을 읽어 다음 실행 시각을 보여 주는 도구입니다. 백업 작업 두 개가 새벽 3시에 함께 돌다가 디스크가 꽉 찬 뒤에 만들었습니다.",
  releaseNotes: "- 작업 400개를 읽는 시간이 2.1초에서 0.3초로 줄었습니다", mergedPrDetails: [pr],
};
const origin = "백업 작업 두 개가 새벽 3시에 함께 돌다가 디스크가 꽉 찬 뒤에 만들었습니다.", lesson = pr.body, measured = "작업 400개를 읽는 시간이 2.1초에서 0.3초로 줄었습니다";

describe("verifyStory", () => {
  const source = storySource(ev);
  it("keeps quotes found in the README, release notes and merged changes", () => {
    expect(verifyStory({ origin, lesson, measured }, source, ev.description)).toEqual({ origin, lesson, measured });
  });
  it("drops invented quotes, repeated quotes, measurements without a number, and product descriptions", () => {
    expect(verifyStory({ origin: "장애로 밤을 새운 뒤 만들었습니다.", lesson: "", measured: "디스크가 꽉 찬 뒤에 만들었습니다." }, source)).toEqual({});
    expect(verifyStory({ origin, lesson: origin, measured: "" }, source)).toEqual({ origin });
    expect(verifyStory({ origin: "crontab을 읽어 다음 실행 시각을 보여 주는 도구입니다.", lesson: "", measured: "" }, source, ev.description)).toEqual({});
    expect(verifyStory(null, source)).toEqual({});
  });
  it("changes its cache key when a merged change is edited", () => {
    expect(storyHash({ ...ev, mergedPrDetails: [{ ...pr, body: "다른 내용" }] })).not.toBe(storyHash(ev));
  });
});

describe("missingStory", () => {
  const story = { origin, lesson, measured }, plain = "cronpeek은 crontab을 읽어 다음 실행 시각을 보여 줍니다.";
  const told = `${plain} 새벽 3시에 백업 작업 두 개가 함께 돌아 디스크가 꽉 찬 일이 계기였습니다.`;
  it("asks X for one item and longer channels for every item", () => {
    expect(missingStory(plain, story, "x")).toEqual(["origin"]);
    expect(missingStory(told, story, "x")).toEqual([]);
    expect(missingStory(told, story, "threads")).toEqual(["lesson", "measured"]);
  });
  it("compares numbers across languages and never guesses without them", () => {
    expect(tells("It went from 2.1 s to 0.3 s for 400 jobs.", measured)).toBe(true);
    expect(tells("It reads crontab.", measured)).toBe(false);
    expect(tells("It reads crontab.", "디스크가 꽉 찬 뒤에 만들었습니다.")).toBeUndefined();
    expect(missingStory("It reads crontab.", { origin: "디스크가 꽉 찬 뒤에 만들었습니다." }, "threads")).toEqual([]);
  });
});

it("adds nothing to the request when the sources have no story", () => {
  expect(storyBlock({}, "x")).toBe("");
  expect(storyBlock({ origin }, "x")).toContain(origin);
});

it("asks for source review of the merged change a story quotes, and only that one", () => {
  const other = { ...pr, number: 12, body: "다른 변경입니다." };
  const read = (story: object) => introductionEvidence({ ...ev, mergedPrDetails: [pr, other], story: { hash: "h", story } });
  expect(read({ lesson }).mergedPrDetails).toEqual([pr]);
  expect(read({ origin }).mergedPrDetails).toBeUndefined();
  expect(read({ measured }).releaseNotes).toBe(ev.releaseNotes);
  expect(introductionEvidence({ ...ev }).releaseNotes).toBeUndefined();
});
