import { introFactsHash } from "./intro-facts.js";
import { approvedFits, approvedLang, postLength } from "./post-length.js";
import { approvedPrefixEnd, normalizeForMatch } from "./text-match.js";
import { introductionLink, linksToPost } from "./links.js";
import { channelSpec, draftChannelSpec, type Channel, type ChannelSpec } from "./channels.js";
import { say as sayIn, type Locale } from "../shared/locale.js";
import { humanVoiceChecks, narration } from "./human-voice.js";
import { blogHost } from "../shared/blog.js";
import { retitleChecks, retitleClaimText, type RetitleBrief } from "./retitle.js";
import { groundingText, showGnOpening, sourceConditionPrNumbers, type CandidateLike, type ProfileLike } from "./prompts.js";

/**
 * 슬롭 린트. 초안 저장 전에 돌리고 결과를 함께 저장한다.
 * 실패해도 저장은 되지만 화면에 표시되고, 판단 피드백의 근거가 된다.
 */

/** detail은 만들 때 계정 언어로 쓴 설명. args가 있으면 화면이 자기 언어로 다시 쓴다(수치 목록 등). */
export type LintResult = { rule: string; ok: boolean; detail?: string; args?: Record<string, string> };

export const DEFAULT_BANNED_PHRASES = [
  "excited to announce",
  "thrilled to",
  "introducing",
  "revolutionize",
  "game-changer",
  "game changer",
  "supercharge",
  "unleash",
  "seamless",
  "cutting-edge",
  "next-level",
  "🚀",
  "✨",
  "혁신적",
  "강력한",
  "손쉽게",
  "소개합니다",
  "소개해요",
  "공유드립니다",
  "드디어",
];

const EMOJI_BULLET = /^\s*(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]️?)\s+\S/mu;
const LINK = /https?:\/\/\S+/i;

/** 링크 끝에 붙은 문장부호·닫는 괄호·따옴표를 뗀다([https://a.dev] → https://a.dev). */
const trimLinkEnd = (token: string) => token.replace(/[.,;:!?，。；：！？)\]}>'"’”]+$/u, "");

