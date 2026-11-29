import { normalizeForMatch } from "./text-match.js";

/** 생성 결과에만 적용하는 좁은 편집. 새 주장·삭제·조건 축약은 하지 않는다. */
const registerInstruction = /해요체|합니다체|하십시오체|합쇼체|하오체|하게체|해라체|반말|존댓말|\b(?:haeyo|formal|informal|register)\b/i;
const protectedText = /```[\s\S]*?(?:```|$)|`[^`]*(?:`|$)|(?:^|\n)[\t ]*>[^\n]*|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)|'[^']*(?:'|$)|https?:\/\/\S+/g;

/** 확실한 활용만 바꾼다. 일반 '습니다', 명사+입니다, 질문·인용·코드는 해석하지 않는다. */
export function prepareIntroduction(body: string, options: { channel: string; language?: string; purpose?: string | null; tone?: string; editorInstruction?: string; bannedPhrases?: string[]; /** 승인한 한 줄. 본문이 이 문장으로 시작하면 그 부분의 어미는 바꾸지 않는다. */ approved?: string }): string {
  if (options.purpose !== "introduction" || !["x", "threads"].includes(options.channel)) return body;
  // 링크 줄 앞의 빈 줄은 하나로 줄인다. 생성본이 빈 줄을 두 개 넣어 검토에서 형식 문제로 걸렸다(2026-11-12 8회차).
  body = body.replace(/\n[\t ]*\n(?:[\t ]*\n)+(?=[\t ]*https?:\/\/\S+\s*$)/, "\n\n");
  if (options.language?.toLowerCase().split("-")[0] !== "ko") return body;
  // 조합형·분해형 한글을 같은 글자로 맞춰야 승인 문장 범위를 찾을 수 있다(lint도 NFC로 비교한다).
  body = body.normalize("NFC");
  let prepared = body;
  const normalized = normalizeForMatch(body);
  const hasBannedPhrase = options.bannedPhrases?.some(phrase => {
    const value = normalizeForMatch(phrase).trim();
    return value && !/^(?:합니다|됩니다|있습니다|없습니다)$/.test(value) && normalized.includes(value);
  });
  if (!hasBannedPhrase && /해요체(?=$|[.,;·\s])/.test(options.tone ?? "") && !/합니다체|하십시오체|반말|해요체\s*(?:금지|아님|아닌|말고|대신|사용하지)/.test(options.tone ?? "") && !registerInstruction.test(options.editorInstruction ?? "")) {
    const ranges = [...body.matchAll(protectedText)].map(m => [m.index, m.index + m[0].length]);
    // 사람이 승인한 문장의 종결어미도 그 사람이 고른 것이다(Threads 해요체 변환이 "실행합니다"를 바꿔 승인 문장 위반을 만들었다, 2026-11-29).
    const approved = options.approved?.trim().normalize("NFC").replace(/\r\n?/g, "\n");
    const lead = body.length - body.trimStart().length;
    if (approved) {
      // 줄바꿈 형식(CRLF/LF)만 다른 같은 문장도 보호한다. 원래 본문의 범위를 그대로 쓴다.
      let i = lead, j = 0;
      while (j < approved.length && i < body.length) {
        if (body[i] === approved[j]) { i++; j++; }
        else if (approved[j] === "\n" && body[i] === "\r") { i += body[i + 1] === "\n" ? 2 : 1; j++; }
        else break;
      }
      if (j === approved.length) ranges.push([lead, i]);
    }
    // 금칙어가 검출된 본문은 변환하지 않아 기존 경고를 보존한다.
    const endings: Record<string, string> = { 합니다: "해요", 됩니다: "돼요", 있습니다: "있어요", 없습니다: "없어요" };
    prepared = body.replace(/합니다|됩니다|있습니다|없습니다/g, (ending, at: number) => {
      if (ranges.some(([start, end]) => at >= start && at < end) || !/^\s*(?:[.!。！]|$)/.test(body.slice(at + ending.length))) return ending;
      return endings[ending];
    });
  }
  return prepared;
}
