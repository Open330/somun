import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { Candidate, Judgment } from "@shared/types";
import { LANGS, type ChannelSpec, type CustomChannel } from "@core/channels";
import { recordedGaps } from "@core/own-writer";
import { dateLocale, getLocale, t } from "../i18n";

/** 라벨 표는 한국어 원문(번역 키)이다. 화면에 쓸 때는 channelLabel·typeLabel처럼 t()를 거친다. */
export const CHANNEL_LABEL: Record<string, string> = {
  x: "X",
  threads: "Threads",
  linkedin: "LinkedIn",
  show_hn: "Show HN",
  show_gn: "Show GN",
  disquiet: "디스콰이엇",
  blog: "블로그 개요",
};
export const channelLabel = (channel: string, customChannels: readonly CustomChannel[] = []): string =>
  channel.startsWith("custom_")
    ? (customChannels.find((c) => c.id === channel)?.label ?? t("커스텀 채널"))
    : t(CHANNEL_LABEL[channel] ?? channel);

/** 채널을 처음 켤 때의 언어. 채널의 기본값은 한국어 사용자를 위한 것이라, 다른 언어로 쓰는 사람은 그 화면 언어로 시작한다. */
export const startingLangs = (spec: Pick<ChannelSpec, "fixedLang" | "defaultLangs">): string[] =>
  spec.fixedLang || getLocale() === "ko" ? spec.defaultLangs : [getLocale()];

