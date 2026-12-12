import twitterText from "twitter-text";

/** X follows its official URL/Unicode/emoji rules; other channels retain code-point counts. */
export function postLength(channel: string, body: string): number {
  return channel === "x" ? twitterText.parseTweet(body).weightedLength : [...body].length;
}

/**
 * 승인 한 줄이 있는 언어: 프로필에는 한국어·영어 칸만 있다. 다른 언어(ja, zh, de…) 글에 영어 승인 문장을 대신 쓰지 않는다.
 * 생성 프롬프트·lint·저장 기록이 같은 판단을 쓴다.
 */
export function approvedLang(lang: string | undefined): "ko" | "en" | undefined {
  const base = lang?.trim().toLowerCase().split(/[-_]/)[0];
  return base === "ko" || base === "en" ? base : undefined;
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
