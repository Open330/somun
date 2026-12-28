/**
 * 채널 = 플랫폼. 언어는 채널의 설정이다 (채널마다 여러 언어, 코드는 자유).
 * 초안은 (channel, lang) 쌍으로 만들어진다. Show HN처럼 언어가 고정된 채널도 있다.
 */
export type BuiltinChannel = "x" | "threads" | "linkedin" | "show_hn" | "show_gn" | "disquiet" | "blog";
export type Channel = BuiltinChannel | `custom_${string}`;
export type ChannelIdentity = { audience: string; purpose: string; tone: string; structure: string };

export type ChannelSpec = {
  id: Channel;
  label: string;
  identity?: ChannelIdentity;
  /** 고정 언어가 있으면 그 언어만. 없으면 사용자가 고른다. */
  fixedLang?: string;
  defaultLangs: string[];
  maxChars: number | null;
  /** 마침표·물음표 등으로 끝나는 본문의 최대 문장 수. 미설정이면 제한하지 않는다. */
  maxSentences?: number;
  hasTitle: boolean;
  titleMaxChars?: number;
  /** 언어와 무관한 형식 규칙 (LLM에 그대로 전달) */
  rules: string;
  mediaHint: string;
  composeUrl: string;
  linkPlacement?: "body" | "reply" | "none";
  /** 복사한 뒤 올리기 전에 확인할 것 */
  runbook: string[];
};