/** 채널 아이콘. 단색 SVG. HN·GN은 사이트 색 사각형 안에 글자. */
export function ChannelIcon({ channel, size = 16 }: { channel: string; size?: number }) {
  const s = { width: size, height: size, className: "channel-icon" };
  switch (channel) {
    case "x":
      return (
        <svg {...s} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M18.9 2H22l-6.8 7.8L23 22h-6.3l-4.9-6.4L6.2 22H3l7.3-8.3L2.5 2h6.4l4.4 5.9L18.9 2zm-1.1 18h1.7L7.3 3.9H5.5L17.8 20z" />
        </svg>
      );
    case "threads":
      return (
        <svg {...s} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M12.2 22c-2.9 0-5.1-1-6.6-2.9C4.3 17.4 3.6 15.1 3.6 12c0-3.1.7-5.4 2-7.1C7.1 3 9.3 2 12.2 2c2.2 0 4.1.6 5.5 1.8 1.2 1 2 2.3 2.4 3.9l-2 .5c-.6-2.5-2.6-4.1-5.9-4.1-2.2 0-3.9.7-5 2.1-1 1.3-1.5 3.3-1.5 5.8s.5 4.5 1.5 5.8c1.1 1.4 2.8 2.1 5 2.1 2 0 3.4-.5 4.4-1.5.7-.7 1-1.5 1-2.4 0-.8-.3-1.5-.9-2-.5-.4-1.2-.7-2-.9-.1 1.3-.5 2.4-1.2 3.1-.8.9-1.9 1.3-3.2 1.3-1.1 0-2-.3-2.7-.9-.8-.7-1.2-1.6-1.2-2.6 0-1.1.5-2 1.4-2.7.9-.6 2.1-1 3.6-1 .6 0 1.2 0 1.8.1-.1-.7-.3-1.2-.7-1.6-.4-.4-1-.6-1.8-.6-1.1 0-2 .4-2.6 1.1l-1.6-1.1c1-1.3 2.4-2 4.2-2 1.4 0 2.5.4 3.3 1.2.8.8 1.2 1.9 1.3 3.3 1.4.3 2.5.8 3.3 1.6 1 .9 1.5 2.1 1.5 3.6 0 1.5-.6 2.9-1.7 4-1.3 1.3-3.3 2-5.7 2zm-.3-8.6c-1 0-1.8.2-2.3.6-.4.3-.6.6-.6 1 0 .4.2.7.5 1 .4.3.9.4 1.5.4.8 0 1.4-.2 1.8-.7.4-.5.7-1.2.7-2.2-.5-.1-1-.1-1.6-.1z" />
        </svg>
      );
    case "linkedin":
      return (
        <svg {...s} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M20.4 2H3.6C2.7 2 2 2.7 2 3.6v16.8c0 .9.7 1.6 1.6 1.6h16.8c.9 0 1.6-.7 1.6-1.6V3.6c0-.9-.7-1.6-1.6-1.6zM8 19H5V9.5h3V19zM6.5 8.2a1.7 1.7 0 1 1 0-3.5 1.7 1.7 0 0 1 0 3.5zM19 19h-3v-4.6c0-1.1 0-2.5-1.5-2.5S12.7 13 12.7 14.3V19h-3V9.5h2.9v1.3c.4-.8 1.4-1.5 2.8-1.5 3 0 3.6 2 3.6 4.6V19z" />
        </svg>
      );
    case "show_hn":
      return (
        <svg {...s} viewBox="0 0 24 24" aria-hidden>
          <rect width="24" height="24" rx="4" fill="#ff6600" />
          <path d="M7 5h2.3l2.7 5.6L14.7 5H17l-4 7.5V19h-2v-6.5L7 5z" fill="#fff" />
        </svg>
      );
    case "show_gn":
      return (
        <svg {...s} viewBox="0 0 24 24" aria-hidden>
          <rect width="24" height="24" rx="4" fill="#2e8b57" />
          <path
            d="M12.5 5C8.9 5 6.5 7.9 6.5 12s2.4 7 6 7c2 0 3.6-.8 4.7-2.2v-5.3h-5v2.2h2.6v2.1c-.5.5-1.3.8-2.3.8-2.2 0-3.6-1.9-3.6-4.6s1.4-4.6 3.6-4.6c1.2 0 2.1.5 2.8 1.4l1.7-1.5C15.9 5.8 14.4 5 12.5 5z"
            fill="#fff"
          />
        </svg>
      );
    case "disquiet":
      // 사이트 로고를 흉내 내지 않고 중립 색 사각형에 글자만 둔다.
      return (
        <svg {...s} viewBox="0 0 24 24" aria-hidden>
          <rect width="24" height="24" rx="4" fill="#4b5563" />
          <path
            d="M8 5h3.6c3.6 0 5.9 2.6 5.9 7s-2.3 7-5.9 7H8V5zm2.2 2.1v9.8h1.3c2.3 0 3.7-1.8 3.7-4.9s-1.4-4.9-3.7-4.9h-1.3z"
            fill="#fff"
          />
        </svg>
      );
    default:
      return (
        <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
          <path d="M6 3h9l4 4v14H6z" />
          <path d="M14 3v5h5M9 12h7M9 16h7" />
        </svg>
      );
  }
}
/** "X · EN" 처럼 채널과 언어를 함께. 고정 언어 채널은 채널 이름만. */
export function targetLabel(channel: string, lang?: string, fixed?: boolean): string {
  const base = channelLabel(channel);
  return lang && !fixed ? `${base} · ${lang.toUpperCase()}` : base;
}
export const TYPE_LABEL: Record<string, string> = {
  release: "릴리스",
  "new-repo": "새 저장소",
  milestone: "마일스톤",
  blog: "블로그",
  "in-progress": "진행 중",
};
export const typeLabel = (type: string): string => t(TYPE_LABEL[type] ?? type);
/** 언어 이름. 영어 화면은 영어 이름(Korean), 한국어 화면은 원어 이름(한국어). 목록에 없는 코드는 코드 그대로. */
export const langLabel = (code: string): string => (getLocale() === "en" ? LANGS[code]?.name : LANGS[code]?.nativeName) ?? code;
export const CRITERIA: [keyof Judgment["scores"], string, string][] = [
  ["runnable", "실행 가능", "링크 눌러 1분 안에 써볼 수 있는가"],
  ["numbers", "숫자", "측정치, 전후 비교가 있는가"],
  ["lesson", "배움", "실패, 되돌린 결정, 의외의 사실이 있는가"],
  ["novelty", "새로움", "최근 30일 발행물과 겹치지 않는가"],
  ["audience", "청중", "누가 어느 채널에서 관심 가질지 말할 수 있는가"],
];
export const REASONS = [
  ["wrong_facts", "사실이 틀림"],
  ["voice", "문체가 아님"],
  ["wrong_channel", "채널이 안 맞음"],
  ["not_yet", "아직 이름"],
  ["not_worth", "글감 아님"],
  ["other", "기타"],
] as const;
export const reasonLabel = (key: string): string => t(REASONS.find(([k]) => k === key)?.[1] ?? key);

