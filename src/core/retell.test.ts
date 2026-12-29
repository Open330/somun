import { expect, it } from "vitest";
import { verifyFacts } from "./intro-facts.js";
import { assembleRetell, retellCheckPrompt, retellLang, retellParts, retellProblems, retellPrompt, retellSchema, retellStory, type RetellInput } from "./retell.js";
import { storyBlock, storyTopics, UNNAMED_CHANGE } from "./story.js";

const origin = "매주 비슷한 식단을 다시 적는 일이 귀찮다는 의견이 있어 넣었습니다.", lesson = "단위가 다르면 합치지 않고 따로 둡니다.", measured = "목록을 만드는 시간이 3초에서 1초로 줄었습니다.";
const input: RetellInput = { name: "mealbox", channel: "x", lang: "ko", register: "합니다체", about: "README:\nmealbox는 장보기 목록을 만듭니다.", story: { origin }, topics: { origin: "지난주 식단 불러오기" }, draft: { body: "mealbox는 장보기 목록을 만듭니다.\n\nhttps://github.com/a/mealbox" } };

it("gives each channel its own order and only the story it will use", () => {
  const story = { origin, lesson, measured };
  expect(retellParts("x", story)).toEqual(["scene", "product"]);
  expect(retellParts("x", { lesson, measured })).toEqual(["product", "learned"]);
  expect(retellParts("threads", story)).toEqual(["scene", "product", "learned", "measured"]);
  expect(retellParts("show_gn", story)).toEqual(["product", "scene", "learned", "measured", "use"]);
  expect(retellStory("x", story)).toEqual({ origin });
  expect(Object.keys((retellSchema({ channel: "show_gn", story: { origin } }) as { properties: object }).properties)).toEqual(["title", "product", "scene", "use"]);
});

it("joins the parts and carries the draft's own link", () => {
  expect(assembleRetell({ scene: "귀찮다는 의견이 있었습니다.", product: "mealbox에 불러오기를 넣었습니다." }, input)).toEqual({ title: "", body: "귀찮다는 의견이 있었습니다. mealbox에 불러오기를 넣었습니다.\n\nhttps://github.com/a/mealbox" });
  expect(assembleRetell({ scene: "가", product: "나" }, { ...input, channel: "threads", draft: { body: "mealbox입니다." } })?.body).toBe("가\n\n나");
  expect(assembleRetell({ scene: "가", product: " " }, input)).toBeUndefined();
  const full = assembleRetell({ title: "b - 표", product: "가", scene: "나", learned: "다", measured: "라", use: "마" }, { ...input, channel: "show_gn", story: { origin, lesson, measured } });
  expect(full?.body.split("\n\n")).toEqual(["가", "나", "다 라", "마", "https://github.com/a/mealbox"]);
  expect(assembleRetell(null, input)).toBeUndefined();
});

it("names the change a quote came from, unless the README tells it too", () => {
  const e = { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: "# b", mergedPrDetails: [{ number: 1, title: "지난주 식단 불러오기", body: origin, url: "https://github.com/a/b/pull/1" }] };
  expect(storyTopics({ origin }, e)).toEqual({ origin: "지난주 식단 불러오기" });
  const whole = "디스크가 꽉 찬 뒤에 만들었습니다.";
  expect(storyTopics({ origin: whole }, { ...e, readmeForChecks: `# b\n\n${whole}`, mergedPrDetails: [{ ...e.mergedPrDetails[0]!, body: whole }] })).toEqual({});
  expect(storyBlock({ origin }, "linkedin", { origin: "지난주 식단 불러오기" })).toContain("지난주 식단 불러오기");
  expect(retellPrompt(input)).toContain('the change "지난주 식단 불러오기", not for the whole product');
  expect(retellCheckPrompt(input, input.draft)).toContain("지난주 식단 불러오기");
});

