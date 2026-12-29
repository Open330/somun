import { describe, expect, it } from "vitest";
import { introductionEvidence } from "./condition-review.js";
import { isBetterRepair, keepsEdit } from "./draft-repair.js";
import { allowedStory, missingStory, recordedQuotes, storyBlock, storyRecord, storyHash, storySource, tells, verifyStory } from "./story.js";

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

it("asks for source review of the merged change or release a draft quotes, and only that one", () => {
  const other = { ...pr, number: 12, title: "Stop missing jobs that start apart", body: "Only when enabled." };
  const read = (...quotes: string[]) => introductionEvidence({ ...ev, mergedPrDetails: [pr, other], story: { hash: "h", story: { lesson } } }, quotes);
  expect(read(lesson).mergedPrDetails).toEqual([pr]);
  expect(read(other.title).mergedPrDetails).toEqual([other]);
  expect(read(origin).mergedPrDetails).toBeUndefined();
  expect(read(measured).releaseNotes).toBe(ev.releaseNotes);
  // 초안이 쓰지 않은 이야기는 글감에 있어도 확인 대상이 아니다.
  expect(read().mergedPrDetails).toBeUndefined();
  const notes = [{ tag: "v1", notes: "다른 릴리스에서 잰 값은 5초입니다" }];
  const both = introductionEvidence({ ...ev, windowReleaseNotes: notes }, [measured, notes[0]!.notes]);
  expect([both.releaseNotes, both.windowReleaseNotes]).toEqual([ev.releaseNotes, notes]);
});

it("records only the quotes a draft tells", () => {
  const lint = storyRecord("새벽 3시에 백업 작업 두 개가 함께 돌아 디스크가 꽉 찬 일이 계기였습니다.", { origin, measured });
  expect(recordedQuotes(lint)).toEqual([origin]);
  expect(storyRecord("cronpeek입니다.", { origin })).toEqual([]);
  expect(recordedQuotes([])).toEqual([]);
});

it("drops quotes with hidden features, avoided words or facts the author flagged as wrong", () => {
  const cloud = "클라우드 동기화가 두 번 저장돼 잠금 방식을 바꿨습니다.";
  expect(allowedStory({ origin, lesson: cloud }, { terms: ["클라우드 동기화"] })).toEqual({ origin });
  expect(allowedStory({ origin, measured }, { disputed: ["작업 400개를 읽는 시간이 0.3초로 줄었습니다"] })).toEqual({ origin });
});

it("compares English by words, and ignores one Korean name in an English post", () => {
  const quote = "Two nightly backup jobs overlapped at three and filled the disk, so this project was started.";
  expect(tells("cronpeek reads your crontab and shows when each job will run next. It lists upcoming entries and prints the result as a table. https://github.com/a/cronpeek", quote)).toBe(false);
  expect(tells("It started after two nightly backup jobs overlapped and filled a disk.", quote)).toBe(true);
  expect(tells("Haejo (해줘) was started after two backup jobs filled the disk.", "디스크가 꽉 찬 뒤에 만들었습니다.")).toBeUndefined();
});

it("asks for no more items than the channel's sentences allow", () => {
  const story = { origin, lesson, measured };
  expect(missingStory("cronpeek입니다.", story, "custom_a", 2)).toEqual(["origin"]);
  expect(missingStory("cronpeek입니다.", story, "custom_a", 1)).toEqual([]);
  expect(missingStory("cronpeek입니다.", story, "custom_a")).toHaveLength(3);
});

it("lets a repair drop the story to fix a real violation, but not the other way round", () => {
  const miss = { rule: "story_missing_origin" }, other = { rule: "story_missing_lesson" };
  expect(isBetterRepair([{ rule: "unreleased_feature" }], [miss])).toBe(true);
  expect(isBetterRepair([{ rule: "sentence_count" }], [miss, other])).toBe(true);
  expect(isBetterRepair([miss], [])).toBe(true);
  expect(isBetterRepair([miss], [{ rule: "length" }])).toBe(false);
  expect(isBetterRepair([miss], [other])).toBe(false);
  expect(isBetterRepair([], [miss])).toBe(false);
});

it("still checks voice and vague magnitudes when a repair adds the story back", () => {
  const miss = { rule: "story_missing_origin" };
  expect(isBetterRepair([{ rule: "numbers_need_review" }, miss], [], { before: "40% 줄여요.", after: "대폭 줄여요. 계기가 있어요." })).toBe(false);
  expect(isBetterRepair([miss], [], { before: "보여 줘요.", after: "보여 줍니다. 계기입니다." })).toBe(false);
  expect(isBetterRepair([miss], [], { before: "보여 줘요.", after: "보여 줘요. 계기가 있어요." })).toBe(true);
});

it("lets an edit drop the story only when it clears a violation", () => {
  const miss = { rule: "story_missing_origin" };
  expect(keepsEdit([{ rule: "unreleased_feature" }], [miss])).toBe(true);
  expect(keepsEdit([], [miss])).toBe(false);
  expect(keepsEdit([{ rule: "length" }], [{ rule: "length" }, miss])).toBe(false);
  expect(keepsEdit([miss], [])).toBe(true);
  expect(keepsEdit([], [{ rule: "length" }])).toBe(false);
});

it("counts a measurement as told only when its number is there", () => {
  const measured = "Parse time fell from 2.1s to 0.3s for 400 jobs.";
  const plain = "cronpeek parses your crontab and shows the time each of your jobs will run.";
  expect(missingStory(plain, { measured }, "linkedin")).toEqual(["measured"]);
  // 숫자를 빼고 옮겨도 그 출처의 주장이라 확인 대상으로 남긴다.
  const vague = "Parse time fell sharply for all jobs.";
  expect(missingStory(vague, { measured }, "linkedin")).toEqual(["measured"]);
  expect(recordedQuotes(storyRecord(vague, { measured }))).toEqual([measured]);
  expect(missingStory("It handles 10000 rows.", { measured: "Handles 10,000 rows in one pass." }, "linkedin")).toEqual([]);
  expect(missingStory(`${plain} It now takes 0.3s.`, { measured }, "linkedin")).toEqual([]);
});

it("drops a quote it cannot compare with a flagged fact in another language", () => {
  expect(allowedStory({ origin }, { disputed: ["Cloud sync locks prevent duplicate saves"] })).toEqual({});
  expect(allowedStory({ origin }, { disputed: ["Cloud sync locks prevent duplicate saves since v2.1"] })).toEqual({});
});