/** 열 수 있는 링크가 있는가: 스킴만 맞는 글자(https://?)가 아니라 주소로 풀리고 점이 든 호스트가 있어야 한다. */
function hasUsableLink(body: string): boolean {
  return (body.match(/https?:\/\/[^\s<>"`]+/gi) ?? []).some((token) => {
    try { return /\.[a-z0-9-]+\.?$/i.test(new URL(trimLinkEnd(token)).hostname); } catch { return false; }
  });
}
const EXCLAMATION = /[!！]/;

export { normalizeForMatch } from "./text-match.js";

/** 숫자 없이 하는 최상급·최초·유일 주장. 원자료에 같은 말이 없으면 근거 없는 주장이다. */
const SUPERLATIVE_CLAIMS = /\b(?:the (?:fastest|first|only|best|smallest|lightest|simplest)|fastest|world'?s first|first-ever|best-in-class|industry-leading|unmatched|unrivall?ed|blazing(?:ly)?[ -]fast|zero bugs|used by thousands)\b|최초의?|유일한|가장 (?:빠른|가벼운|작은|쉬운|강력한)|업계 최고|세계 최초/gi;

/** 생성 모델이 대화체에 섞는 평가·추천. 모든 의미 오류를 판별하는 규칙은 아니다. */
const ENDORSEMENT = /(?:편리|유용)(?:해요|합니다|하죠|하네요)(?=[.!。！？?\s]|$)|(?:정말|매우|아주|엄청(?:나게)?|너무)\s*(?:편(?:하|해|할)|편리|유용|좋|훌륭)[가-힣 ]{0,24}|(?:편(?:하|해|할)|편리|유용|좋|훌륭)[가-힣 ]{0,12}(?:것\s*같(?:아|습)|듯(?:해|합)|거(?:예요|에요)|겁니다)|(?:꼭|강력히|적극)\s*추천(?:해|합)|\b(?:i|we)\s+(?:really\s+)?(?:love|recommend)\b|\b(?:(?:really|extremely|incredibly)\s+(?:useful|convenient|helpful|easy)|(?:would|will|must)\s+(?:be\s+)?(?:really\s+)?(?:useful|convenient|helpful|great|easy))\b/giu;
// 검토 신호일 뿐 효과의 참/거짓이나 번역의 정당성을 인증하지 않는다.
const EFFECT_LANGUAGE = /안전하게|효율적으로|편리하게|간편하게|끊김\s*없이|쉽고\s*빠르게|언제\s*어디서나|\b(?:safely|efficiently|without interruptions?|quickly and easily|anytime,? anywhere|anywhere,? anytime)\b/giu;

function unsupportedEndorsements(text: string, source: string): string[] {
  const evidence = normalizeForMatch(source);
  const sentences = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)].map((s) => s.segment.trim());
  return [...new Set(sentences.filter((sentence) => {
    // 독자에게 묻는 실제 질문은 작성자의 추천이나 감상 진술과 구분한다.
    if (/[?？]["'”’]*$/.test(sentence)) return false;
    const value = normalizeForMatch(sentence);
    const matches = [...value.matchAll(ENDORSEMENT), ...value.matchAll(EFFECT_LANGUAGE)].filter((m) => !/않|아니/.test(m[0]) && !/\b(?:not|never)\s*$/.test(value.slice(0, m.index)));
    // '유용' 같은 낱말만 근거에 있다는 이유로 평가를 통과시키지 않는다. 같은 진술이 있어야 한다.
    return matches.length > 0 && !evidence.includes(value.replace(/[.!。！]+$/, ""));
  }))];
}

/** 근거 없이 덧붙이기 쉬운 한계 표현. 원자료에 같은 말이 있으면 근거가 있는 것이다. */
const INVENTED_LIMITS = /API가 바뀔|API may (?:still )?change|아직 (?:0\.x|베타|실험)|still (?:0\.x|beta|experimental)|not yet tested|(?:is|are) (?:still )?experimental|in (?:early )?beta|may break|(?:API|it) is unstable|실험 단계/gi;

export type LintFacts = { /** 본인 Claude로 쓴 글(core/own-writer). 이야기로 쓰므로 업데이트 글의 문장 수·절 제목 규칙 대신 소개 글의 구성을 따른다. */ ownWriter?: boolean; /** 본인 Claude로 쓴 글을 고칠 때 고치기 전 본문. 그 뒤에 새로 쓴 문장은 자료와 대조하지 않았으므로 문장 검사를 면제하지 않는다. */ checkedBody?: string; /** 블로그 제목 다시 짓기 요청(purpose "retitle"). */ retitle?: RetitleBrief; purpose?: "introduction" | "update" | "retitle" | null; language?: string; editorInstruction?: string; repo?: string; /** 수집한 원래 주소(저장소, RSS 글). 홈페이지가 없을 때의 링크. */ repoUrl?: string; /** 작업·초안 기록이 이 승인 문장을 요구했다. 글자 수 판단을 다시 하지 않는다(그 사이 홈페이지가 바뀌어도). */ approvedRequired?: boolean; /** 편집 지시로 생성한 초안(lint의 editor_instruction 표시). 초안에는 지시 문장이 저장되지 않아, 지시가 있었는지만 보는 검사에 쓴다. */ editorOverride?: boolean; publicName?: string; limitations?: string[]; sourceText?: string; avoid?: string[]; unreleased?: string[]; /** 첫 소개 필수 전제어(evidence.introFacts). */ prerequisites?: string[]; /** 사용자가 승인한 첫 소개 한 줄(프로필). */ oneLiners?: { ko?: string; en?: string }; /** 사용자가 직접 만든 제품이라고 표시했다(프로필). 고정된 승인 문장(approvedRequired)이 없을 때만 Show GN 첫 문단에 반영한다. */ authored?: boolean; /** README·홈페이지만으로 쓴 소개(core/condition-review readmeOnlyIntroduction). */ readmeOnly?: boolean; preferLink?: string; why?: string; sourceConditionPrs?: number[] };

/** 원문의 조건 유무만 알린다. 문안이 조건을 보존했는지 자동 인증하지 않는다. */
export function sourceConditionReview(prNumbers: number[], locale: Locale = "ko"): LintResult | undefined {
  if (!prNumbers.length) return undefined;
  const sources = prNumbers.map((n) => `#${n}`).join(", ");
  return { rule: "source_conditions_need_review", ok: false,
    detail: sayIn(locale, `PR ${sources} 원문에 적용 조건이 있거나 본문이 잘렸습니다. ‘문장과 원자료 대조’에서 이 글의 주장에 해당하는 전제·제외 조건을 확인하세요. 조건 누락을 자동 판정한 결과는 아닙니다.`, `PR ${sources} contains possible conditions or truncated text. In the source comparison, check which prerequisites and exclusions apply to this post. This is not an automated finding of missing conditions.`) };
}

/** 한글로 음역한 제품·채널·도구 이름. 이름은 원래 철자로 쓴다(채널 규칙, KO_FLUENCY_RULES). 조사가 붙어도 잡고, 더 긴 낱말(엑스포)은 건너뛴다. */
const TRANSLITERATED: [RegExp, string][] = ([
  ["엑스", "X"], ["링크드인", "LinkedIn"], ["쇼 ?(?:에이치엔|에이치 엔|핸|에이낸)", "Show HN"], ["쇼 ?지엔", "Show GN"], ["긱 ?뉴스", "GeekNews"],
  ["깃 ?허브", "GitHub"], ["제미나이", "Gemini"], ["에이피아이", "API"], ["씨엘아이", "CLI"], ["엔피엠", "npm"], ["알에스에스", "RSS"],
  ["클로드 ?코드", "Claude Code"], ["클로드", "Claude"], ["코덱스", "Codex"], ["러스트", "Rust"], ["파이썬", "Python"], ["자바스크립트", "JavaScript"], ["타입스크립트", "TypeScript"],
] as const).map(([ko, en]) => [new RegExp(`(?<![가-힣])${ko}(?=(?:에서|으로|에게|까지|처럼|보다|[와과는은이가를을에의도로만])?(?![가-힣]))`, "g"), en]);
/**
 * Show GN 본문에 있어야 할 절(채널 규칙). 무엇을 했는지는 항상, 왜는 프로필에 만든 이유가 있을 때만, 한계는 근거에 한계가 있을 때만 요구한다.
 * 왜·다른 점·기술 결정은 근거가 있을 때만 쓰는 절이라 요구하지 않는다(요구하면 지어내게 된다). 댓글 요청은 규칙이 금한다.
 */
const SHOW_GN_SECTIONS: [string, RegExp][] = [["무엇", /^[\t ]*(?:#{1,6}[\t ]+)?(?:\*\*)?(무엇|변경 내용|what)/im]];

/**
 * 생성과 사용자 수정에 같은 근거를 적용한다. 숫자는 요약이 아니라 원자료와 맞춰 본다.
 * 첫 소개 글은 홈페이지가 있으면 홈페이지로 보낸다(처음 보는 사람에게 저장소보다 서비스가 먼저다).
 */
export function draftLintFacts(candidate: CandidateLike, profile?: ProfileLike, purpose?: "introduction" | "update" | "retitle" | null): LintFacts {
  const preferLink = purpose === "introduction" ? candidate.evidence.homepage : undefined;
  const naming = profile?.naming?.trim();
  const repo = candidate.evidence.repo;
  // Legacy profiles may combine the public name with owner/repo. Do not require that whole string in prose.
  const publicName = naming && repo.includes("/") && normalizeForMatch(naming).includes(normalizeForMatch(repo))
    ? undefined : naming || (blogHost(repo) !== undefined ? undefined : repo.split("/").at(-1));
  return { purpose, repo: candidate.evidence.repo, repoUrl: candidate.evidence.repoUrl, publicName, limitations: [...(candidate.evidence.limitations ?? []), ...(profile?.limitations ?? [])], sourceText: groundingText(candidate, profile), avoid: profile?.avoid ?? [], unreleased: profile?.unreleased ?? [], prerequisites: purpose === "introduction" && candidate.evidence.introFacts?.hash === introFactsHash(publicName ?? repo.split("/").at(-1)!, candidate.evidence) ? candidate.evidence.introFacts.facts.prerequisites.map((p) => p.term) : undefined, preferLink, why: profile?.why || undefined, sourceConditionPrs: sourceConditionPrNumbers(candidate.evidence), ...(purpose === "retitle" && candidate.evidence.retitle ? { retitle: candidate.evidence.retitle, sourceText: candidate.evidence.readmeForChecks ?? "" } : {}), oneLiners: purpose === "introduction" && (profile?.oneLinerKo || profile?.oneLinerEn) ? { ko: profile?.oneLinerKo || undefined, en: profile?.oneLinerEn || undefined } : undefined, ...(profile?.authored ? { authored: true } : {}) };
}

/**
 * 링크 경로와 목록 번호는 주장 수치로 취급하지 않는다. "40 percent", "40 퍼센트"는 40%와 같다.
 * 단위가 붙은 숫자(800ms, 3GB, 12개)는 단위를 떼어 "800 ms"와 같게 본다. 배수(3x, 3배)는 그대로 둔다.
 */
const prose = (value: string) => value.replace(/https?:\/\/[^\s)]+/g, "").replace(/^\s*\d+[.)]\s+/gm, "").replace(/(?:(?:\btitle[\t ]+candidate|(?:제목|타이틀)[\t ]*후보)|\bsection|섹션)[\t ]*\d+[\t ]*[:：][\t ]*/gi, "").replace(/(\d)\s*(?:percent|퍼센트|%)/gi, "$1%")
  .replace(/(?<![\w.])(v?\d+(?:[.,]\d+)*)(?![x×](?![\w-])|배)([a-wyzA-WYZ가-힣]+)/g, "$1 $2");
/** v1.2 = 1.2 */
const canonical = (value: string) => value.replace(/^v/, "");

/**
 * text의 수치 중 source에서 찾지 못한 것. 순수 함수라 다이제스트 검증과 초안 린트가 같이 쓴다.
 * 단위가 붙은 수치(2s)는 같은 단위로만 맞는다(2ms와 다르다). 단위 없이 쓴 수치는 원자료의 같은 수에 단위가 붙어 있어도 맞는 것으로 본다.
 */
export function unsupportedNumbers(text: string, source: string): string[] {
  const tokens = [...numberTokens(prose(source)).map(canonical), ...optionTimes(source)];
  const supported = new Set([...tokens, ...tokens.map(withoutUnit)]);
  return numberTokens(prose(text)).filter((value) => !supported.has(canonical(value)));
}

/** 명령 옵션의 시간 값(--within 10m, --timeout=30s)은 "10분"의 근거다. 10M이나 500m은 크기와 CPU에도 쓰므로 이름이 시간을 뜻하고 크기를 뜻하지 않는 옵션만 본다. */
const TIME_OPTION = /(?:^|-)(?:time|max-time|sleep|deadline|lookback|within|gap|timeout|interval|since|until|every|ttl|delay|wait|age|window|duration|period|expir\w*|retention|refresh|poll|older-than|newer-than|cooldown|grace)(?:$|-)/i;
const optionTimes = (source: string) =>
  [...source.normalize("NFC").matchAll(/(?<![\w-])--([a-z][\w-]*)[ =]["']?(\d+)(ms|s|m|h)(?!\w|\.\d)/g)]
    .filter(([, name]) => TIME_OPTION.test(name!) && !/mem|size|bytes|limit|disk|buffer/i.test(name!)).map(([, , value, unit]) => `${Number(value)}${unit === "m" ? "min" : unit}`);

const withoutUnit = (token: string) => token.replace(/(?<=\d)(?:ms|s|min|h|kb|mb|gb|tb)$/, "");

/** 명시적인 한국어 해요체 채널만 검사한다. 문체 지시·모호한 커스텀 톤은 자동 해석하지 않는다. */
export function registerCheck(body: string, spec: ChannelSpec, facts: LintFacts, locale: Locale): LintResult | undefined {
  if (facts.language?.toLowerCase().split("-")[0] !== "ko") return undefined;
  const tone = spec.identity?.tone ?? "";
  if (!/해요체(?=$|[.,;·\s])/.test(tone) || /합니다체|하십시오체|반말|해요체\s*(?:금지|아님|아닌|말고|대신|사용하지)/.test(tone)) return undefined;
  // 명시 지시의 문체 명칭은 채널보다 우선한다. 부정·인용까지 자연어로 추론하지 않고 보수적으로 건너뛴다.
  if (/해요체|합니다체|하십시오체|합쇼체|하오체|하게체|해라체|반말|존댓말|\b(?:haeyo|formal|informal|register)\b/i.test(facts.editorInstruction ?? "")) return undefined;
  const prose = body.replace(/```[\s\S]*?(?:```|$)/g, "").replace(/`[^`]*`/g, "")
    .replace(/^\s*>.*$/gm, "").replace(/“[^”]*”|‘[^’]*’|"[^"\n]*"|'[^'\n]*'/g, "");
  // 받침 ㅂ + 니다/니까인 확실한 격식 종결만 찾는다. URL·코드·인용문 내부는 제외했다.
  const formal = [...prose.matchAll(/[가-힣]니(?:다|까)(?=\s*(?:[.!?。？！]|$))/g)]
    .filter((m) => (m[0].charCodeAt(0) - 0xac00) % 28 === 17);
  return { rule: "register_mismatch", ok: formal.length === 0, detail: formal.length ? sayIn(locale,
    "선택 채널은 한국어 해요체를 요구합니다. 합니다/됩니다/입니다/습니다 종결을 해요/돼요/예요/있어요로 고치되 사실·수치·조건은 유지하세요.",
    "This channel requires Korean 해요체. Replace formal 합니다/됩니다/입니다/습니다 endings while preserving facts, numbers and conditions.") : undefined };
}

/** 명시적인 질문 금지를 우선하는 간단한 편집 지시 검사. 자연어 전체의 의미 판정은 아니다. */
export function requestsQuestion(instruction = ""): boolean {
  if (/질문.{0,16}(?:없이|말|금지|빼|제외|삭제|않)|(?:no|without|avoid|omit|remove|do not|don't).{0,25}question/i.test(instruction)) return false;
  return /질문|question|[?？]/i.test(instruction);
}

/** 승인 문장으로 시작하는 본문에서 승인 문장 뒤의 나머지(링크 등)를 돌려준다. 비교는 normalizeForMatch 기준이다. */
function afterApproved(body: string, approved: string): string {
  // 승인 일치 판정과 같은 기준으로 자른다. 정규화로 사라지는 앞부분(공백, 폭 없는 문자)도 함께 건너뛴다.
  const end = approvedPrefixEnd(body, approved);
  return end === undefined ? body : body.slice(end);
}

/** 본문의 링크 가운데 조건에 맞는 것이 있는가. 링크를 감싼 괄호와 뒤에 붙은 문장부호는 떼고도 본다. */
function someLink(body: string, same: (token: string) => boolean): boolean {
  return (body.match(/https?:\/\/[^\s<>"`]+/gi) ?? []).some(token => {
    // Compare the complete URL; an autolinker may stop at a known TLD inside another hostname.
    if (same(token)) return true;
    let candidate = token.replace(/[.,;:!?，。；：！？]+$/u, "");
    const opens: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
    const balance: Record<string, number> = { "(": 0, "[": 0, "{": 0 };
    for (const ch of candidate) {
      if (Object.hasOwn(balance, ch)) balance[ch]++;
      else if (opens[ch]) balance[opens[ch]]--;
    }
    let end = candidate.length;
    while (end > 0 && opens[candidate[end - 1]] && balance[opens[candidate[end - 1]]] < 0) {
      balance[opens[candidate[end - 1]]]++;
      end--;
    }
    candidate = candidate.slice(0, end);
    return same(candidate);
  });
}

/** 본문에 홈페이지 링크가 있는가(소개 글). 실험 루브릭도 같은 판정을 쓴다. */
export function preferredLinkCheck(body: string, preferLink: string, locale: Locale = "ko"): LintResult {
  const link = preferLink.replace(/\/+$/, "");
  const canonical = (value: string): string | undefined => {
    try {
      const url = new URL(value);
      url.pathname = url.pathname.replace(/\/+$/, "") || "/";
      url.hash = "";
      return url.href;
    } catch { return undefined; }
  };
  const expected = canonical(preferLink);
  const matches = expected !== undefined && someLink(body, (token) => canonical(token) === expected);
  return { rule: "preferred_link", ok: matches, detail: sayIn(locale, `소개 글은 홈페이지로 연결해 주세요: ${link}`, `Link an introduction to the homepage: ${link}`) };
}

export function lintDraft(channel: Channel, title: string | undefined, body: string, banned: string[] = DEFAULT_BANNED_PHRASES, facts: LintFacts = {}, locale: Locale = "ko", channelPreset?: ChannelSpec): LintResult[] {
  const say = (ko: string, en: string) => sayIn(locale, ko, en);
  const preset = draftChannelSpec(channelPreset ?? channelSpec(channel), facts.purpose);
  const spec = facts.ownWriter && channel === "threads" && preset.maxSentences !== undefined ? { ...preset, maxSentences: Math.max(preset.maxSentences, 6) } : preset;
  const text = `${title ?? ""}\n${body}`;
  const normalized = normalizeForMatch(text);
  const results: LintResult[] = [];
  // 사람이 승인한 한 줄은 문체·전제 규칙으로 다시 고치게 하지 않는다. 승인 문장을 지킨 본문은 그 뒤에 덧붙인 부분만 본다(r20: Mac→macOS, 대시 삭제).
  let voiceBody = body;
  // 승인 문장을 써야 하는 글이면 문체는 승인 문장이 정한다. 고쳐 쓴 본문에 채널 해요체를 요구하면 보정이 승인 문장에서 더 멀어진다(Threads, 2026-11-29).
  let approvedApplies = false, showGnLine = "";
  const socialIntroduction = facts.purpose === "introduction" && (channel === "x" || channel === "threads");
  const socialLink = socialIntroduction ? introductionLink({ homepage: facts.preferLink, repoUrl: facts.repoUrl, repo: facts.repo }) : undefined;
  // 관찰 가능한 편집 패턴만 검사한다. 연결 동사나 문장의 의미적 유사도를 판정하지 않는다.
  if (socialIntroduction && !facts.editorInstruction?.trim()) {
    const publicName = facts.publicName?.trim();
    if (publicName) {
      const escaped = normalizeForMatch(publicName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // Latin names must be whole tokens (ItdaTools is not Itda); Korean particles may attach directly.
      const name = new RegExp(`(?<![\\p{Script=Latin}\\p{N}_])${escaped}(?![\\p{Script=Latin}\\p{N}_])`, "u");
      const present = name.test(normalizeForMatch(body.replace(/https?:\/\/\S+/gi, "")));
      results.push({ rule: "introduction_name_missing", ok: present, detail: present ? undefined : say(`소개 본문에 제품명 ${publicName}을 써 주세요. 링크나 제목만으로는 제품명을 확인할 수 없습니다.`, `Include the product name ${publicName} in the introduction body. A link or title alone does not identify the product.`), args: present ? undefined : { name: publicName } });
    }
    // 승인한 한 줄은 그대로 써야 한다. 모델이 고쳐 쓰면(나란히 쓰며, 기본 로그인 없이, MinIO 덧붙이기) 사람이 확인한 관계가 깨졌다(r18).
    // 승인 문장과 링크가 채널 글자 수를 넘으면 그대로 쓸 수 없으므로 이 규칙을 적용하지 않는다(aas 영어 + X 280자, r20).
    const lang = approvedLang(facts.language), approved = (lang ? facts.oneLiners?.[lang] : undefined)?.trim();
    // 본문에 들어갈 링크만 센다. Threads처럼 링크가 첫 답글로 가면 본문에 링크가 없고, 홈페이지가 없으면 저장소 링크가 들어간다.
    const bodyLink = spec.linkPlacement === "reply" || spec.linkPlacement === "none" ? "" : socialLink ?? "";
    if (approved && !facts.editorOverride && (facts.approvedRequired || approvedFits(channel, spec, approved, bodyLink))) {
      // 앞에 덧붙인 말("…개발자를 위해")도 승인 문장을 바꾼 것이다. 본문은 승인 문장으로 시작해야 한다.
      // 뒤에 덧붙인 조건("…only on paid plans")도 승인 문장의 뜻을 바꾼다. 승인 문장 뒤에는 링크만 온다.
      const start = normalizeForMatch(body).trimStart();
      const kept = start.startsWith(normalizeForMatch(approved)) && !start.slice(normalizeForMatch(approved).length).replace(/https?:\/\/\S+/g, "").trim();
      approvedApplies = true;
      if (kept) voiceBody = afterApproved(body, approved);
      results.push({ rule: "approved_oneliner_changed", ok: kept, detail: kept ? undefined : say(`승인한 한 줄 소개를 앞뒤에 아무것도 덧붙이지 말고 그대로 쓰고 링크만 붙여 주세요: “${approved}”`, `Use the approved one-liner exactly as written, followed only by the link: “${approved}”`), args: kept ? undefined : { phrases: approved } });
    }
    const prose = body.replace(/```[\s\S]*?(?:```|$)/g, "").replace(/^\s*>.*$/gm, "").replace(/https?:\/\/\S+/g, "");
    const sentences = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(prose)].map((s) => s.segment.trim()).filter(Boolean);
    const normalizedSentences = sentences.map((s) => normalizeForMatch(s).replace(/[.!?。？！]+$/, "").trim()).filter(Boolean);
    const repeated = normalizedSentences.length !== new Set(normalizedSentences).size;
    results.push({ rule: "introduction_repeated_sentence", ok: !repeated, detail: repeated ? say("소개에 같은 문장이 반복됩니다. 중복 문장을 삭제하고 원문의 조건은 유지하세요.", "The introduction repeats an identical sentence. Remove the duplicate while preserving source conditions.") : undefined });
  }
  // Show GN 첫 소개는 승인 문장을 첫 문단으로 그대로 쓰고, 그 뒤에 써 보는 경로 같은 문단을 잇는다(58번 기준). 뒤 문단은 검사 대상으로 남긴다.
  if (facts.purpose === "introduction" && channel === "show_gn" && !facts.editorInstruction?.trim() && !facts.editorOverride) {
    // 작업·저장 기록에 고정된 문단이 있으면 그대로 쓴다(작성자 문장 포함 여부도 그때 정해졌다). 없으면 지금 프로필의 작성자 표시를 반영한다.
    const line = facts.oneLiners?.ko?.trim();
    const approved = line && !facts.approvedRequired ? showGnOpening(line, facts.authored) : line;
    showGnLine = approved ?? "";
    // 여러 문단짜리 승인 문장은 첫 문단 하나로 쓸 수 없다(showGnApproved와 같은 조건).
    if (approved && !/\r?\n[\t ]*\r?\n/.test(approved)) {
      approvedApplies = true;
      // 사람이 고른 철자·대소문자·문장부호 그대로 비교한다. 앞 공백과 줄바꿈 형식만 허용한다.
      const asWritten = (value: string) => value.normalize("NFC").replace(/\r\n?/g, "\n");
      const opening = asWritten(body).trimStart(), line = asWritten(approved);
      const rest = opening.startsWith(line) ? opening.slice(line.length) : undefined;
      // 승인 문장은 그 자체로 첫 문단이다. 같은 문단에 다른 문장을 이으면 승인 문장의 범위가 흐려진다.
      const kept = rest !== undefined && (!rest.trim() || /^[\t ]*\r?\n[\t ]*\r?\n/.test(rest));
      if (kept) voiceBody = rest;
      results.push({ rule: "approved_oneliner_changed", ok: kept, detail: kept ? undefined : say(`본문 첫 문단을 승인한 한 줄 소개 그대로 쓰고 빈 줄로 다음 문단과 나눠 주세요. 앞에 아무것도 붙이지 말고, 고쳐 쓰지 마세요: “${approved}”`, `Use the approved one-liner, word for word, as the whole first paragraph, followed by a blank line: “${approved}”`), args: kept ? undefined : { phrases: approved } });
    }
  }
  // 이 초안을 검사한 승인 문장 기록(없으면 ""). 저장·복사 때 프로필이 바뀌었어도 같은 문장으로 다시 검사한다. 화면에는 실패만 보인다.
  if (facts.purpose === "introduction" && (channel === "x" || channel === "threads" || channel === "show_gn")) {
    const used = approvedApplies ? (channel === "show_gn" ? showGnLine : facts.oneLiners?.[approvedLang(facts.language)!])?.trim() ?? "" : "";
    results.push({ rule: "approved_line", ok: true, detail: used });
  }
  // 편집 지시로 생성했다는 기록. 초안에 지시가 저장되지 않으므로 저장·복사 때 이 표시로 같은 판단(승인 문장·절 제목 면제)을 이어 간다. 화면에는 실패만 보인다.
  if (facts.editorInstruction?.trim() || facts.editorOverride) results.push({ rule: "editor_instruction", ok: true });
  // 승인 문장의 종결어미도 사람이 고른 것이라 문체 규칙에서 뺀다(Threads 해요체).
  const register = approvedApplies && voiceBody === body ? undefined : registerCheck(voiceBody, spec, facts, locale);
  if (register) results.push(register);
  // 승인 문장을 되돌려야 하는 글에는 문체 혼용 경고도 내지 않는다. 고칠 것은 승인 문장으로 되돌리는 것 하나다.
  const voice = humanVoiceChecks(channel, voiceBody, voiceBody === body ? facts : { ...facts, prerequisites: undefined }, locale, { registerChecked: register !== undefined || (approvedApplies && voiceBody === body) })
    // 문장 틀로 주어를 짐작하는 규칙이라 이야기로 쓴 글의 맞는 문장("지난주 식단을 불러와 고쳐 쓸 수 있습니다")도 짚는다. 본인 Claude로 쓴 글은 뜻을 자료와 대조한다. 이용자가 고쳐 넣은 문장은 대조하지 않았으므로 그대로 본다.
    .filter((r) => !(facts.ownWriter && r.rule === "ko_subject_mismatch" && String(r.args?.phrases ?? "").split(" / ").every((phrase) => (facts.checkedBody ?? body).includes(phrase))));
  // Show GN은 승인 문장 뒤에 문단이 이어진다. 문체 혼용은 승인 문장의 문체를 기준으로 본문 전체에서 본다.
  const approvedMixed = (line: string) => humanVoiceChecks(channel, line, { ...facts, prerequisites: undefined }, locale, { registerChecked: false }).some((r) => r.rule === "register_mixed" && !r.ok);
  if (channel === "show_gn" && approvedApplies && voiceBody !== body && showGnLine && !approvedMixed(showGnLine)) {
    const whole = humanVoiceChecks(channel, body, { ...facts, prerequisites: undefined }, locale, { registerChecked: false }).find((r) => r.rule === "register_mixed");
    const at = voice.findIndex((r) => r.rule === "register_mixed");
    if (whole) { if (at >= 0) voice[at] = whole; else voice.push(whole); }
  }
  results.push(...voice);
  // README·홈페이지만으로 쓴 소개는 PR 원문을 쓰지 않았으므로 PR 조건 확인을 붙이지 않는다(readmeOnlyIntroduction).
  const conditionReview = facts.readmeOnly ? undefined : sourceConditionReview(facts.sourceConditionPrs ?? [], locale);
  if (conditionReview) results.push(conditionReview);

  const hits = banned.filter((p) => normalizeForMatch(p).trim() && normalized.includes(normalizeForMatch(p).trim()));
  results.push({ rule: "banned_phrases", ok: hits.length === 0, detail: hits.length ? hits.join(", ") : undefined });

  results.push({ rule: "no_emoji_bullets", ok: !EMOJI_BULLET.test(body) });

  // 프로필의 "글에 쓰지 않을 말". 프롬프트에만 두면 약한 모델이 그대로 쓴다.
  if (facts.avoid?.length) {
    // Repository owners and paths in a required link are not editorial wording.
    const wording = text.replace(/https?:\/\/[^\s<>()\[\]{}]+/gi, "").toLowerCase();
    const used = facts.avoid.filter((w) => w.trim() && wording.includes(w.trim().toLowerCase()));
    results.push({ rule: "avoid_terms", ok: used.length === 0, detail: used.length ? say(`프로필에서 쓰지 않기로 한 말: ${used.join(", ")}`, `Words the profile says to avoid: ${used.join(", ")}`) : undefined });
  }
  // 프로필의 "공개하지 않은 기능". README에 있어도 운영에서 꺼 둔 기능을 홍보하지 않게 한다(도그푸딩 9/25).
  // 적힌 문자열이 그대로 쓰였는지만 본다. 바꿔 말한 표현까지 판별하지는 않는다.
  if (facts.unreleased?.length) {
    const wording = normalizeForMatch(text.replace(/https?:\/\/[^\s<>()\[\]{}]+/gi, ""));
    const used = facts.unreleased.filter((w) => normalizeForMatch(w).trim() && wording.includes(normalizeForMatch(w).trim()));
    results.push({ rule: "unreleased_feature", ok: used.length === 0, detail: used.length ? say(`프로필에서 공개하지 않은 기능으로 표시한 내용: ${used.join(", ")}. 이 기능은 빼 주세요.`, `Marked as not public in the profile: ${used.join(", ")}. Remove this feature from the post.`) : undefined, args: used.length ? { phrases: used.join(", ") } : undefined });
  }
  // 영어(한국어가 아닌) 초안에 남은 한국어 문장. 각도·채널 설명이 한국어면 모델이 본문까지 한국어로 썼다(Tend 실측 2026-11-12).
  // 인용·코드 안의 한국어(예: 제품의 한국어 명령 예시)는 본문 언어가 아니다.
  const target = facts.language?.toLowerCase().split("-")[0];
  if (target && target !== "ko") {
    const korean = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(narration(body))]
      .map((s) => s.segment.trim()).filter((s) => (s.match(/[가-힣]/g) ?? []).length >= 4);
    results.push({ rule: "wrong_language", ok: korean.length === 0, detail: korean.length ? say(`선택한 언어(${facts.language})가 아닌 한국어 문장이 있습니다: ${korean.slice(0, 2).join(" / ")}`, `Sentences are in Korean, not the selected language (${facts.language}): ${korean.slice(0, 2).join(" / ")}`) : undefined, args: korean.length ? { language: facts.language!, sentences: korean.slice(0, 2).join(" / ") } : undefined });
  }
  // 한국어 글에 섞인 일본어 가나(“에ージェント”, 2026-11-29 flash-lite). 본문에 한글이 없어도(링크만) 제목을 본다. 코드·링크 안은 본문 언어가 아니다.
  // 초안 언어를 우선한다. 언어를 모를 때만 본문의 한글로 한국어 글로 본다(일본어 글 안의 한글 코드 예시는 해당하지 않는다).
  const korean = facts.language ? facts.language.toLowerCase().split("-")[0] === "ko" : /[가-힣]/.test(body);
  if (korean) {
    const name = facts.publicName?.trim();
    // 승인 문장을 그대로 지킨 글이면 그 문장은 사람이 고른 것이라 제목과 나머지 본문만 본다.
    // 인용·코드·링크(narration이 빼는 부분)는 본문 언어가 아니다. 검색어 같은 인용 예시는 그대로 둔다.
    const scanned = `${narration(title ?? "")}\n${narration(voiceBody === body ? body : voiceBody)}`.replace(/https?:\/\/\S+/gi, "").replace(/(?<![A-Za-z])'[^'\n]*'/g, "");
    // 토큰마다 한 번만 검사한다(공백 없는 긴 토큰에서 정규식 되돌림이 제곱 시간이 되지 않게).
    const kana = [...new Set(scanned.split(name || "\u0000").join(" ").split(/\s+/).filter((token) => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(token)))];
    results.push({ rule: "foreign_script", ok: kana.length === 0, detail: kana.length ? say(`한국어 글에 일본어 글자가 섞였습니다: ${kana.slice(0, 3).join(", ")}. 한국어로 고쳐 주세요.`, `Japanese characters appear in the Korean post: ${kana.slice(0, 3).join(", ")}. Rewrite them in Korean.`) : undefined, args: kana.length ? { phrases: kana.slice(0, 3).join(", ") } : undefined });
  }
  if (/[가-힣]/.test(body)) {
    const found = TRANSLITERATED.flatMap(([re, en]) => [...text.matchAll(re)].map((m) => `${m[0]} → ${en}`));
    results.push({ rule: "no_transliterated_names", ok: found.length === 0, detail: found.length ? say(`이름은 원래 철자로 씁니다: ${[...new Set(found)].join(", ")}`, `Keep names in their original spelling: ${[...new Set(found)].join(", ")}`) : undefined });
    const mixed = [...text.matchAll(/소셜[\t ]+media\b|마케팅[\t ]+copy\b/gi)].map((m) => m[0]);
    const english = englishSentences(body);
    results.push({ rule: "mixed_language", ok: english.length === 0, detail: english.length ? say(`한국어 글에 영어 문장이 그대로 있습니다: ${english.join(" / ")}`, `An English sentence was left in the Korean post: ${english.join(" / ")}`) : undefined });
    results.push({ rule: "mixed_korean_terms", ok: mixed.length === 0, detail: mixed.length ? say(`한국어 표현으로 고쳐 주세요: ${[...new Set(mixed)].join(", ")} (소셜 미디어·홍보 문구)`, `Use consistent Korean terms: ${[...new Set(mixed)].join(", ")} (소셜 미디어·홍보 문구)`) : undefined });
  }

  if (facts.sourceText !== undefined) {
    const roleClaims = [...text.matchAll(/\b(?:I|we)\s+(?:built|made|developed|released|launched)\b|(?:만들|개발|출시|공개)(?:했습니다|했어요|하였습니다|하였어요|했으며)/gi)].map((m) => m[0]);
    results.push({ rule: "author_role_need_review", ok: roleClaims.length === 0, detail: roleClaims.length ? say(`작성자 역할 확인: ${roleClaims.join(", ")}. 저장소 연결만으로 직접 개발·출시한 역할이 확인되지는 않으니 원문과 작성자의 역할을 확인해 주세요.`, `Review author role: ${roleClaims.join(", ")}. A connected repository does not establish that the poster developed or released the project; review the source and the poster's role.`) : undefined, args: roleClaims.length ? { phrases: roleClaims.join(", ") } : undefined });
  }

  if (facts.sourceText !== undefined) {
    // 제목 다시 짓기: 제목의 수치만 글 본문과 대조한다. 근거 줄은 검색어("Node 22")를 그대로 인용할 수 있다.
    const missing = unsupportedNumbers(facts.purpose === "retitle" ? retitleClaimText(body) : text, facts.sourceText);
    results.push({ rule: "numbers_need_review", ok: missing.length === 0, detail: missing.length ? say(`제공된 근거에서 찾지 못한 수치: ${missing.join(", ")}. 원문과 단위를 확인해 주세요.`, `Numbers not found in the evidence: ${missing.join(", ")}. Check the source and units.`) : undefined, args: missing.length ? { numbers: missing.join(", ") } : undefined });
  }
  if (facts.sourceText !== undefined) {
    const source = normalizeForMatch(facts.sourceText);
    const claims = [...new Set([...normalizeForMatch(text).matchAll(SUPERLATIVE_CLAIMS)].map((m) => m[0]))].filter((c) => !source.includes(c));
    results.push({ rule: "claims_need_review", ok: claims.length === 0, detail: claims.length ? say(`근거에서 찾지 못한 최상급·최초 주장: ${claims.join(", ")}. 원문에 있는 사실로 바꾸거나 빼 주세요.`, `Superlative or "first" claims not found in the evidence: ${claims.join(", ")}. Replace them with sourced facts or remove them.`) : undefined, args: claims.length ? { phrases: claims.join(", ") } : undefined });
  }
  if (facts.sourceText !== undefined) {
    const endorsements = unsupportedEndorsements(text, facts.sourceText);
    results.push({ rule: "endorsement_need_review", ok: endorsements.length === 0, detail: endorsements.length ? say(`근거에 없는 평가·추천 표현: ${endorsements.join(" / ")}. 확인된 기능이나 독자에게 묻는 질문으로 바꿔 주세요.`, `Evaluation or recommendation not found in the evidence: ${endorsements.join(" / ")}. Replace it with a supported capability or a question for the reader.`) : undefined, args: endorsements.length ? { phrases: endorsements.join(" / ") } : undefined });
  }
  const placeholder = /\[(number needed|숫자 확인)\]/i.test(body);
  results.push({ rule: "no_placeholder", ok: !placeholder, detail: placeholder ? say("채우지 못한 숫자가 있습니다", "There is an unfilled number placeholder") : undefined });

  // 저장소 이름 왜곡: 사실의 repo가 owner/name일 때, 같은 name을 다른 owner로 쓴 토큰 (예: ja/settings) 을 잡는다.
  if (facts.repo && facts.repo.includes("/")) {
    const [owner, name] = facts.repo.split("/");
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // 문장 끝 마침표(evil/somun.)와 GitHub 주소 안(github.com/evil/somun)도 잡는다. 이름이 비슷한 다른 저장소(somun-cli)는 건너뛴다.
    const re = new RegExp(`(?:(?<![\\w./-])|(?<=github\\.com/))([\\w.-]+)/${escaped}(?![\\w-]|\\.\\w)`, "gi");
    const wrong = [...text.matchAll(re)].map((m) => m[1]).filter((o) => o.toLowerCase() !== owner.toLowerCase());
    results.push({ rule: "repo_name", ok: wrong.length === 0, detail: wrong.length ? `${wrong[0]}/${name} ≠ ${facts.repo}` : undefined });
  }
  // 지어낸 한계: 사실에 한계가 없는데 "API가 바뀔 수 있다" 류를 쓴 경우.
  if (facts.limitations !== undefined && facts.limitations.length === 0) {
    const source = (facts.sourceText ?? "").toLowerCase();
    const invented = [...body.matchAll(INVENTED_LIMITS)].some((m) => !source.includes(m[0].toLowerCase()));
    results.push({ rule: "no_invented_limit", ok: !invented, detail: invented ? say("제공된 근거에 없는 한계 표현입니다. 원문을 확인해 주세요.", "This limitation is not in the evidence. Check the source.") : undefined });
  }

  // Show GN 첫 소개는 마지막 줄이 받은 링크 하나다(홈페이지, 없으면 저장소). 업데이트 글은 제출 링크 칸을 쓴다.
  if (channel === "show_gn" && facts.purpose === "introduction") {
    // 생성 프롬프트와 같은 값(introductionLink)을 기대한다.
    const expected = introductionLink({ homepage: facts.preferLink, repoUrl: facts.repoUrl, repo: facts.repo });
    const last = (body.trim().split(/\r?\n/).at(-1) ?? "").trim();
    // 경로 끝의 /만 무시한다. 쿼리·조각은 목적지를 바꾸므로 그대로 비교한다.
    const canonical = (value: string) => { try { const url = new URL(value); url.pathname = url.pathname.replace(/\/+$/, "") || "/"; return url.href; } catch { return undefined; } };
    const ok = expected ? !/\s/.test(last) && canonical(last) !== undefined && canonical(last) === canonical(expected) : hasUsableLink(last) && !/\s/.test(last);
    results.push({ rule: "has_link", ok, detail: ok ? undefined : say(`마지막 줄에 링크만 따로 두세요: ${expected || "https://…"}`, `Put the link alone on the last line: ${expected || "https://…"}`) });
  } else if (channel === "x" || channel === "linkedin" || channel === "disquiet" || (channel.startsWith("custom_") && spec.linkPlacement === "body")) {
    results.push({ rule: "has_link", ok: hasUsableLink(body) });
    // 블로그 글을 알리는 글은 바로 그 글로 이어져야 한다. 링크가 있기만 하면 다른 글이나 없는 주소여도 통과했다(2026-12-26 합성 피드).
    const post = blogHost(facts.repo) !== undefined ? introductionLink({ repoUrl: facts.repoUrl?.replace(/&amp;/g, "&"), repo: facts.repo }) : "";
    if (post && hasUsableLink(body)) {
      const ok = someLink(body, (token) => linksToPost(token, post));
      results.push({ rule: "post_link", ok, detail: ok ? undefined : say(`이 글의 주소로 연결해 주세요: ${post}`, `Link to this article: ${post}`) });
    }
  }
  if (spec.linkPlacement === "reply" || spec.linkPlacement === "none") results.push({ rule: "no_body_link", ok: !LINK.test(body), detail: say("이 채널의 링크 위치 설정에 따라 본문에서 URL을 빼 주세요.", "Remove URLs from the body to match this channel’s link placement.") });
  // 홈페이지 값이 주소 하나가 아니면(스킴 없는 도메인 등) Show GN 소개는 위의 마지막 줄 규칙만 본다. 둘이 다른 값을 요구하지 않게 한다.
  const preferred = facts.preferLink && (socialLink ?? facts.preferLink);
  if (preferred && channel !== "blog" && spec.linkPlacement !== "reply" && spec.linkPlacement !== "none" && channel !== "threads" && !(channel === "show_gn" && facts.purpose === "introduction" && introductionLink({ homepage: preferred }) !== preferred.trim())) {
    results.push(preferredLinkCheck(body, preferred, locale));
  }

  // 적은 근거를 문단 수에 맞춰 반복하지 않는다. 훅+링크의 두 문단도 유효하다.
  if (channel === "linkedin") {
    const paragraphs = body.split(/\n\s*\n/).filter((p) => p.trim()).length;
    const ok = paragraphs >= 2 && paragraphs <= 7;
    results.push({ rule: "paragraphs", ok, detail: ok ? undefined : say(`문단 ${paragraphs}개. 근거가 적으면 훅과 링크만으로 2문단이면 충분합니다.`, `${paragraphs} paragraph(s). With limited evidence, a hook and a link in two paragraphs are enough.`) });
  }

  if (channel === "show_hn" || channel === "x" || channel === "disquiet") {
    results.push({ rule: "no_exclamation", ok: !EXCLAMATION.test(text) });
  }

  // 채널 규칙의 필수 구성. Show GN은 절, Show HN 작성자 댓글은 열린 질문으로 끝난다.
  if (channel === "blog" && facts.purpose === "retitle") {
    if (facts.retitle) results.push(...retitleChecks(body, facts.retitle, locale));
  } else if (channel === "blog") {
    const lines = body.split("\n").map((line) => line.trim()).filter(Boolean);
    const outline = lines.length >= 8 && /[?？]$/.test(lines.at(-1) ?? "");
    results.push({ rule: "outline_structure", ok: outline, detail: outline ? undefined : say("개요로 작성해 주세요: 제목 후보 3줄, 사실을 배치할 절 4~6줄, 마지막에 독자에게 물을 실제 질문 1줄. 문단형 본문을 쓰지 말고 각 항목을 줄바꿈해 주세요.", "Write an outline: three title candidates, four to six section lines assigning supplied facts, and an actual reader question on the last line. Put each item on its own line rather than writing the article.") });
  }

  // 첫 소개는 변경 내용 절이 아니라 소개 문단으로 쓴다(showGnIntroduction). 절 요구는 업데이트 글에만 두고, 소개 글에서는 Markdown 절 제목을 잡는다.
  if (channel === "show_gn" && (facts.purpose === "introduction" || facts.ownWriter)) {
    // Markdown 제목과, 업데이트 글의 절 이름만 따로 쓴 줄(굵게·콜론 포함)을 잡는다.
    const label = /^[\t ]*(?:\*\*)?(?:무엇이 달라졌나|무엇인가|무엇|변경 내용|왜 만들었나|왜|한계|기존 도구와 다른 점|기술 결정|what|why|limitations?)(?:\*\*)?[\t ]*[:：]?[\t ]*(?:\*\*)?[\t ]*$/i;
    // 편집 지시가 절 구성을 고를 수 있다(생성 프롬프트도 지시를 우선한다).
    const headings = facts.editorInstruction?.trim() || facts.editorOverride ? [] : body.split(/\r?\n/).filter((line) => /^[\t ]*#{1,6}[\t ]+\S/.test(line) || label.test(line)).map((line) => line.trim());
    results.push({ rule: "sections", ok: headings.length === 0, detail: headings.length ? say(`소개 글에는 절 제목을 쓰지 않고 문단으로 씁니다: ${headings.slice(0, 2).join(", ")}`, `Write the introduction as paragraphs without section headings: ${headings.slice(0, 2).join(", ")}`) : undefined });
    // 링크만 있는 본문은 소개가 아니다. 써 보는 경로 문단은 요구하지 않는다(README에 없을 수 있다).
    const prose = body.replace(/https?:\/\/\S+/gi, "").trim();
    // 마지막 줄 링크는 앞 문단과 빈 줄로 나눈다. 짧은 소개 한 문단 + 링크도 되고, 문단은 4개까지다(편집 지시가 있으면 구성은 지시를 따른다).
    const separated = /\S[\t ]*\r?\n[\t ]*\r?\n[\t ]*https?:\/\/\S+\s*$/i.test(body);
    const blocks = body.trim().split(/\r?\n[\t ]*\r?\n/).filter((p) => p.trim() && !/^https?:\/\/\S+$/i.test(p.trim())).length;
    const instructed = Boolean(facts.editorInstruction?.trim() || facts.editorOverride);
    // 편집 지시가 구성을 정하면 문단 수와 빈 줄은 지시를 따른다(마지막 줄 링크는 has_link가 본다).
    const ok = prose.length > 0 && (instructed || (separated && blocks <= 4));
    results.push({ rule: "paragraphs", ok, detail: ok ? undefined : say(`제품이 하는 일을 설명하는 문단(최대 4개)을 쓰고, 빈 줄 다음 마지막 줄에 링크를 두세요. 지금 문단 ${blocks}개.`, `Write up to four paragraphs about the product, then a blank line and the link on the last line. Now ${blocks} paragraph(s).`) });
  }
  if (channel === "show_gn" && facts.purpose !== "introduction" && !facts.ownWriter) {
    const need: [string, RegExp][] = [...SHOW_GN_SECTIONS, ...(facts.why ? [["왜", /^[\t ]*(?:#{1,6}[\t ]+)?(?:\*\*)?(왜|why)/im] as [string, RegExp]] : []), ...(facts.limitations?.length ? [["한계", /^[\t ]*(?:#{1,6}[\t ]+)?(?:\*\*)?(한계|limitations?)/im] as [string, RegExp]] : [])];
    const missing = need.filter(([, re]) => !re.test(body)).map(([name]) => name);
    results.push({ rule: "sections", ok: missing.length === 0, detail: missing.length ? say(`빠진 절: ${missing.join(", ")}`, `Missing sections: ${missing.join(", ")}`) : undefined });
  }
  if (channel === "show_hn") {
    results.push({ rule: "open_question", ok: /\?/.test(body), detail: say("작성자 댓글을 열린 질문 하나로 끝내 주세요.", "End the author comment with one open question.") });
  }

  if (channel === "threads") {
    const closing = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(body)].at(-1)?.segment.trim() ?? "";
    const opinion = /어떻게\s*생각(?:하|해)|\bwhat\s+do\s+you\s+think\b/i.test(closing);
    const trial = /(?:써|사용해)\s*보(?:셨|신)|사용(?:해|한)\s*적|\b(?:have|did)\s+you\s+(?:ever\s+)?(?:tried|used|try|use)\b/i.test(closing);
    const specific = /어떤|어떻게|언제|어디|무엇|얼마나|\b(?:which|how|when|where|what)\b/i.test(closing);
    // 사용 여부·일반 감상만 묻는 끝맺음은 작업 흐름을 묻도록 제안한다. 모든 질문의 의미를 판별하지는 않는다.
    const vague = /[?？]["'”’]*$/.test(closing) && (opinion || (trial && !specific));
    results.push({ rule: "question_specificity", ok: !vague, detail: vague ? say("제품 사용 여부나 일반 감상 대신, 어떤 입력·채널을 쓰거나 어떻게 검토하는지 구체적인 작업 흐름을 물어 주세요.", "Ask about a concrete workflow, such as inputs, channels or review steps, instead of a generic product-trial or opinion question.") : undefined });
  }

  if (facts.purpose === "introduction" && (channel === "x" || channel === "threads") && !requestsQuestion(facts.editorInstruction)) {
    // 반복적인 습관 질문의 알려진 표현만 검사한다. 모든 질문의 의미나 소개 품질을 인증하지 않는다.
    const closing = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(body)].at(-1)?.segment.trim() ?? "";
    const habit = /[?？]["'”’]*$/.test(closing) && /평소|보통|주로|어떤\s*(?:방식|방법)|\b(?:usually|normally|typically)\b|\bhow\s+do\s+you\b/i.test(closing);
    results.push({ rule: "introduction_habit_question", ok: !habit, detail: habit ? say("소개 끝의 일반적인 습관 질문을 삭제하세요. 근거가 있는 사용 흐름을 더하거나 간결하게 끝내세요.", "Remove the generic habit question. Add a supported workflow detail or finish concisely.") : undefined });
  }

  if (spec.maxSentences !== undefined) {
    // URL의 마침표나 버전·소수점은 문장 경계가 아니다. 표준 문장 분절로 본문만 센다.
    const text = body.replace(/https?:\/\/\S+/g, "").trim();
    const count = [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)].filter((s) => s.segment.trim()).length;
    results.push({ rule: "sentence_count", ok: count <= spec.maxSentences, detail: say(`본문 ${count}문장 / 최대 ${spec.maxSentences}문장. 마지막 질문도 포함해 줄여 주세요.`, `Body: ${count} sentences / maximum ${spec.maxSentences}. Include the closing question in this limit.`) });
  }

  if (spec.maxChars !== null) {
    const len = postLength(channel, body);
    results.push({ rule: "length", ok: len <= spec.maxChars, detail: `${len}/${spec.maxChars}` });
  }
  // GeekNews Show 게시판이 제목 앞에 "Show GN:"을 붙인다. 입력 제목은 "<이름> - <설명>"이다(58번 기준).
  if (channel === "show_gn" && title?.trim()) {
    const value = title.trim();
    // 줄바꿈이 든 제목은 한 줄 제목 칸에 그대로 들어가지 않는다.
    const prefixed = /^show\s*gn\s*[:：]/i.test(value) || /[\r\n]/.test(value);
    const name = facts.publicName?.trim();
    // 이름을 모르면(예전 owner/repo 프로필, RSS의 blog:<host> 같은 내부 id) "<이름> - <설명>" 모양만 본다.
    const shaped = name && !/^[a-z]+:/i.test(name) ? normalizeForMatch(value).startsWith(`${normalizeForMatch(name)} - `) : /^\S[^]*? - \S/.test(normalizeForMatch(value));
    results.push({ rule: "title_format", ok: !prefixed && shaped, detail: !prefixed && shaped ? undefined : say(`제목은 “${name ?? "<이름>"} - <하는 일>” 형식으로, 앞에 Show GN:을 붙이지 말고 써 주세요(게시판이 붙입니다).`, `Write the title as “${name ?? "<name>"} - <what it does>” without a “Show GN:” prefix; the board adds it.`) });
  }
  // 제목 다시 짓기는 후보를 본문에 줄로 쓰고 제목 칸은 비워 둔다.
  if (spec.hasTitle && spec.titleMaxChars && facts.purpose !== "retitle") {
    const len = [...(title ?? "")].length;
    results.push({ rule: "title_length", ok: len > 0 && len <= spec.titleMaxChars, detail: `${len}/${spec.titleMaxChars}` });
  }
  if (channel === "show_hn" || channel === "show_gn" || channel === "disquiet") {
    // 부탁하는 끝맺음(눌러 주세요, 부탁)이 있을 때만 추천 요청이다. 제품의 '추천' 기능을 눌러 쓰는 설명은 요청이 아니다.
    const asksVotes = /\b(?:up-?votes?|vote (?:for|on|it|this|us)|please vote|give (?:it|us|the repo) a star|star (?:it|this|the repo))\b|(?:추천|좋아요|업보트|투표)\s?(?:좀|한\s?번|버튼(?:을|를)?|표(?:를)?|을|를|해)?\s?(?:좀\s?)?(?:눌러\s?(?:주세요|주시면|주십시오|줘)|부탁|주세요)/i.test(normalizeForMatch(text));
    results.push({ rule: "no_vote_request", ok: !asksVotes });
  }
  return results;
}

/**
 * 한국어 글 안에 번역하지 않고 남은 영어 문장. 이름 나열("Claude Code, Codex, Gemini CLI")이나 명령은 문장이 아니므로,
 * 한글이 없고 영어 낱말이 다섯 개 이상이며 기능어(the, is, may…)가 있는 문장만 본다.
 */
export function englishSentences(body: string): string[] {
  return body.split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/https?:\/\/\S+/g, "").trim())
    .filter((s) => s && !/[가-힣]/.test(s) && !/[`$]/.test(s) && !/^#/.test(s))
    .filter((s) => (s.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length >= 5 && /\b(?:the|is|are|was|may|will|can|to|of|with|for|it|this|that|still|before|now)\b/i.test(s));
}

export function lintPassed(results: LintResult[]): boolean {
  return results.every((r) => r.ok);
}

/**
 * 초안에 쓰인 숫자 토큰. 버전(v1.2.0, 0.x), 횟수(61), 퍼센트(40%), 천 단위(4,102)를 하나의 토큰으로 본다.
 * 언어 간 비교용이라 단위 단어는 뺀다.
 */
export function numberTokens(input: string): string[] {
  const text = input.normalize("NFKC");
  const out = new Set<string>();
  // 문장 끝 마침표·쉼표(40 bugs., before 1.0.)는 수에 붙은 것이 아니다. 예전에는 이런 수를 아예 읽지 않아 문장 끝 수치가 검사를 빠져나갔다.
  for (const m of text.matchAll(/(?<![\w.])v?\d+(?:[.,]\d+)*(?:\.x)?%?(?!\w|[.,]\w)/gi)) {
    const rest = text.slice((m.index ?? 0) + m[0].length);
    // 배수(3x, 3×, 3배)의 숫자는 아래에서 배수 토큰으로만 센다.
    if (MULTIPLIER_SUFFIX.test(rest)) continue;
    const raw = m[0].toLowerCase();
    // 천 단위 쉼표(4,102)만 붙여 읽는다. 1,5나 1,2,3은 하나의 큰 수가 아니다.
    const parts = /^v?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?$/.test(raw) ? [raw.replace(/,/g, "")] : raw.split(",");
    const last = parts.length - 1;
    parts.forEach((part, i) => {
      // 크기 단어(1k, 1 million, 1만)는 값으로 바꾸고, 시간·용량 단위(2s, 800MB)는 붙여 둔다. 단위가 다르면 다른 주장이다.
      const unit = i === last ? unitAfter(rest) : undefined;
      if (unit?.scale && /^\d+(?:\.\d+)?$/.test(part)) { out.add(String(Math.round(Number(part) * unit.scale * 1000) / 1000)); return; }
      if (/^\d{1,2}$/.test(part) && Number(part) <= 1) return; // 0, 1 은 문장 안 조사·순서일 때가 많다
      out.add(unit?.suffix && /^\d+(?:\.\d+)?$/.test(part) ? `${part}${unit.suffix}` : part);
    });
  }
  // 배수는 별도 토큰으로 본다. 원문에 없는 "3배 빨라짐"을 잡기 위해.
  for (const m of text.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)(?=[xX×](?![\w-])|\s?times\b|\s?배(?![포치열경송달너터정우려]))/g)) out.add(`${m[1]}x`);
  for (const [re, token] of MULTIPLIER_WORDS) if (re.test(text)) out.add(token);
  return [...out];
}

/**
 * 한국어 단위 뒤에 띄어쓰기 없이 올 수 있는 말: 조사(초로, 분까지, 시간보다), 서술격(초였습니다, 분입니다, 시간이라), 접미사(분간, 시간짜리).
 * 다른 낱말의 앞 글자(분기, 분야, 초기, 천장)를 단위로 읽지 않도록 목록에 있는 것만 받는다.
 * 원문의 "40초였습니다"를 단위 없는 40으로 읽어 초안의 "40초로"를 근거 없는 수치로 표시했다(2026-12-26 실제 모델 시험).
 */
const KO_TAIL = "(?:으?로|에서?|까지|부터|보다|마다|만에?|은|는|이|가|을|를|도|의|씩|와|과|나|간|쯤|정도|이상|이하|미만|이내|동안|이면|면|이고|이며|이나|이라|라|안에)(?:은|는|도|만|의|로|에)?(?![가-힣])|(?:짜리|이었|였|입니|이에요|예요|이던|이었던)";
/** 크기 단어 뒤에는 세는 말이 바로 붙는다(3만명, 2천개). */
const KO_UNIT = new RegExp(`^\\s?(?:(밀리초|초|분|시간|천|만|억)(?=$|[^가-힣]|${KO_TAIL})|(천|만|억)(?=(?:명|개|건|번|회|원|줄|자|곳|여)(?![가-힣]{3})))`);

/** 수 바로 뒤의 단위. prose()가 "800ms"를 "800 ms"로 떼어 두므로 공백 하나를 허용한다. 한국어 단위는 조사가 붙어도 읽는다(2초로). */
function unitAfter(rest: string): { suffix?: string; scale?: number } | undefined {
  const en = /^\s?(milliseconds?|ms|secs?|seconds?|s|mins?|minutes?|hrs?|hours?|h|ki?b|mi?b|gi?b|tb|k|thousand|million|billion)(?![a-z])/i.exec(rest);
  const ko = KO_UNIT.exec(rest);
  const word = (en?.[1] ?? ko?.[1] ?? ko?.[2])?.toLowerCase();
  if (!word) return undefined;
  const scale: Record<string, number> = { k: 1e3, thousand: 1e3, 천: 1e3, 만: 1e4, million: 1e6, 억: 1e8, billion: 1e9 };
  if (scale[word]) return { scale: scale[word] };
  if (/^(?:ms|milliseconds?|밀리초)$/.test(word)) return { suffix: "ms" };
  if (/^(?:s|secs?|seconds?|초)$/.test(word)) return { suffix: "s" };
  if (/^(?:mins?|minutes?|분)$/.test(word)) return { suffix: "min" };
  if (/^(?:h|hrs?|hours?|시간)$/.test(word)) return { suffix: "h" };
  return { suffix: word.replace("i", "") };
}

/**
 * 숫자 바로 뒤(띄어쓰기 없이)의 배수 표시. 소문자 x·× 뒤에 영숫자나 하이픈이 오면 배수가 아니다(1920x1080, 0x1F, 3 X-ray).
 * "배" 뒤에 포·치·열처럼 다른 낱말이 이어지면 배수가 아니다(배포, 배치, 배열).
 */
const MULTIPLIER_SUFFIX = /^(?:[xX×](?![\w-])|\s?times\b|\s?배(?![포치열경송달너터정우려]))/;

/** 숫자 없이 쓰는 배수 표현. 원문에 같은 배수가 없으면 지어낸 주장이다. 합성어(twice-weekly, 스물두 배)는 배수로 보지 않는다. */
const MULTIPLIER_WORDS: [RegExp, string][] = [
  [/\b(?:twice|two-?fold)\b(?!-)/i, "2x"],
  [/\b(?:tripled|three-?fold)\b(?!-)/i, "3x"],
  [/(?<![가-힣])두\s?배(?![포치열경송달너터정우려])/, "2x"], [/(?<![가-힣])세\s?배(?![포치열경송달너터정우려])/, "3x"],
  [/(?<![가-힣])네\s?배(?![포치열경송달너터정우려])/, "4x"], [/(?<![가-힣])다섯\s?배(?![포치열경송달너터정우려])/, "5x"],
  [/(?<![가-힣])열\s?배(?![포치열경송달너터정우려])/, "10x"],
  [/\b(?:doubled|two times)\b(?!-)/i, "2x"], [/\bthree times\b/i, "3x"],
  [/\b(?:quadrupled|four-?fold|four times)\b(?!-)/i, "4x"], [/\bfive times\b/i, "5x"],
  [/\b(?:ten-?fold|ten times|an? order of magnitude)\b(?!-)/i, "10x"], [/\borders of magnitude\b/i, "100x"],
  [/\b(?:halved|cut (?:it )?in half|by half)\b/i, "0.5x"], [/절반|반으로\s?(?:줄|단축|감소)/, "0.5x"],
  [/(?<![가-힣])백\s?배(?![포치열경송달너터정우려])/, "100x"],
  // 막연한 크기. 원문에 같은 말이 없으면 지어낸 규모다.
  [/몇\s?배|수십\s?배|수백\s?배/, "N배"],
  [/\ba (?:million|billion)\b/i, "a million+"], [/(?<![가-힣\d]\s?)천\s?(?:명|개|건)/, "1000"],
  [/#\s?1\b|\bnumber one\b/i, "#1"], [/\b(?:zero|0) (?:dependencies|deps|bugs|config(?:uration)?)\b/i, "0"],
  [/\bhundreds of\b/i, "hundreds"], [/\bthousands of\b/i, "thousands"], [/\bdozens of\b/i, "dozens"], [/\bmillions of\b/i, "millions"],
  [/(?<![가-힣])수백(?=\s?[개명건곳줄번만%]|\s(?!배))/, "수백"], [/(?<![가-힣])수천(?=\s?[개명건곳줄번만%]|\s(?!배))/, "수천"], [/(?<![가-힣])수십(?=\s?[개명건곳줄번만%]|\s(?!배))/, "수십"],
];

/**
 * 같은 채널의 최신 초안들(언어별)에서 숫자 집합이 다르면 알린다. EN에 "61 releases"가 있는데 KO에 없으면 잡힌다.
 * 버림·이전 판은 제외. 언어가 하나면 비교하지 않는다.
 */
export function crossLangNumberDiff(drafts: { channel: string; lang: string; version: number; status: string; title?: string; body: string }[]): { channel: Channel; langs: string[]; onlyIn: { lang: string; numbers: string[] }[] }[] {
  const latest = new Map<string, typeof drafts[number]>();
  for (const d of drafts) {
    if (d.status === "dropped") continue;
    const k = `${d.channel}:${d.lang}`;
    const cur = latest.get(k);
    if (!cur || d.version > cur.version) latest.set(k, d);
  }
  const byChannel = new Map<string, typeof drafts>();
  for (const d of latest.values()) byChannel.set(d.channel, [...(byChannel.get(d.channel) ?? []), d]);
  const out: { channel: Channel; langs: string[]; onlyIn: { lang: string; numbers: string[] }[] }[] = [];
  for (const [channel, ds] of byChannel) {
    if (ds.length < 2) continue;
    const sets = ds.map((d) => ({ lang: d.lang, nums: new Set(numberTokens(`${d.title ?? ""}\n${d.body}`)) }));
    const onlyIn = sets.map((s) => ({ lang: s.lang, numbers: [...s.nums].filter((n) => sets.some((o) => o !== s && !o.nums.has(n))) })).filter((x) => x.numbers.length);
    if (onlyIn.length) out.push({ channel: channel as Channel, langs: ds.map((d) => d.lang), onlyIn });
  }
  return out;
}
