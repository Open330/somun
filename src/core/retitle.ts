import { langInstruction, langName } from "./channels.js";
import { normalizeForMatch } from "./text-match.js";
import type { CandidateLike, PromptSpec } from "./prompts.js";
import { say as sayIn, type Locale } from "../shared/locale.js";

/**
 * 이미 게시한 블로그 글의 제목 다시 짓기(2026-11-30, 톡까 글 검색 노출 감소).
 * 근거는 글 본문 하나다. 검색어·앞에 둘 말·쓰지 않을 말·길이는 요청이 명시한다. lint는 이 값만 기계적으로 대조한다.
 */
export type RetitleBrief = {
  currentTitle: string;
  currentDescription?: string;
  /** 검색 콘솔에서 본 검색어. 수치는 근거 설명에만 쓰고 제목에는 넣지 않는다. */
  queries: { query: string; impressions?: number; position?: number }[];
  /** 제목 앞쪽(frontWithin자 안)에 하나는 있어야 할 말. 비어 있으면 검사하지 않는다. */
  frontTerms: string[];
  /** 제목·근거에 쓰지 않을 말(사람 이름 검색어 등). */
  avoid: string[];
  /** 목표 글자 수. 후보는 ±10자 안. */
  targetChars: number;
};

export const RETITLE_MIN = 3, RETITLE_MAX = 5, RETITLE_FRONT_WITHIN = 12, RETITLE_SLACK = 10;
/** 생성이 읽는 글 길이. API도 이 길이까지만 받는다(받은 글은 모두 모델이 본다). */
export const RETITLE_POST_MAX = 20_000;
const SEPARATOR = " — ";
/** 프롬프트 첫 줄. 작업 meta가 없는 경로(보정)도 이 표시로 목적을 안다(prompts.draftPurposeOf). */
export const RETITLE_HEADING = "## Retitle an already published post";

export const RETITLE_SCHEMA = {
  type: "object",
  properties: { title: { type: "string", enum: [""] }, body: { type: "string" } },
  required: ["title", "body"],
  additionalProperties: false,
} as const;

/** 본문 한 줄 = 후보 하나: "<제목> — <근거>". 번호와 제목 따옴표는 허용한다. */
export function parseRetitle(body: string): { lines: string[]; candidates: { title: string; reason: string }[] } {
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const candidates = lines.flatMap((line) => {
    const at = line.indexOf(SEPARATOR);
    if (at < 0) return [];
    const title = line.slice(0, at).replace(/^(?:\d+[.)]|[-*•])\s+/u, "").trim().replace(/^["'“‘「]+|["'”’」]+$/gu, "").trim();
    const reason = line.slice(at + SEPARATOR.length).trim();
    return title && reason ? [{ title, reason }] : [];
  });
  return { lines, candidates };
}

/** 수치 대조 대상: 형식이 맞는 줄은 제목만(근거는 검색어를 인용할 수 있다), 형식이 틀린 줄은 줄 전체. */
export function retitleClaimText(body: string): string {
  return body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => parseRetitle(line).candidates[0]?.title ?? line).join("\n");
}

const chars = (text: string) => [...text.normalize("NFC")].length;

export function retitlePrompt(c: CandidateLike & { evidence: { retitle?: RetitleBrief; readmeForChecks?: string } }, lang: string, instruction?: string, previous?: string): PromptSpec {
  const brief = c.evidence.retitle;
  if (!brief) throw new Error("retitle brief missing");
  const post = c.evidence.readmeForChecks ?? "";
  const low = brief.targetChars - RETITLE_SLACK, high = brief.targetChars + RETITLE_SLACK;
  // 금지어가 든 검색어는 모델에게 주지 않는다(근거에 인용하면 금지어가 된다).
  const avoid = brief.avoid.map((t) => normalizeForMatch(t).trim()).filter(Boolean);
  const queries = brief.queries.filter((q) => !avoid.some((t) => normalizeForMatch(q.query).includes(t))).map((q) => `- "${q.query}"${q.impressions !== undefined ? ` · ${q.impressions} impressions` : ""}${q.position !== undefined ? ` · average position ${q.position}` : ""}`).join("\n");
  return {
    schemaName: "draft",
    draftPurpose: "retitle",
    editorInstruction: instruction?.trim() ?? "",
    schema: { ...RETITLE_SCHEMA },
    system: `You propose replacement titles for a blog post that is already published, so that people searching for what the post actually covers find it and recognise it. The post text is the only evidence about its content. Search data says which words readers use; it is not evidence about the post. Every title must describe what the post really contains. Never add a number, result, comparison, superlative or claim the post does not state. Never use any word from the avoid list, including in reasons. No clickbait, questions, exclamation marks, emoji or hashtags. Return only JSON with an empty title and the candidates in body.`,
    user: [
      RETITLE_HEADING,
      `## Language: ${langName(lang)}`,
      langInstruction(lang),
      `## Post\nURL: ${c.evidence.repoUrl}\nCurrent title: ${brief.currentTitle}${brief.currentDescription ? `\nCurrent description: ${brief.currentDescription}` : ""}`,
      queries ? `## Search queries that already show this post (words readers use; numbers are for your reasoning only, never put them in a title)\n${queries}` : "",
      brief.frontTerms.length ? `## Put near the front\nEach title starts with, or has within its first ${RETITLE_FRONT_WITHIN} characters, one of: ${brief.frontTerms.map((t) => `"${t}"`).join(", ")}.` : "",
      brief.avoid.length ? `## Avoid list (never write these)\n${brief.avoid.map((t) => `- ${t}`).join("\n")}` : "",
      `## Post text (evidence)\n${post.slice(0, RETITLE_POST_MAX)}`,
      `## Output\n${RETITLE_MIN}-${RETITLE_MAX} candidates, one per line, each exactly: <title>${SEPARATOR}<one-sentence reason in ${langName(lang)}>\nEach title is ${low}-${high} characters (about ${brief.targetChars}), differs from the current title and from the other candidates. ${queries ? "The reason names which search query it serves and which part of the post supports the title." : "The reason names which part of the post supports the title."} No numbering, headings or other lines.`,
      instruction?.trim() && previous?.trim() ? `## Previous candidates\n${previous.trim()}` : "",
      instruction?.trim() ? `## Editor instruction (style and selection only; the limits above still apply)\n${instruction.trim()}` : "",
    ].filter(Boolean).join("\n\n"),
  };
}

