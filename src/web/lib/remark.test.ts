import { expect, it } from "vitest";
import { withRemark } from "./remark";

it("adds the author's words as they are and leaves the read text alone", () => {
  expect(withRemark("지난주 식단을 불러옵니다.", " 저도 매주 옮겨 적었습니다. ")).toBe(
    "지난주 식단을 불러옵니다. 저도 매주 옮겨 적었습니다.",
  );
  expect(withRemark("첫 문단.\n\n둘째 문단.", "한마디.")).toBe("첫 문단.\n\n둘째 문단.\n\n한마디.");
});

it("keeps a trailing link or hashtags last", () => {
  expect(withRemark("첫 문단.\n\nhttps://github.com/a/b\n", "한마디.")).toBe("첫 문단. 한마디.\n\nhttps://github.com/a/b");
  expect(withRemark("첫.\n\n둘.\n\nhttps://a.b/c\n#dev #cli", "한마디.")).toBe("첫.\n\n둘.\n\n한마디.\n\nhttps://a.b/c\n#dev #cli");
  expect(withRemark("https://a.b/c", "한마디.")).toBe("한마디.\n\nhttps://a.b/c");
  expect(withRemark("# 제목\n본문 https://a.b", "한마디.")).toBe("# 제목\n본문 https://a.b 한마디.");
});

it("does not join a list item or a labelled link", () => {
  expect(withRemark("기능:\n- a\n- b", "말.")).toBe("기능:\n- a\n- b\n\n말.");
  expect(withRemark("하나.\n둘.\n[링크](https://a.b)", "말.")).toBe("하나.\n둘. 말.\n\n[링크](https://a.b)");
  expect(withRemark("하나.\n자세히: https://a.b", "말.")).toBe("하나. 말.\n\n자세히: https://a.b");
});

it("puts the remark after a one-line post or a list that ends with a link", () => {
  expect(withRemark("새 버전을 냈습니다: https://a.b", "말.")).toBe("새 버전을 냈습니다: https://a.b 말.");
  expect(withRemark("새 버전을 냈습니다: https://a.b\n\n#cli", "말.")).toBe("새 버전을 냈습니다: https://a.b 말.\n\n#cli");
  expect(withRemark("기능:\n- 빠름\n- 문서: https://a.b", "말.")).toBe("기능:\n- 빠름\n- 문서: https://a.b\n\n말.");
  expect(withRemark("하나.\n자세히\uFF1A https://a.b", "말.")).toBe("하나. 말.\n\n자세히\uFF1A https://a.b");
});
