import { expect, it } from "vitest";
import { verifyFacts } from "./intro-facts.js";
import { assembleRetell, retellCheckPrompt, retellParts, retellProblems, retellPrompt, retellSchema, retellStory, type RetellInput } from "./retell.js";
import { storyBlock, storyTopics } from "./story.js";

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
  expect(storyTopics({ origin }, { ...e, readmeForChecks: `# b\n\n${origin}` })).toEqual({});
  expect(storyBlock({ origin }, "linkedin", { origin: "지난주 식단 불러오기" })).toContain("지난주 식단 불러오기");
  expect(retellPrompt(input)).toContain('the change "지난주 식단 불러오기", not for the whole product');
  expect(retellCheckPrompt(input, input.draft)).toContain("지난주 식단 불러오기");
});

it("uses only complaints that quote the post, and treats a malformed answer as unchecked", () => {
  const post = { body: "mealbox는 장보기 목록을 만듭니다." };
  expect(retellProblems({ problems: [{ quote: post.body, why: "없음" }, { quote: "없는 문장", why: "" }, null] }, post)).toEqual([`"${post.body}": 없음`]);
  expect(retellProblems({ problems: [] }, post)).toEqual([]);
  expect(retellProblems({}, post)).toBeUndefined();
});

it("does not take a tool named only in a setup command as the place the product works", () => {
  const read = (readme: string) => verifyFacts({ prerequisites: [{ term: "docker compose", quote: "docker compose up -d" }] }, readme).prerequisites.length;
  expect(read("# m\n\n장보기 목록을 만듭니다.\n\n```\ndocker compose up -d\n```")).toBe(0);
  expect(read("# m\n\ndocker compose 파일을 읽어 그립니다.\n\n```\ndocker compose up -d\n```")).toBe(1);
});
