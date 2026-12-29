import { STORY_MISSING } from "./story.js";

/**
 * 수치를 지우는 대신 막연한 크기 표현으로 바꾼 흔적. "40% lower"를 "dramatically lower"로 바꾸면 경고는 사라져도 근거 없는 주장은 남는다.
 */
const VAGUE_MAGNITUDE = /\b(?:dramatically|significantly|substantially|massively|drastically|vastly|halved|doubled|tripled|quadrupled|tenfold|orders? of magnitude|a fraction of|much (?:faster|smaller|lower|higher|better|less|more))\b|대폭|획기적으로|절반|반으로|몇\s?배|수십\s?배|수백\s?배|훨씬|크게\s?(?:줄|늘|향상|개선|빨라|단축)/gi;

const vaguePhrases = (text: string) => new Set([...text.matchAll(VAGUE_MAGNITUDE)].map((m) => m[0].toLowerCase().replace(/\s+/g, " ")));

/**
 * 보정은 기존 문제를 줄이면서 새로운 위반을 만들지 않아야 한다. 서버·로컬 워커가 같은 기준으로 선택한다.
 * texts가 있으면 일관된 한국어 말투를 바꾼 보정과, 수치 경고를 지우면서 막연한 크기 표현을 새로 넣은 보정도 거절한다.
 */
/** "289/280"에서 초과분. 길이 위반이 아니면 undefined. */
const overflow = (issues: { rule: string; detail?: string }[]) => {
  const m = issues.find((issue) => issue.rule === "length")?.detail?.match(/^(\d+)\/(\d+)$/);
  return m ? Number(m[1]) - Number(m[2]) : undefined;
};

type Issue = { rule: string; detail?: string };

export function isBetterRepair(before: { rule: string; detail?: string }[], after: { rule: string; detail?: string }[] | null, texts?: { before: string; after: string }): boolean {
  if (after === null) return false;
  // 이야기는 권장 내용이다. 길이나 공개 금지 같은 위반을 고치려고 이야기를 뺀 보정은 받아들이고, 위반이 같으면 빠진 이야기가 줄어야 한다.
  if ([...before, ...after].some(isStory)) {
    const had = before.filter((i) => !isStory(i)), has = after.filter((i) => !isStory(i));
    if (had.length && isBetterRepair(had, has, texts)) return true;
    const lost = before.filter(isStory), still = after.filter(isStory);
    return has.length <= had.length && has.every((i) => had.some((h) => h.rule === i.rule && h.detail === i.detail)) && still.length < lost.length && still.every((i) => lost.some((l) => l.rule === i.rule)) && (!texts || keepsVoice(before, after, texts));
  }
  // 같은 위반만 남았지만 길이 초과가 줄었다면 진전이다. 반복 보정이 한 번에 못 줄인 길이를 이어서 줄일 수 있게 한다.
  const shorter = after.length === before.length && after.every((issue) => before.some((b) => b.rule === issue.rule)) && (overflow(after) ?? Infinity) < (overflow(before) ?? -Infinity);
  if (!shorter && after.length >= before.length) return false;
  const previous = new Set(before.map((issue) => issue.rule));
  const grounding = new Set(["numbers_need_review", "claims_need_review", "endorsement_need_review", "author_role_need_review", "no_invented_limit", "repo_name", "avoid_terms", "preferred_link", "post_link"]);
  const fewer = after.every(
    (issue) =>
      previous.has(issue.rule) &&
      (!grounding.has(issue.rule) || before.some((original) => original.rule === issue.rule && original.detail === issue.detail)),
  );
  return fewer && (!texts || keepsVoice(before, after, texts));
}

const isStory = (issue: { rule: string }) => issue.rule.startsWith(STORY_MISSING);

/** 비평을 반영한 편집본을 쓸 것인가. 위반을 줄인 편집은 이야기를 빼도 받고, 그 밖의 편집은 이야기를 지우지 못한다. */
export function keepsEdit(before: { rule: string }[], after: { rule: string }[]): boolean {
  const had = before.filter((i) => !isStory(i)), has = after.filter((i) => !isStory(i));
  if (has.length > had.length || !has.every((i) => had.some((h) => h.rule === i.rule))) return false;
  return has.length < had.length || after.filter(isStory).every((i) => before.some((b) => b.rule === i.rule));
}

function keepsVoice(before: Issue[], after: Issue[], texts: { before: string; after: string }): boolean {
  // 사실·형식을 고치면서 원래 일관된 한국어 말투를 바꾸는 보정은 채택하지 않는다.
  const haeyo = (text: string) => /(?:아요|어요|예요|해요|돼요|줘요|봐요)[.!。！]/.test(text);
  const formal = (text: string) => /(?:습니다|입니다|합니다|됩니다)[.!。！]/.test(text);
  // 승인 문장(합니다체)으로 되돌리는 보정은 문체가 바뀌는 것이 맞다.
  // 문체 혼용을 고친 보정도 문체가 바뀌는 것이 맞다(Show GN: 승인 문장의 격식체에 뒤 문단을 맞춤).
  const clears = (rule: string) => before.some((issue) => issue.rule === rule) && !after.some((issue) => issue.rule === rule);
  const restoresApproved = clears("approved_oneliner_changed") || clears("register_mixed");
  if (haeyo(texts.before) && !formal(texts.before) && formal(texts.after) && !restoresApproved) return false;
  const correctsRegister = before.some((issue) => issue.rule === "register_mismatch") && !after.some((issue) => issue.rule === "register_mismatch");
  if (formal(texts.before) && !haeyo(texts.before) && haeyo(texts.after) && !correctsRegister && !restoresApproved) return false;
  if (!before.some((issue) => issue.rule === "numbers_need_review")) return true;
  const had = vaguePhrases(texts.before);
  return [...vaguePhrases(texts.after)].every((phrase) => had.has(phrase));
}