export const CHANNELS: Record<BuiltinChannel, ChannelSpec> = {
  x: {
    id: "x", label: "X", defaultLangs: ["en", "ko"], maxChars: 280, hasTitle: false,
    rules: "Default to ONE short factual sentence followed by the supplied link: name the project and what a reader can do. Use a second sentence only for a prerequisite or workflow step essential to understanding that SAME task. Keep a required threshold, flag or last-attempt condition attached to its operation. Do not append a separate disclaimer, a limitation about a different task, test counts, storage limits or another feature. No fixed paragraph count. Use first-person experience only if Facts explicitly describes the author having that experience. No hashtags, no emoji, no exclamation marks, no 'excited', no 'introducing'.",
    mediaHint: "터미널 GIF 또는 실제 출력 스크린샷 1장 (홈 경로·내부 브랜치명 가리기)",
    composeUrl: "https://x.com/compose/post",
    runbook: ["영어 글은 화~목 미국 동부 오전 9~11시(한국 22~24시), 한국어 글은 평일 오전 8~9시나 저녁 21~22시", "이미지 1장: 터미널 GIF 또는 실제 출력 스크린샷 (홈 경로·내부 브랜치명 가리기)", "링크는 본문 마지막 줄에", "올린 뒤 첫 답글로 저장소 링크나 데모를 한 번 더"],
  },
  threads: {
    id: "threads", label: "Threads", defaultLangs: ["ko"], maxChars: 500, maxSentences: 2, hasTitle: false,
    rules: "One or two sentences, conversational. Start with ONE concrete task or change, using an everyday action rather than a feature inventory. A second sentence may add an essential prerequisite or workflow step, or ask one specific question about that SAME task. Do not repeat a threshold or exception in different words. Do not append another change, an unrelated disclaimer or catalog metadata. A question is optional: omit it when it would only ask about general habits or repeat the opening. Do not invent an opinion or experience to sound conversational. No link in the body (it goes in the first reply).",
    mediaHint: "선택. 스크린샷 1장이면 충분",
    composeUrl: "https://www.threads.net/",
    runbook: ["링크는 본문이 아니라 첫 댓글에", "올린 뒤 30~60분은 답글에 바로 반응 (초기 반응이 노출을 결정)"],
  },
  linkedin: {
    id: "linkedin", label: "LinkedIn", defaultLangs: ["ko"], maxChars: 3000, hasTitle: false,
    rules: "First line is the concrete task or change in one sentence, under 40 characters so it ends above the fold. Use 2-5 short paragraphs including the link paragraph; one factual sentence per paragraph is enough. Add supporting details, a before/after, or a lesson only when Facts supplies them. When only one fact is supplied, the hook plus link is enough: never restate the hook to fill paragraphs. No emoji bullets. Hashtags only on the last line, at most 3. No 'excited to share' phrasing.",
    mediaHint: "실제 데이터가 보이는 스크린샷 1장 (대시보드, 터미널 출력, 전후 비교)",
    composeUrl: "https://www.linkedin.com/feed/?shareActive=true",
    runbook: ["화~목 오전 7~9시가 도달이 가장 좋음. 주말은 피함", "첫 줄이 접힘선 위에서 끝나는지 확인 (40자)", "실제 데이터가 보이는 스크린샷 1장", "해시태그는 마지막 줄 최대 3개"],
  },
  show_hn: {
    id: "show_hn", label: "Show HN", fixedLang: "en", defaultLangs: ["en"], maxChars: 2000, hasTitle: true, titleMaxChars: 80,
    rules: "Title: 'Show HN: <Name> – <plain one-line description>', no adjectives, no hype, under 80 chars. Body is a suggested first comment. Open with the concrete change. Describe the problem and affected audience only if Facts explicitly supplies them. Explain what it does using Facts. Include a mechanism or architecture paragraph only when Facts explicitly describes that mechanism; release bullet points do not establish an architecture. Omit this paragraph otherwise. Discuss only design choices explicitly supported by Facts; do not infer motivations or new consequences. Add a 'Limitations:' paragraph only for supplied constraints that affect trying or using the capability described in this post. Do not append unrelated retry, accounting or implementation caveats just because they appear in Facts. Omit the paragraph when no relevant limitation is supplied. Last paragraph: one genuine open question about the described task for the reader. Never ask for upvotes. No emoji. No exclamation marks.",
    mediaHint: "링크는 GitHub 저장소. README 상단에 데모 GIF가 있어야 함",
    composeUrl: "https://news.ycombinator.com/submit",
    runbook: ["화~목 미국 동부 오전 8~10시 (한국 저녁 21~23시), 또는 일요일 저녁", "제출 링크는 GitHub 저장소. README 상단에 데모 GIF가 있어야 함", "제출 직후 위 본문을 첫 댓글로", "48시간 동안 2시간 안에 모든 댓글에 답. 방어적이지 않게", "어디에도 투표 요청 금지. 삭제 후 재등록 금지"],
  },
  show_gn: {
    id: "show_gn", label: "Show GN", fixedLang: "ko", defaultLangs: ["ko"], maxChars: 3000, hasTitle: true, titleMaxChars: 80,
    rules: "Title: '<이름> - <한 줄 설명>' without a 'Show GN:' prefix (the Show board adds it). Use one concise Korean section about the main change, with its heading on its own line (plain text or Markdown): 무엇이 달라졌나 or 변경 내용. Do not repeat the same fact under both headings or append the full release list unless the Editor instruction requests it. Add 왜 / 기존 도구와 다른 점 / 기술 결정 / 한계 only when Facts explicitly supports that section; the profile's 'why it exists' supports a 왜 section. Do not present a release change as a comparison with other tools. Facts only, no marketing words. Include a runnable command only if Facts supplies that exact command. Omit unsupported sections. Never ask for votes or comments.",
    mediaHint: "링크는 GitHub 저장소 또는 데모 페이지",
    composeUrl: "https://news.hada.io/new",
    runbook: ["평일 오전 9~11시 등록이 첫 화면에 오래 남음", "사실만, 마케팅 어휘 없이 (GeekNews 가이드)", "지인에게 추천·댓글 부탁 금지", "버전마다 재등록 금지. 큰 변화가 있을 때만"],
  },
  // 디스콰이엇: 한국 IT 메이커 커뮤니티. 본인이 만든 제품만 등록할 수 있고, 등록한 제품에 연결한 글만 메인 피드에 뜬다(검토 후 승인).
  // 근거: ~/reading/monetize/launch/communities.md(https://disquiet.io/announcement 공식 확인). 글자 수·제목 한도는 공식 문서에서 확인하지 못해 보수적으로 잡았다.
  disquiet: {
    id: "disquiet", label: "디스콰이엇", fixedLang: "ko", defaultLangs: ["ko"], maxChars: 2000, hasTitle: true, titleMaxChars: 60,
    rules: "A Korean maker-community post about a product (the poster attaches it to the product in the site's own composer, not with a body link). Title: what the product does for the reader in plain words, no hype. Body: 2-4 short paragraphs. If Facts establish that the author made the product, say so plainly in the first sentence; otherwise describe the product neutrally and never claim authorship. Then what it does, for whom only if Facts supplies the audience, and how to try it. Mention price, platform limits or what is not yet verified only when Facts supplies them. End with the supplied link (the homepage when one is supplied) and, optionally, one specific question about using the product. Use one Korean register throughout (해요체 or 합니다체). No hashtags, no emoji, no exclamation marks, never ask for upvotes or comments.",
    mediaHint: "제품 화면 스크린샷 1~2장 (실제로 쓰는 장면)",
    composeUrl: "https://disquiet.io/",
    runbook: ["제품을 먼저 등록하고, 이 글을 그 제품에 연결해 올림 (연결하지 않은 글은 메인 피드에 뜨지 않음)", "본인이 만든 제품만 등록할 수 있음", "작성 → 검토 요청 → 승인 뒤에 보임", "같은 문구를 다른 곳에 동시에 붙이지 않음"],
  },
  blog: {
    id: "blog", label: "블로그 개요", defaultLangs: ["ko"], maxChars: 2000, hasTitle: true, titleMaxChars: 60,
    rules: "Do not write the article. Outline only: 3 title candidates, each under 30 characters and describing a concrete task or change. Put each title on a separate line. Do not add numeric claims or title character counts to make titles concrete. Then write 4-6 short sections, each on its own line stating which supplied facts belong there, and a final line with an actual question to ask the reader, ending with a question mark.",
    mediaHint: "",
    composeUrl: "",
    runbook: ["개요를 블로그 저장소의 초안으로 옮겨 본문을 씀", "발행 후 URL을 등록하면 다른 채널에 재배포 후보가 됨"],
  },
};