type Result = { rule: string; ok: boolean; detail?: string };

export function retitleChecks(body: string, brief: RetitleBrief, locale: Locale = "ko"): Result[] {
  const say = (ko: string, en: string) => sayIn(locale, ko, en);
  const { lines, candidates } = parseRetitle(body);
  const results: Result[] = [];
  const shaped = candidates.length === lines.length && candidates.length >= RETITLE_MIN && candidates.length <= RETITLE_MAX;
  results.push({ rule: "retitle_format", ok: shaped, detail: shaped ? undefined : say(`후보 ${RETITLE_MIN}~${RETITLE_MAX}개를 한 줄에 하나씩 "제목${SEPARATOR}근거"로만 써 주세요.`, `Write ${RETITLE_MIN}-${RETITLE_MAX} candidates, one per line, each "title${SEPARATOR}reason", and nothing else.`) });
  const low = brief.targetChars - RETITLE_SLACK, high = brief.targetChars + RETITLE_SLACK;
  const off = candidates.filter((c) => chars(c.title) < low || chars(c.title) > high).map((c) => `${c.title} (${chars(c.title)})`);
  results.push({ rule: "retitle_length", ok: off.length === 0, detail: off.length ? say(`제목은 ${low}~${high}자로 써 주세요: ${off.join(", ")}`, `Keep titles to ${low}-${high} characters: ${off.join(", ")}`) : undefined });
  if (brief.frontTerms.length) {
    // 위치는 원래 제목의 글자 수로 잰다(정규화가 공백을 줄여 위치가 달라지지 않게). 대소문자만 무시한다.
    const fold = (text: string) => text.normalize("NFC").toLocaleLowerCase();
    const terms = brief.frontTerms.map(fold);
    const late = candidates.filter((c) => { const t = fold(c.title); return !terms.some((term) => { const at = t.indexOf(term); return at >= 0 && [...t.slice(0, at)].length < RETITLE_FRONT_WITHIN; }); }).map((c) => c.title);
    results.push({ rule: "retitle_front_term", ok: late.length === 0, detail: late.length ? say(`제목 앞 ${RETITLE_FRONT_WITHIN}자 안에 ${brief.frontTerms.join(" / ")} 중 하나를 넣어 주세요: ${late.join(", ")}`, `Put one of ${brief.frontTerms.join(" / ")} within the first ${RETITLE_FRONT_WITHIN} characters: ${late.join(", ")}`) : undefined });
  }
  const text = normalizeForMatch(body);
  const avoided = brief.avoid.filter((t) => normalizeForMatch(t).trim() && text.includes(normalizeForMatch(t).trim()));
  results.push({ rule: "retitle_avoid", ok: avoided.length === 0, detail: avoided.length ? say(`쓰지 않기로 한 말이 있습니다: ${avoided.join(", ")}`, `Uses words on the avoid list: ${avoided.join(", ")}`) : undefined });
  const keys = candidates.map((c) => normalizeForMatch(c.title));
  const repeated = keys.length !== new Set(keys).size || keys.includes(normalizeForMatch(brief.currentTitle));
  results.push({ rule: "retitle_duplicate", ok: !repeated, detail: repeated ? say("후보끼리 같거나 지금 제목과 같은 후보가 있습니다.", "A candidate repeats another candidate or the current title.") : undefined });
  return results;
}