export function fmtDate(ts: number): string {
  const d = new Date(ts),
    now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(dateLocale(), { month: "numeric", day: "numeric" });
}
export function relTime(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return t("방금");
  if (s < 3600) return t("{n}분 전", { n: Math.floor(s / 60) });
  if (s < 86400) return t("{n}시간 전", { n: Math.floor(s / 3600) });
  return t("{n}일 전", { n: Math.floor(s / 86400) });
}

/** 지금 유효한 사용자의 결정. 복원해도 보관했던 기록은 판단에 남으므로, 되돌린 글감에서는 없던 것으로 본다. */
export const activeOverride = (status: Candidate["status"], judgment?: Judgment | null) =>
  judgment?.overriddenDecision === "drop" && status !== "dropped" ? undefined : judgment?.overriddenDecision;

/** 후보의 한 가지 상태. 배지 하나로 끝낸다. */
export type Stage = {
  key: "review" | "fresh" | "working" | "deferred" | "ask" | "published" | "dropped";
  label: string;
  tone: "ok" | "warn" | "" | "bad";
  busy?: boolean;
};
export function stageOf(
  c: Pick<Candidate, "status" | "evidence" | "latestJudgmentId"> & { judgment?: Judgment | null; unpublishedDraftCount?: number },
  preparing = false,
): Stage {
  if (c.status === "dropped") return { key: "dropped", label: t("보관"), tone: "bad" };
  if (c.unpublishedDraftCount && c.status !== "deferred") return { key: "review", label: t("검수 대기"), tone: "ok" };
  if (c.status === "published") return { key: "published", label: t("발행됨"), tone: "ok" };
  if (c.status === "drafted") return { key: "review", label: t("검수 대기"), tone: "ok" };
  if (c.status === "deferred") return { key: "deferred", label: t("보류"), tone: "warn" };
  // 요약·판단·초안 작업이 도는 동안은 "결과 없음"이 아니라 기다리는 상태다.
  if (preparing) return { key: "working", label: t("초안 준비 중"), tone: "", busy: true };
  // 수동 모드에서는 새 후보가 판단 없이 쌓인다. 판단이 시작되면 highlights가 생기며 "처리 중"으로 넘어간다.
  if (!c.evidence.highlightsAt) return { key: "fresh", label: t("새 글감"), tone: "" };
  if (!c.latestJudgmentId) return { key: "working", label: t("판단 결과 없음"), tone: "warn" };
  const d = activeOverride(c.status, c.judgment) ?? c.judgment?.decision;
  if (d === "ask") return { key: "ask", label: t("추가 근거 필요"), tone: "" };
  return { key: "working", label: t("초안 없음"), tone: "warn" };
}
export function StageChip({ stage }: { stage: Stage }) {
  return (
    <span className={`badge ${stage.tone}`}>
      {stage.busy && <i className="dot" />}
      {stage.label}
    </span>
  );
}