/**
 * 본문을 채운 작성 화면 주소. X·Threads는 공개된 작성 의도(intent) 주소를 받는다. 다른 채널은 빈 작성 화면으로 연다.
 * 게시는 사람이 그 화면에서 직접 한다. 열었다고 게시한 것은 아니다.
 */
export function composeLink(spec: Pick<ChannelSpec, "id" | "composeUrl">, text?: string): string {
  const body = text?.trim();
  if (!body) return spec.composeUrl;
  if (spec.id === "x") return `https://x.com/intent/post?text=${encodeURIComponent(body)}`;
  if (spec.id === "threads") return `https://www.threads.net/intent/post?text=${encodeURIComponent(body)}`;
  return spec.composeUrl;
}

/** 게시판이 스스로 붙이는 접두어("Show GN:")를 뺀 입력 제목. 모델이 접두어를 넣어도 입력 칸에 두 번 들어가지 않게 한다. */
export function submittedTitle(channel: Channel, title: string): string {
  const value = title.trim();
  return channel === "show_gn" ? value.replace(/^(?:show\s*gn\s*[:：]\s*)+/i, "") : value;
}

export const ALL_CHANNELS = Object.keys(CHANNELS) as BuiltinChannel[];

/** 기본 채널의 편집 정체성. 플랫폼의 자동 게시 규칙이 아닌 초안 프리셋이다. */
export const CHANNEL_IDENTITIES: Record<BuiltinChannel, ChannelIdentity> = {
  x: { audience: "빠르게 훑어보는 사용자와 개발자", purpose: "한 가지 변화와 실제로 할 수 있는 일을 짧게 알리기", tone: "직접적이고 간결한 평서문", structure: "독자가 할 수 있는 변화 한 문장 → 필요할 때만 같은 과업의 설명 한 문장 → 링크" },
  threads: { audience: "경험과 관점에 반응하는 대화 상대", purpose: "구체적인 변화나 관점을 편하게 나누기", tone: "편안한 대화체, 한국어는 해요체. 과장 없이", structure: "한두 문장으로 변화 또는 관점. 질문은 같은 과업에 관해 물을 내용이 있을 때만. 링크는 첫 답글" },
  linkedin: { audience: "직무와 업무 맥락을 중시하는 동료", purpose: "업무에서 달라진 점과 근거 있는 경험 공유", tone: "차분하고 구체적인 업무 설명", structure: "짧은 훅 → 사실과 업무 맥락 → 근거 있는 시사점 → 링크" },
  show_hn: { audience: "직접 써 보고 기술적 선택을 논의하는 개발자", purpose: "실행 가능한 제품과 구현 내용을 소개", tone: "사실 중심, 기술적이고 솔직하게", structure: "제목 + 첫 댓글: 기능 → 근거 있는 동작/설계 → 한계 → 열린 질문" },
  show_gn: { audience: "기술 뉴스와 직접 쓸 도구를 찾는 한국어 독자", purpose: "핵심 기능이나 변화를 사실 중심으로 설명", tone: "간결한 한국어, 홍보 어휘 없이", structure: "제목 → 무엇인가/변경 내용 → 근거 있는 한계. 댓글/추천 요청 없이" },
  disquiet: { audience: "직접 만들고 써 보는 한국어 메이커·1인 창업자", purpose: "제품이 무엇을 해 주는지 사실 중심으로 소개", tone: "담백한 한국어, 한 가지 높임말로 통일, 홍보 어휘 없이", structure: "제목 → 제품이 하는 일 한 문장(만든 사람이라는 근거가 있을 때만 그렇게 밝힘) → 써 보는 방법 → 근거 있는 조건 → 링크(선택: 사용에 관한 질문 하나)" },
  blog: { audience: "배경과 과정을 자세히 이해하려는 독자", purpose: "근거를 배치한 긴 글의 개요 준비", tone: "설명 중심의 차분한 문장", structure: "제목 후보 3개 → 4~6개 절과 넣을 근거 → 실제 독자 질문" },
};

