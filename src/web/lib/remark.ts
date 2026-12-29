const LINK_LINE = /^\s*(((https?:\/\/|#)\S+\s*)*|.{0,30}[::]\s*https?:\/\/\S+\s*|\[[^\]]*\]\(\S+\)\s*)$/;
const LIST_ITEM = /^\s*([-*•]|\d+[.)])\s/;

/** 글쓴이의 한마디를 적은 그대로 글 끝에 붙인다. 맨 끝에 링크나 해시태그만 있는 줄이 있으면 그 앞에 넣는다. */
export function withRemark(body: string, remark: string): string {
  const lines = body.trimEnd().split("\n");
  let end = lines.length;
  while (end > 0 && LINK_LINE.test(lines[end - 1])) end--;
  const text = lines.slice(0, end).join("\n").trimEnd();
  const tail = lines.slice(end).join("\n").trim();
  // 문단을 나눈 글이나 목록 뒤에는 새 문단으로, 한 문단이면 이어서 쓴다.
  const apart = /\n\s*\n/.test(text) || LIST_ITEM.test(text.split("\n").at(-1)!);
  const joined = [text, remark.trim()].filter(Boolean).join(apart ? "\n\n" : " ");
  return tail ? `${joined}\n\n${tail}` : joined;
}
