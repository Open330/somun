import twitterText from "twitter-text";

/** X follows its official URL/Unicode/emoji rules; other channels retain code-point counts. */
export function postLength(channel: string, body: string): number {
  return channel === "x" ? twitterText.parseTweet(body).weightedLength : [...body].length;
}

/** lint의 sentence_count와 같은 셈: 링크를 뺀 본문을 표준 문장 분절로 센다. */
export function sentenceCount(body: string): number {
  const text = body.replace(/https?:\/\/\S+/gi, "").trim();
  return [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)].filter((s) => s.segment.trim()).length;
}

/**
 * 승인 문장을 그대로 쓸 수 있는 글인가: 승인 문장과 본문 링크가 채널 글자 수와 문장 수 안에 들어가야 한다.
 * 생성 프롬프트·보정·lint(approved_oneliner_changed)가 같은 판단을 쓴다.
 */
export function approvedFits(channel: string, spec: { maxChars: number | null; maxSentences?: number }, line: string, link: string): boolean {
  const post = `${line} ${link}`.trim();
  return (spec.maxChars === null || postLength(channel, post) <= spec.maxChars) && (spec.maxSentences === undefined || sentenceCount(post) <= spec.maxSentences);
}