/** 사용자 프리셋은 계정 설정에 저장한다. 기본 채널을 수정하거나 전역 레지스트리에 추가하지 않는다. */
export type CustomChannel = ChannelSpec & { id: `custom_${string}`; identity: ChannelIdentity };
export function channelSpec(channel: Channel, customChannels: readonly CustomChannel[] = []): ChannelSpec {
  const base = CHANNELS[channel as BuiltinChannel];
  if (base) return { ...base, linkPlacement: channel === "threads" ? "reply" : "body", identity: CHANNEL_IDENTITIES[channel as BuiltinChannel] };
  const custom = customChannels.find((c) => c.id === channel);
  if (custom) return custom;
  // 비활성화된 과거 초안은 이름 없이도 읽을 수 있다. API에서 새 요청은 등록된 채널만 허용한다.
  return { id: channel, label: channel, defaultLangs: ["ko"], maxChars: null, hasTitle: false, rules: "Facts only.", mediaHint: "", composeUrl: "", runbook: [] };
}
/** X limits count Korean/CJK twice and every parsed URL as 23, rather than raw text length. */
export function lengthInstruction(spec: Pick<ChannelSpec, "id" | "maxChars">): string {
  if (spec.maxChars === null) return "";
  return spec.id === "x"
    ? `Maximum ${spec.maxChars} X weighted characters in the body: Korean/CJK characters count as 2, ASCII as 1, and each URL as 23. With one link this leaves about ${Math.max(0, Math.floor((spec.maxChars - 23) / 2))} CJK characters for the text. Aim at least 20 characters under the limit. Fewer sentences are allowed to fit this budget; remove optional details first.`
    : `Maximum ${spec.maxChars} characters.`;
}

/** 독자·말투·구성을 한국어로 적어 두면 영어를 골라도 한국어 글이 나온다(2026-12-28 합성 자료 첫 소개 20번 중 16번). */
const LINKEDIN_IDENTITY_EN: ChannelIdentity = { audience: "colleagues who care about the job and its working context", purpose: "share what changed in the work and experience that the facts support", tone: "calm, specific description of the work", structure: "short hook → facts and their working context → a takeaway the facts support → link" };
/** 업무 맥락과 시사점을 늘 요구하면 사실이 하나뿐인 변경에 없는 목적이나 쓰임을 채워 넣는다(2026-12-28 합성 자료 30번 중 4번). */
const LINKEDIN_UPDATE = {
  ko: "첫 문단: 프로젝트 이름과 바뀐 점을 담아 서술어로 끝나는 완전한 한 문장('기능 추가' 같은 제목으로 쓰지 않음) → 빈 줄 → Facts가 바로 이 변경에 대해 적은 전후 차이, 이유, 조건을 짧은 문단으로. 그런 사실이 없으면 이 문단은 생략 → 빈 줄 → 링크만 있는 마지막 문단. 제품 소개, 이 변경과 상관없는 한계, 쓰임이나 효과는 덧붙이지 않음",
  en: "First paragraph: one complete sentence with the project name and what changed (not a heading such as 'New export feature') → blank line → a short paragraph with the before/after, reason or condition that Facts gives for this very change; omit this paragraph when Facts gives none → blank line → a last paragraph with only the link. Do not add a product introduction, a limitation unrelated to this change, or a use or benefit",
};