/** 5항목 미터. 각 항목 0~2. */
export function Meter({ scores, compact }: { scores: Judgment["scores"]; compact?: boolean }) {
  return (
    <div className={`meter ${compact ? "compact" : ""}`}>
      {CRITERIA.map(([k, label, hint]) => (
        <div key={k} className="meter-item" title={t(hint)}>
          <span className="meter-label">{t(label)}</span>
          <span className="meter-bar">
            <i className={scores[k] >= 1 ? "on" : ""} />
            <i className={scores[k] >= 2 ? "on" : ""} />
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * 린트 설명. 서버가 인자(args)를 함께 저장한 규칙은 화면 언어로 다시 쓴다.
 * 인자가 없는 예전 결과는 저장된 설명을 그대로(사전에 있으면 번역해) 보여준다.
 */
export function lintDetail(l: { rule: string; detail?: string; args?: Record<string, string> }): string | undefined {
  if (l.rule === "introduction_name_missing" && l.args?.name)
    return t("소개 본문에 제품명 {name}을 써 주세요. 링크나 제목만으로는 제품명을 확인할 수 없습니다.", { name: l.args.name });
  if (l.rule === "numbers_need_review" && l.args?.numbers)
    return t("제공된 근거에서 찾지 못한 수치: {numbers}. 원문과 단위를 확인해 주세요.", { numbers: l.args.numbers });
  if (l.rule === "claims_need_review" && l.args?.phrases)
    return t("근거에서 찾지 못한 최상급·최초 주장: {phrases}. 원문에 있는 사실로 바꾸거나 빼 주세요.", { phrases: l.args.phrases });
  if (l.rule === "source_gap" && l.args?.sentences)
    return t("저장소 자료와 맞지 않거나 다르게 읽힐 수 있는 문장: {sentences}", {
      sentences: (recordedGaps([l]) ?? []).map((s) => `“${s}”`).join(" "),
    });
  if (l.rule === "source_unchecked") return t("저장소 자료와 대조를 마치지 못했습니다. 복사하기 전에 자료와 맞는지 직접 확인해 주세요.");
  if (l.rule === "endorsement_need_review" && l.args?.phrases)
    return t("근거에 없는 평가·추천 표현: {phrases}. 확인된 기능이나 독자에게 묻는 질문으로 바꿔 주세요.", { phrases: l.args.phrases });
  if (l.rule === "author_role_need_review" && l.args?.phrases)
    return t(
      "작성자 역할 확인: {phrases}. 저장소 연결만으로 직접 개발·출시한 역할이 확인되지는 않으니 원문과 작성자의 역할을 확인해 주세요.",
      { phrases: l.args.phrases },
    );
  if (l.rule === "wrong_language" && l.args?.sentences)
    return t("선택한 언어({language})가 아닌 한국어 문장이 있습니다: {sentences}", {
      language: l.args.language ?? "",
      sentences: l.args.sentences,
    });
  if (l.rule === "feature_list" && l.args?.count)
    return t("기능을 목록 {count}줄로 나열했습니다. 가장 중요한 하나를 문장으로 풀고 나머지는 빼 주세요.", { count: l.args.count });
  if (l.rule === "self_promotion" && l.args?.phrases)
    return t("자기 홍보 말투: {phrases}. 독자를 재촉하지 말고 무엇을 할 수 있는지만 쓰세요.", { phrases: l.args.phrases });
  if (l.rule === "register_mixed" && l.args?.sample)
    return t("합니다체와 해요체가 섞였습니다({sample}). 한 문체로 맞춰 주세요.", { sample: l.args.sample });
  if (l.rule === "first_person_need_review" && l.args?.phrases)
    return t("작성자의 경험으로 쓴 문장: {phrases}. 근거 자료에 없는 경험입니다. 실제로 겪은 일인지 확인하고, 아니면 빼 주세요.", {
      phrases: l.args.phrases,
    });
  if (l.rule === "unreleased_feature" && l.args?.phrases)
    return t("프로필에서 공개하지 않은 기능으로 표시한 내용: {phrases}. 이 기능은 빼 주세요.", { phrases: l.args.phrases });
  return l.detail === undefined ? undefined : t(l.detail);
}

export function LintBadges({ lint }: { lint: { rule: string; ok: boolean; detail?: string; args?: Record<string, string> }[] }) {
  if (!lint.length) return <span className="badge outline">{t("문장 점검 전")}</span>;
  const bad = lint.filter((l) => !l.ok);
  if (bad.length === 0)
    return (
      <span className="badge ok" title={t("길이·금지 표현 등 자동 규칙을 통과했습니다. 사실 확인은 별도로 필요합니다.")}>
        {t("형식 점검 통과")}
      </span>
    );
  const label: Record<string, string> = {
    banned_phrases: t("금지 표현"),
    no_emoji_bullets: t("이모지 목록"),
    has_number: t("숫자 없음"),
    has_limitation: t("한계 없음"),
    has_number_or_limit: t("숫자·한계 없음"),
    has_link: t("링크 없음"),
    no_body_link: t("링크 위치 확인"),
    no_exclamation: t("감탄부호"),
    length: t("길이 초과"),
    title_length: t("제목 길이"),
    no_vote_request: t("투표 요청"),
    no_placeholder: t("빈 숫자"),
    repo_name: t("이름 왜곡"),
    introduction_name_missing: t("제품명 없음"),
    no_invented_limit: t("한계 확인"),
    numbers_need_review: t("수치 확인"),
    claims_need_review: t("주장 확인"),
    source_gap: t("근거 확인"),
    source_unchecked: t("근거 확인"),
    source_conditions_need_review: t("원문 조건 확인"),
    endorsement_need_review: t("평가 근거 확인"),
    author_role_need_review: t("작성자 역할 확인"),
    outline_structure: t("개요 형식"),
    paragraphs: t("문단"),
    sections: t("구성 확인"),
    open_question: t("끝맺음 질문"),
    question_specificity: t("질문 구체화"),
    introduction_habit_question: t("소개 질문 확인"),
    sentence_count: t("문장 수"),
    no_transliterated_names: t("이름 표기"),
    mixed_korean_terms: t("표현 확인"),
    mixed_language: t("영어 문장"),
    wrong_language: t("언어 불일치"),
    avoid_terms: t("금지어"),
    unreleased_feature: t("비공개 기능"),
    colon_opening: t("콜론 첫 줄"),
    introduction_requirements: t("요구 사항 문장"),
    introduction_invitation: t("권유 문장"),
    name_predicate: t("이름 번역투"),
    command_list: t("명령 나열"),
    dangling_opener: t("주어 없는 첫 문장"),
    sentence_fragment: t("미완성 문장"),
    prerequisite_missing: t("전제 누락"),
    unsupported_quantity: t("근거 없는 수량"),
    ko_translationese: t("번역투"),
    approved_oneliner_changed: t("승인 문장 바뀜"),
    title_format: t("제목 형식"),
    foreign_script: t("다른 언어 글자"),
    ko_subject_mismatch: t("주어·행동 불일치"),
    feature_list: t("기능 목록"),
    self_promotion: t("홍보 말투"),
    register_mixed: t("문체 혼용"),
    first_person_need_review: t("경험 확인"),
    preferred_link: t("홈페이지 링크"),
    post_link: t("글 주소 확인"),
  };
  return (
    <>
      {bad.map((l) => (
        <span key={l.rule} className={`badge ${l.rule === "length" ? "bad" : "warn"}`} title={lintDetail(l)}>
          {t(label[l.rule] ?? l.rule)}
          {l.detail && l.rule === "length" ? ` ${l.detail}` : ""}
        </span>
      ))}
    </>
  );
}

export function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const max = Math.max(...values),
    min = Math.min(...values),
    span = Math.max(1, max - min);
  return (
    <div className="spark">
      {values.map((v, i) => (
        <i key={i} style={{ height: `${6 + ((v - min) / span) * 30}px` }} title={String(v)} />
      ))}
    </div>
  );
}

/** 발행 전후 스타 추이. 한 축, 발행 시점 세로선, 기준선(발행 전 마지막 값) 점선. */
export function MetricChart({
  series,
  publishedAt,
  baseline,
}: {
  series: { at: number; stars: number }[];
  publishedAt: number;
  baseline?: number;
}) {
  if (series.length < 2) return <div className="chart empty-chart tiny muted">{t("지표 2개 이상 쌓이면 그래프가 보입니다")}</div>;
  const W = 260,
    H = 72,
    px = 6,
    py = 8;
  const xs = series.map((s) => s.at),
    ys = series.map((s) => s.stars);
  const x0 = Math.min(...xs, publishedAt),
    x1 = Math.max(...xs, publishedAt);
  const y0 = Math.min(...ys, baseline ?? Infinity),
    y1 = Math.max(...ys, baseline ?? -Infinity);
  const sx = (x: number) => px + ((x - x0) / Math.max(1, x1 - x0)) * (W - px * 2);
  const sy = (y: number) => H - py - ((y - y0) / Math.max(1, y1 - y0)) * (H - py * 2);
  const d = series.map((s, i) => `${i ? "L" : "M"}${sx(s.at).toFixed(1)},${sy(s.stars).toFixed(1)}`).join(" ");
  const last = series[series.length - 1];
  return (
    <svg
      className="chart"
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      role="img"
      aria-label={t("스타 {from}에서 {to}", { from: ys[0], to: last.stars })}
    >
      {baseline !== undefined && <line x1={px} x2={W - px} y1={sy(baseline)} y2={sy(baseline)} className="base" />}
      <line x1={sx(publishedAt)} x2={sx(publishedAt)} y1={py / 2} y2={H - py / 2} className="pub-line" />
      <path d={d} className="line" />
      <circle cx={sx(last.at)} cy={sy(last.stars)} r={3} className="dot" />
      <text x={W - px} y={sy(last.stars) - 6} textAnchor="end" className="lbl">
        {last.stars}
      </text>
      {baseline !== undefined && baseline !== last.stars && (
        <text x={px} y={sy(baseline) + (sy(baseline) < H / 2 ? 12 : -5)} className="lbl muted">
          {baseline}
        </text>
      )}
    </svg>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="stack" role="status" aria-label={t("불러오는 중")}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skel" />
      ))}
    </div>
  );
}

/** 간단한 오버플로 메뉴 (⋯). */
/** 더 보기 메뉴. 열면 첫 항목에 초점, 위·아래 화살표로 이동, Esc로 닫고 버튼으로 초점을 돌린다. */
export function Menu({
  items,
  subject,
}: {
  /** 메뉴가 다루는 것의 현재 상태. 바뀌면 앞선 실패 이유는 지난 일이므로 지운다. */
  subject?: string | number;
  items: { label: string; onClick: () => unknown; danger?: boolean; disabled?: boolean; title?: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setError(null), [subject]);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
    const close = () => setOpen(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
        trigger.current?.focus();
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);
  const move = (event: ReactKeyboardEvent) => {
    // Tab은 메뉴를 닫고 초점을 원래 흐름으로 보낸다. 화살표·Home·End는 항목 사이를 옮긴다.
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown"
        ? (at + 1) % buttons.length
        : event.key === "ArrowUp"
          ? (at - 1 + buttons.length) % buttons.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    buttons[next]?.focus();
  };
  return (
    <span className="menu-wrap" onClick={(e) => e.stopPropagation()}>
      <button
        ref={trigger}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        className="ghost sm"
        aria-label={t("더 보기")}
        onClick={() => setOpen((o) => !o)}
      >
        ⋯
      </button>
      {error && (
        <span className="menu-error">
          <span role="alert">{error}</span>
          <button
            className="ghost sm"
            onClick={() => {
              setError(null);
              trigger.current?.focus();
            }}
          >
            {t("닫기")}
          </button>
        </span>
      )}
      {open && (
        <div className="menu" role="menu" ref={list} onKeyDown={move}>
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              disabled={it.disabled}
              title={it.title}
              className={`menu-item ${it.danger ? "danger" : ""}`}
              onClick={async () => {
                setOpen(false);
                setError(null);
                setBusy(true);
                try {
                  await it.onClick();
                } catch (err) {
                  setError(`${t("작업을 완료하지 못했습니다.")} ${(err as Error).message}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
const TOAST_GAP = 24;
const overlaps = (a: Box, b: Box) => b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top;
/**
 * 알림을 놓을 세로 위치. 평소 자리(아래)에 누르거나 읽어야 할 것이 있으면 위, 위도 차 있으면 아래에서 가장 가까운 빈 곳.
 * 빈 곳이 없으면 null(평소 자리). 복사하자마자 다음에 누를 버튼을 알림이 덮지 않게 한다.
 */
export function clearToastTop(toast: Box, taken: Box[], viewHeight: number, ceiling: number): number | null {
  const height = toast.bottom - toast.top;
  const free = (top: number) => !taken.some((b) => overlaps({ left: toast.left, right: toast.right, top, bottom: top + height }, b));
  const lowest = viewHeight - TOAST_GAP - height;
  const highest = ceiling + TOAST_GAP;
  if (height <= 0 || free(lowest)) return null;
  if (highest < lowest && free(highest)) return highest;
  for (let top = lowest - 8; top > highest; top -= 8) if (free(top)) return top;
  return null;
}

/** 지금 눈에 보이는 화면의 위아래 끝. 휴대폰 키보드가 올라와도 innerHeight는 그대로라 알림이 키보드 뒤에 숨는다. 손으로 확대한 동안에는 따라가지 않는다. */
function visibleRange(): { top: number; bottom: number } {
  const view = window.visualViewport;
  if (!view || view.scale !== 1) return { top: 0, bottom: window.innerHeight };
  return { top: Math.max(0, view.offsetTop), bottom: Math.min(window.innerHeight, view.offsetTop + view.height) };
}

const TOAST_CHECK_MS = 100;
export function Toast({ msg }: { msg: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const place = (first: boolean) => {
      const taken = [...document.querySelectorAll("button, a[href], input, select, textarea, summary, label, [role=alert]")]
        // 접힌 <details> 안의 버튼도 자리값이 있다. 보이지 않는 것까지 세면 빈 곳이 없는 줄 안다.
        .filter((x) => x.checkVisibility?.() ?? true)
        .map((x) => x.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      const now = el.getBoundingClientRect();
      const { top: ceiling, bottom } = visibleRange();
      if (!first && now.bottom <= bottom && !taken.some((r) => overlaps(now, r))) return;
      el.style.top = el.style.bottom = "";
      const bar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
      const usual = el.getBoundingClientRect();
      const top =
        clearToastTop(usual, taken, bottom, Math.max(ceiling, bar)) ??
        (usual.bottom > bottom ? Math.max(ceiling, bottom - TOAST_GAP - (usual.bottom - usual.top)) : null);
      if (top === null) return;
      el.style.top = `${top}px`;
      el.style.bottom = "auto";
    };
    place(true);
    // 저장 결과가 화면에 늦게 나타나면 처음 고른 자리가 다시 막힌다. 사람이 직접 스크롤하면 따라다니지 않는다.
    const timer = setInterval(() => place(false), TOAST_CHECK_MS);
    // 화면 길이가 바뀌면 그려지기 전에 바로 비킨다. 글자 크기나 접힘처럼 여기서 못 잡는 변화는 위의 간격으로 잡는다.
    const grown = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => place(false));
    grown?.observe(document.body);
    // 화면 길이가 그대로여도 목록이 바뀌거나 스크롤이 밀리면 버튼이 알림 밑으로 들어온다. 간격을 기다리지 않고 바로 비킨다.
    const moved = () => place(false);
    const changed = new MutationObserver(moved);
    changed.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("scroll", moved, { passive: true });
    const stop = () => {
      clearInterval(timer);
      grown?.disconnect();
      changed.disconnect();
      window.removeEventListener("scroll", moved);
    };
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchmove", stop, { passive: true });
    return () => {
      stop();
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchmove", stop);
    };
  }, [msg]);
  return msg ? (
    <div className="toast" role="status" ref={box}>
      {msg}
    </div>
  ) : null;
}
export function useToast(): [string | null, (m: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = useCallback((message: string) => {
    clearTimeout(timer.current);
    setMsg(message);
    timer.current = setTimeout(() => setMsg(null), 4500);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [msg, show];
}

/** 버튼은 아래에, 결과 안내는 화면 맨 위에 있을 때 쓴다. 안내가 화면 밖이면 보이는 곳까지 올린다(이미 보이면 움직이지 않는다). */
export function useShowNotice(notice: object | string | null) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [notice]);
  return box;
}

/** 화면을 떠난 뒤 온 결과를 알리는 앱 전체 알림. 화면 안의 결과는 그 화면의 useToast로 보인다. */
const AppToast = createContext<(m: string) => void>(() => undefined);
export const useAppToast = () => useContext(AppToast);
export function AppToastProvider({ children }: { children: ReactNode }) {
  const [msg, show] = useToast();
  return (
    <AppToast.Provider value={show}>
      {children}
      <Toast msg={msg} />
    </AppToast.Provider>
  );
}

/** 화면을 떠난 뒤 온 결과면 화면 이름을 붙여 앱 전체 알림으로 보내고 true를 돌려준다. 머물러 있으면 false. */
export function useLateNotice(page: string): (message: string) => boolean {
  const here = useRef(true);
  const show = useAppToast();
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (message) => {
    if (!here.current) show(`${page} — ${message}`);
    return !here.current;
  };
}

/** 누른 버튼이 화면 맨 아래에 있으면 이유가 그 밑에 가려진다. 보이는 곳까지만 올린다. */
function FailureNote({ text }: { text: string }) {
  const note = useRef<HTMLParagraphElement>(null);
  // 최신 Chromium의 scrollIntoView는 Promise를 돌려준다. 효과가 그 값을 돌려주면 React가 정리 함수로 알고 불러 화면이 깨진다.
  useEffect(() => {
    note.current?.scrollIntoView?.({ block: "nearest" });
  }, [text]);
  return (
    <p ref={note} className="small error-text failure-note" role="alert">
      {text}
    </p>
  );
}

/**
 * 실패 이유를 누른 버튼 옆에 남긴다. 잠깐 뜨는 알림은 읽기 전에 사라진다. 화면을 떠난 뒤의 실패만 알림으로 보낸다.
 * at은 버튼이 있는 자리 이름이다. 마지막 실패 하나만 두고, 다시 누를 때 clear로 지운다.
 */
export function useFailure(page: string) {
  const late = useLateNotice(page);
  const [failure, setFailure] = useState<{ at: string; text: string } | null>(null);
  return {
    clear: () => setFailure(null),
    fail: (at: string, text: string) => {
      if (!late(text)) setFailure({ at, text });
    },
    noteAt: (at: string): ReactNode => (failure?.at === at ? <FailureNote text={failure.text} /> : null),
  };
}

export function ErrorState({
  title = t("화면을 불러오지 못했습니다"),
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="state-panel error-state" role="alert">
      <span className="state-symbol" aria-hidden>
        !
      </span>
      <h2>{title}</h2>
      <p>{t("연결 상태를 확인하고 다시 시도해 주세요. 계속되면 잠시 후 다시 접속해 주세요.")}</p>
      <details>
        <summary>{t("오류 내용")}</summary>
        <p>{message}</p>
      </details>
      <button onClick={onRetry}>{t("다시 시도")}</button>
    </div>
  );
}

/** 화면을 오류로 바꿔야 하는 실패인지. 이미 받은 내용은 연결이 잠깐 끊겨도 치우지 않는다(적던 글이 함께 사라진다). 권한이 없거나 지워졌으면 치운다. */
export const mustHide = (r: { data?: unknown; error?: string | null; status?: number }): boolean =>
  Boolean(r.error) && (r.data === undefined || [401, 403, 404, 410].includes(r.status ?? 0));

/** 이미 받은 내용을 보여 주면서, 최신이 아닐 수 있음을 알린다. */
export function StaleNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="inline-notice is-error" role="status">
      <span>{t("최신 내용을 불러오지 못했습니다. 마지막으로 불러온 내용을 보여 줍니다.")}</span>
      <button onClick={onRetry}>{t("다시 시도")}</button>
    </div>
  );
}

export function Section({ title, count, children, hint }: { title: string; count?: number; hint?: string; children: ReactNode }) {
  return (
    <section className="tri">
      <div className="tri-head">
        <h2>
          {title}
          {count !== undefined && <span className="tri-count">{count}</span>}
        </h2>
        {hint && <span className="tiny muted">{hint}</span>}
      </div>
      {children}
    </section>
  );
}