it("keeps every complaint, even one that paraphrases the post, and treats a malformed answer as unchecked", () => {
  expect(retellProblems({ problems: [{ quote: "Title: mealbox - 표", why: "없음" }, null] })).toEqual(['"Title: mealbox - 표": 없음', '"": ']);
  expect(retellProblems({ problems: [] })).toEqual([]);
  expect(retellProblems({})).toBeUndefined();
});

it("leaves out the usage part when the sources say nothing, and finds the link above a hashtag line", () => {
  const long = { ...input, channel: "linkedin" as const, draft: { body: "mealbox입니다.\n\nhttps://github.com/a/mealbox\n\n#cli" } };
  expect(assembleRetell({ scene: "가", product: "나", use: "" }, long)?.body).toBe("가\n\n나\n\nhttps://github.com/a/mealbox");
});

it("tells both the writer and the checker what must not be mentioned", () => {
  const hidden = { ...input, never: ["팀 공유 모드"], guide: "담백하게" };
  expect(retellPrompt(hidden)).toMatch(/Never mention[^\n]*\n- 팀 공유 모드/);
  expect(retellPrompt(hidden)).toContain("담백하게");
  expect(retellCheckPrompt(hidden, input.draft)).toMatch(/Never mention[^\n]*\n- 팀 공유 모드/);
  expect(retellPrompt(input)).not.toContain("Never mention, describe");
});

it("does not turn the reason for one feature into the reason for the product", () => {
  const why = "흰 화면이 눈부시다는 요청으로 다크 테마를 넣었습니다.", whole = "디스크가 꽉 찬 뒤에 만들었습니다.", e = { repo: "a/b", repoUrl: "https://github.com/a/b" };
  expect(storyTopics({ origin: why }, { ...e, releaseNotes: `- ${why}` })).toEqual({ origin: UNNAMED_CHANGE });
  expect(storyTopics({ origin: why }, { ...e, readmeForChecks: why })).toEqual({ origin: UNNAMED_CHANGE });
  expect(storyTopics({ origin: whole }, { ...e, readmeForChecks: whole })).toEqual({});
});

it("only rewrites the languages it has examples for", () => {
  expect(["ko", "en", "en-US", "ja", "es", "kok"].map(retellLang)).toEqual([true, true, true, false, false, false]);
});

it("does not take a tool named only in a setup command as the place the product works", () => {
  const read = (readme: string) => verifyFacts({ prerequisites: [{ term: "docker compose", quote: "docker compose up -d" }] }, readme).prerequisites.length;
  expect(read("# m\n\n장보기 목록을 만듭니다.\n\n```\ndocker compose up -d\n```")).toBe(0);
  expect(read("# m\n\ndocker compose 파일을 읽어 그립니다.\n\n```\ndocker compose up -d\n```")).toBe(1);
});

it.each(["매번 태그를 손으로 추가하다 지쳐서 만든 도구입니다.", "번거로워 시작한 프로젝트입니다.", "Made after adding tags by hand for a year."])("keeps a product's own reason from the README: %s", (quote) => {
  const e = { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: quote, mergedPrDetails: [{ number: 1, title: "docs: rewrite README", body: quote, url: "https://github.com/a/b/pull/1" }] };
  expect(storyTopics({ origin: quote }, e)).toEqual({});
});

it.each(["다크 테마 요청이 많아 테마 전환을 만들었습니다.", "Users asked for a dark theme, so we built a theme switcher."])("treats a reason told only in the release notes as one feature's: %s", (quote) => {
  expect(storyTopics({ origin: quote }, { repo: "a/b", repoUrl: "https://github.com/a/b", readmeForChecks: "# b", releaseNotes: `- ${quote}` })).toEqual({ origin: UNNAMED_CHANGE });
});

it("lets the product be named when its README title carries an alpha mark", () => {
  const alpha = { ...input, notYet: ["mealbox (alpha)"] };
  for (const text of [retellPrompt(alpha), retellCheckPrompt(alpha, input.draft)]) {
    expect(text).not.toContain("Never mention, describe");
    expect(text).toMatch(/experimental or local-only in the README[^\n]*\n- mealbox \(alpha\)/);
  }
});