/** 소개는 변경 알림보다 맥락이 필요하다. 플랫폼 글자 수·링크 위치와 커스텀 프리셋은 보존한다. */
export function draftChannelSpec(spec: ChannelSpec, purpose?: "introduction" | "update" | "retitle" | null, lang = "ko"): ChannelSpec {
  if (purpose === "introduction" && spec.id === "show_gn") return showGnIntroduction(spec);
  if (spec.id === "linkedin" && spec.identity) {
    const ko = lang.toLowerCase().split("-")[0] === "ko";
    const identity = ko ? spec.identity : LINKEDIN_IDENTITY_EN;
    return ko && purpose !== "update" ? spec : { ...spec, identity: purpose === "update" ? { ...identity, structure: ko ? LINKEDIN_UPDATE.ko : LINKEDIN_UPDATE.en } : identity };
  }
  if (purpose !== "introduction" || (spec.id !== "threads" && spec.id !== "x")) return spec;
  const threads = spec.id === "threads";
  const maxSentences = threads
    ? spec.maxSentences !== undefined && spec.maxSentences !== CHANNELS.threads.maxSentences ? Math.min(spec.maxSentences, 6) : 6
    : spec.maxSentences;
  const sentenceGuide = maxSentences !== undefined && maxSentences < (threads ? 4 : 3) ? `up to ${maxSentences} short sentences` : threads
    ? "4-5 short sentences in 2-3 short paragraphs when supported facts are available"
    : "as few short sentences as needed within the configured character limit, with a supplied link";
  return {
    ...spec,
    maxSentences,
    rules: `Introduce the project in ${sentenceGuide}. Say what the product does for the reader with the product name as the subject, then at most one distinct action or visible result. Each sentence adds source-backed information; use fewer sentences when evidence is sparse. Do not include installation requirements, supported OS or versions, hardware or pricing; the link covers them. Do not invite the reader to try or use it, list commands, or label it with a category. Do not invent the author's experience, ownership, motivation, comparisons or outcomes. No hashtags, emoji or exclamation marks. ${spec.linkPlacement === "reply" || spec.linkPlacement === "none" ? "No URLs in the body." : "Use a supplied link in the body."}`,
    identity: spec.identity ? {
      ...spec.identity,
      purpose: "처음 보는 독자가 사용 상황과 핵심 기능을 이해할 수 있게 프로젝트 소개",
      structure: threads ? "독자의 상황(선택) → 제품 이름이 주어인 문장으로 하는 일과 보이는 결과. 짧은 문단. 링크는 첫 답글" : "독자의 상황(선택) → 제품 이름이 주어인 문장으로 하는 일과 보이는 결과 → 링크. 글자 수 안에서",
    } : undefined,
  };
}

/**
 * Show GN 첫 소개: 변경 내용 절이 아니라 처음 보는 독자를 위한 소개다(58번 기준, 2026-11-29).
 * 승인 문장 → README의 가입 없이 써 보는 경로 → 근거 있는 조건 → 링크. 만든 사람이라는 관계는 근거가 없으면 쓰지 않는다.
 */
function showGnIntroduction(spec: ChannelSpec): ChannelSpec {
  return {
    ...spec,
    rules: "Title: '<이름> - <what it does, in plain Korean>' without a 'Show GN:' prefix (the Show board adds it); no adjectives. Body: 2-4 short paragraphs separated by blank lines, no section headings. Paragraph 1: what the product does for the reader, with the product name as the subject. Paragraph 2, only when the README supplies a way to try it without signing up: that path, using only the exact install, download or run commands and links the README supplies, with the prerequisites the README states for it (required tools, OS, hardware). Omit this paragraph when the sources supply no such path. Never invent a command. Write commands in backticks; do not copy README Markdown link syntax, list numbering or headings. Optional paragraph 3: one more source-backed capability or limitation that matters when trying it. Last line: the supplied link alone (the homepage when supplied). Do not claim the author made it unless Facts establish that. Facts only, no marketing words. Never ask for votes, stars or comments.",
    identity: spec.identity ? { ...spec.identity, purpose: "처음 보는 독자가 무엇을 하는 도구인지 알고 가입 없이 바로 써 보게 하기", structure: "제목(<이름> - <하는 일>) → 제품이 하는 일 → README의 설치·실행 경로와 그 조건 → 근거 있는 조건 하나(선택) → 링크" } : undefined,
  };
}

export function channelCatalog(customChannels: readonly CustomChannel[] = []): ChannelSpec[] {
  return [...ALL_CHANNELS.map((id) => channelSpec(id)), ...customChannels];
}
export function knownChannel(channel: string, customChannels: readonly CustomChannel[] = []): boolean {
  return Object.hasOwn(CHANNELS, channel) || customChannels.some((c) => c.id === channel);
}

/** 채널별 언어 설정. 기본값. */
export type ChannelLangs = Partial<Record<Channel, string[]>>;
/** 처음에는 초안 하나만 검토한다. 저장된 기존 채널 선택에는 영향을 주지 않는다. */
export const DEFAULT_CHANNEL_LANGS: ChannelLangs = { x: ["ko"] };

/** 설정에서 활성화된 (channel, lang) 쌍. 고정 언어 채널은 설정과 무관하게 그 언어. */
export function enabledTargets(langs: ChannelLangs, customChannels: readonly CustomChannel[] = []): { channel: Channel; lang: string }[] {
  const out: { channel: Channel; lang: string }[] = [];
  for (const spec of channelCatalog(customChannels)) {
    const ch = spec.id;
    const list = langs[ch];
    if (!list || list.length === 0) continue;
    for (const lang of spec.fixedLang ? [spec.fixedLang] : list) out.push({ channel: ch, lang });
  }
  return out;
}

/** 언어 코드 → 이름과 문체 힌트. 목록에 없는 코드도 쓸 수 있다 (이름은 코드 그대로). */
export const LANGS: Record<string, { name: string; nativeName: string; style: string }> = {
  en: { name: "English", nativeName: "English", style: "Plain, direct, no exclamation marks." },
  ko: { name: "Korean", nativeName: "한국어", style: "말투는 선택한 채널의 어조를 따릅니다. 감탄사 없음. 번역투 금지, 짧은 문장." },
  ja: { name: "Japanese", nativeName: "日本語", style: "です・ます調。誇張なし。" },
  zh: { name: "Chinese (Simplified)", nativeName: "简体中文", style: "平实直接，避免营销用语。" },
  es: { name: "Spanish", nativeName: "Español", style: "Registro neutro, sin exclamaciones." },
  de: { name: "German", nativeName: "Deutsch", style: "Sachlich, ohne Superlative." },
  fr: { name: "French", nativeName: "Français", style: "Ton sobre, sans superlatifs." },
  pt: { name: "Portuguese", nativeName: "Português", style: "Registro neutro, sem exclamações." },
};
export function langName(code: string): string { return LANGS[code]?.nativeName ?? code; }
export function langInstruction(code: string): string {
  const l = LANGS[code];
  return l ? `Write in ${l.name}. ${l.style}` : `Write in the language with code "${code}".`;
}
export const targetKey = (channel: string, lang: string) => `${channel}:${lang}`;

/** 기본 채널의 점검 항목 가운데 저장소·제품이 있어야 하는 것은 블로그 글에 맞지 않는다. 직접 만든 채널의 항목은 사용자가 쓴 대로 둔다. */
export const fitsBlogPost = (channel: string, item: string): boolean => channel.startsWith("custom_") || !/저장소|README|터미널|데모|제품/.test(item);
