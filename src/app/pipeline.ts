import { digestSourceHash as sourceHash } from "./digest-cache.js";
import { autoCheckedRevision } from "./condition-review.js";
import { assertSharedQueueCapacity, hasBackgroundCapacity, SharedQuotaError, usesSharedModel } from "./shared-quota.js";
import { assertSharedAdmission, checkVisibility, anyRepo, crossRepo, accountBlock, repoOfDraft, repoOfOverride, sharedMeta, SharedModelBlockedError, type CrossRepo } from "./shared-guard.js";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { representative } from "../core/releases.js";
import { sourceCopyBodies } from "../core/source-copy.js";
import { readSourceExcerptResult, adaptedSourceIssues, adaptedSourcePrompt } from "./source-excerpt.js";
import { prepareIntroduction } from "../core/introduction-edit.js";
import { channelSpec, knownChannel, enabledTargets, submittedTitle, type Channel } from "../core/channels.js";
import { draftLintFacts, lintDraft, unsupportedNumbers } from "../core/lint.js";
import { retitlePrompt } from "../core/retitle.js";
import { DIGEST_REVISION, DRAFT_SCHEMA, digestGroundingFromPrompt, digestPrompt, draftPrompt, groundingText, judgePrompt, withoutFalseFirstClaims, withoutUnseenComparisons, type PromptSpec } from "../core/prompts.js";
import { schema } from "../infra/db/index.js";
import type { Decision, DraftPurpose, Evidence, GenerationKind, GenerationPlan, JobKind, LintResult, SourceExcerptOrigin } from "../shared/types.js";
import { getCandidateRow, recentOverrides, recentPublishedTitles } from "./candidates.js";
import { emit, GenerationConflictError, type AppContext } from "./context.js";
import { getSettings, styleKeyOf } from "./settings.js";
import { getProfile, pendingProfileJob } from "./profiles.js";
import { alreadyPublished, alreadyTold, recordHighlights } from "./ledger.js";
import { storyRecord, type Story } from "../core/story.js";
import { draftNotes, isOwnWriterChannel, materialOf, OWN_WRITER_RECORD, OWN_WRITER_SYSTEM, ownWriterPrompt, sourceGapLint, storedGaps, usesOwnClaude } from "../core/own-writer.js";
import { introductionLink } from "../core/links.js";
import { disputedFor, repoDropCount } from "./learning.js";
import { channelResultsForJudge, hasAnnounced, lastAnnouncedAt } from "./publications.js";
import { localeOf, say } from "./i18n.js";
import { voiceGuideFor } from "../core/voice.js";
import { readmeOnlyIntroduction } from "../core/condition-review.js";
import { HUMAN_VOICE_RULES } from "../core/human-voice.js";
import { blogHost } from "../shared/blog.js";
import { ASKED_RESERVED_EMPTY_REASON, ASKED_RESERVED_READY_REASON, ASKED_RESERVED_REASON, HELD_REASON, QUIET_REASON, RESERVED_REASON } from "../shared/held.js";
import { fixPostLink, linkAndTagsApart, linkOnOwnLine } from "../core/links.js";

/**
 * LLM 파이프라인: 후보 new → digest(원자료→highlights) → judge(highlights만) → draft(채널별).
 * 모든 단계는 큐(llm_jobs)를 거친다. local-agent면 사용자의 워커가, 아니면 서버 워커가 처리한다. 결과 반영은 applyResult 한 곳.
 */

type Rubric = { runnable: number; numbers: number; lesson: number; novelty: number; audience: number };

/**
 * 판단 합계. 가중치는 항목 사이의 상대적 중요도이고, 합계는 늘 10점 만점으로 환산한다(기본 가중치 1이면 항목 점수의 합과 같다).
 * 가중치를 키워도 만점이 커지지 않으므로 초안·보류 기준점(6/4)의 뜻이 바뀌지 않는다.
 */
export function rubricTotal(scores: Rubric, weights: Rubric): number {
  const keys = Object.keys(scores) as (keyof Rubric)[];
  const wsum = keys.reduce((a, k) => a + Math.max(0, weights[k]), 0);
  if (wsum <= 0) return 0;
  const raw = keys.reduce((a, k) => a + scores[k] * Math.max(0, weights[k]), 0);
  return Math.round((raw / (2 * wsum)) * 100) / 10;
}

/** 처음 알리는 프로젝트는 측정치·실패담이 없는 게 정상이다. 그 두 항목이 0이라고 소개를 보류하지 않게 셋만 본다. */
const INTRODUCTION_RUBRIC = ["runnable", "novelty", "audience"] as const;

/** 소개 기준 합계. 같은 10점 만점·같은 기준점(6/4)을 쓰되, 숫자(numbers)·배운 점(lesson)은 결정에서 뺀다. */
export function introductionTotal(scores: Rubric, weights: Rubric): number {
  const pick = (r: Rubric) => Object.fromEntries(INTRODUCTION_RUBRIC.map((k) => [k, r[k]])) as Rubric;
  return rubricTotal(pick(scores), pick(weights));
}

/**
 * 이 글감을 소개 기준으로 결정하는가. 저장소를 어느 채널에도 게시했다고 확인한 적이 없어야 한다(복사는 게시가 아니다).
 * 같은 저장소의 다른 글감에 버리지 않은 소개 초안이 이미 있으면 그 초안이 소개를 맡는다: 릴리스마다 소개 초안을 쌓지 않는다.
 */
export function introductionJudgment(ctx: AppContext, ownerId: string, repo: string, candidateId: number): boolean {
  // 블로그 글은 제품이 아니다. 처음 알리는 글이어도 제품 소개로 판단하지 않는다.
  if (blogHost(repo) !== undefined) return false;
  if (hasAnnounced(ctx, ownerId, repo)) return false;
  const pending = ctx.db.select({ id: schema.drafts.id }).from(schema.drafts).innerJoin(schema.candidates, eq(schema.candidates.id, schema.drafts.candidateId))
    .where(and(eq(schema.drafts.ownerId, ownerId), eq(schema.candidates.repo, repo), ne(schema.drafts.candidateId, candidateId), eq(schema.drafts.purpose, "introduction"), ne(schema.drafts.status, "dropped"), ne(schema.candidates.status, "dropped"))).get();
  if (pending) return false;
  // 아직 반영되지 않은 소개 초안 작업도 자리를 맡은 것으로 본다. 두 글감의 판단이 첫 초안보다 먼저 끝나면 소개가 두 번 만들어졌다.
  const queued = ctx.db.select({ meta: schema.llmJobs.meta }).from(schema.llmJobs).innerJoin(schema.candidates, eq(schema.candidates.id, schema.llmJobs.candidateId))
    .where(and(eq(schema.llmJobs.ownerId, ownerId), eq(schema.candidates.repo, repo), ne(schema.llmJobs.candidateId, candidateId), eq(schema.llmJobs.kind, "draft"), inArray(schema.llmJobs.status, ["pending", "claimed"]), ne(schema.candidates.status, "dropped"))).all();
  return !queued.some((j) => (j.meta as { draftPurpose?: string } | null)?.draftPurpose === "introduction");
}

export type Applied = { kind: JobKind; decision?: Decision; total?: number; draftId?: number; highlights?: number; staleDigest?: boolean; draftRejected?: string[] };

export type ExampleOrigin = "authored" | "accepted" | "seed";

/**
 * 예시의 출처. 사용자가 고쳐서 복사했거나 직접 써서 넣은 글만 작성자의 목소리다(authored).
 * 고치지 않고 복사한 초안(accepted)은 모델 출력이므로 작성자 글로 내밀면 모델이 자기 글을 베끼게 된다.
 */
export function exampleOrigin(e: { source: string; draftId: number | null }): ExampleOrigin {
  if (e.source === "seed") return "seed";
  return e.source === "approved" && e.draftId !== null ? "accepted" : "authored";
}

/** 예시에 초안 번호를 남기기 시작한 때(drizzle/0009, 2026-09-23)보다 넉넉히 뒤. 이보다 앞선 예시는 출처가 빠져 있을 수 있다. */
const EXAMPLE_ORIGIN_SINCE = Date.UTC(2026, 9, 1);
/**
 * 예시가 어느 저장소의 내용인가. 직접 써 넣은 글이면 null, 저장소의 내용인지 알 수 없으면 undefined.
 * 예전 예시는 초안 번호 없이 메모("candidate 12 v3")에만 글감이 남았거나, 직접 쓴 글과 구분할 기록이 없다.
 */
function exampleRepo(ctx: AppContext, e: { ownerId: string; draftId: number | null; note: string | null; source: string; createdAt: number }): string | null | undefined {
  if (e.draftId !== null) return repoOfDraft(ctx, e.draftId);
  const candidate = /^candidate (\d+) v\d+$/.exec(e.note ?? "")?.[1];
  if (candidate) return ctx.db.select({ repo: schema.candidates.repo }).from(schema.candidates).where(and(eq(schema.candidates.id, Number(candidate)), eq(schema.candidates.ownerId, e.ownerId))).get()?.repo;
  return e.source !== "seed" && e.createdAt < EXAMPLE_ORIGIN_SINCE ? undefined : null;
}

/** 문체 예시. 작성자의 글이 2개 이상이면 그것만(최근 3개), 모자라면 참고 예시, 그다음 고치지 않고 승인한 초안으로 채운다. */
export function examplesFor(ctx: AppContext, ownerId: string, channel: Channel, lang: string, limit: number, cross: CrossRepo = anyRepo()): { source: ExampleOrigin; title?: string; body: string }[] {
  const rows = ctx.db.select().from(schema.examples).where(and(eq(schema.examples.ownerId, ownerId), eq(schema.examples.channel, channel), eq(schema.examples.lang, lang), eq(schema.examples.active, true))).orderBy(desc(schema.examples.createdAt), desc(schema.examples.id)).limit(50).all()
    // 초안에서 온 예시는 그 저장소의 내용이다. 직접 써 넣은 예시는 저장소와 이어져 있지 않다.
    .filter((r) => { const repo = exampleRepo(ctx, r); return repo === null || cross.allows(repo); });
  const of = (origin: ExampleOrigin) => rows.filter((r) => exampleOrigin(r) === origin);
  const authored = of("authored");
  let picked = authored.length >= 2 ? authored.slice(0, Math.min(3, limit)) : [...authored, ...of("seed"), ...of("accepted")].slice(0, limit);
  // 최근 글만 고르면 반응이 좋았던 글이 밀려난다. 작성자 글이 더 있으면 반응이 가장 좋았던 하나를 마지막 자리에 넣는다.
  // 표본이 작으니 가중치를 두지 않고 한 자리만 쓴다. 반응 기록이 없으면 지금처럼 최신순이다.
  if (authored.length > picked.length && picked.length >= 2) {
    const best = bestPerforming(ctx, ownerId, authored);
    if (best && !picked.includes(best)) picked = [...picked.slice(0, -1), best];
  }
  for (const e of picked) cross.use(exampleRepo(ctx, e) ?? undefined);
  return picked.map((e) => ({ source: exampleOrigin(e), title: e.title ?? undefined, body: e.body }));
}

/** 게시 반응률. 조회수가 있으면 (좋아요+리포스트)/조회, 없으면 좋아요 수. 직접 입력한 값이 자동 수집보다 우선한다. */
export function engagementScore(stats: { views?: number; likes?: number; reposts?: number } | null | undefined): number | undefined {
  if (!stats) return undefined;
  const likes = stats.likes ?? 0, reposts = stats.reposts ?? 0;
  if (stats.views) return (likes + reposts) / stats.views;
  return stats.likes === undefined && stats.reposts === undefined ? undefined : likes + reposts;
}

/** 작성자 예시 가운데 그 초안을 게시한 기록의 반응이 가장 좋은 것. 조회수가 있는 글끼리, 없는 글끼리 섞어 비교하지 않도록 조회수가 있는 글을 우선한다. */
function bestPerforming<T extends { draftId: number | null }>(ctx: AppContext, ownerId: string, examples: T[]): T | undefined {
  const ids = examples.map((e) => e.draftId).filter((id): id is number => id !== null);
  if (!ids.length) return undefined;
  const pubs = ctx.db.select({ draftId: schema.publications.draftId, manual: schema.publications.manualStats, auto: schema.publications.autoStats }).from(schema.publications)
    .where(and(eq(schema.publications.ownerId, ownerId), inArray(schema.publications.draftId, ids))).all();
  const scored = examples.map((e) => {
    const p = pubs.find((x) => x.draftId === e.draftId);
    const stats = p ? { ...(p.auto ?? {}), ...(p.manual ?? {}) } : undefined;
    return { e, viewed: Boolean(stats?.views), score: engagementScore(stats) };
  }).filter((x) => x.score !== undefined && x.score > 0);
  const pool = scored.some((x) => x.viewed) ? scored.filter((x) => x.viewed) : scored;
  return pool.sort((a, b) => b.score! - a.score!)[0]?.e;
}

function recentFeedback(ctx: AppContext, ownerId: string, limit: number, cross: CrossRepo) {
  const rows = ctx.db.select().from(schema.feedback).where(eq(schema.feedback.ownerId, ownerId)).orderBy(desc(schema.feedback.createdAt)).limit(limit * 5).all();
  const picked = rows.map((f) => ({ f, repo: f.targetType === "draft" ? repoOfDraft(ctx, Number(f.targetId)) : repoOfOverride(ctx, Number(f.targetId), f.note ?? f.reason) })).filter(({ repo }) => cross.allows(repo)).slice(0, limit);
  for (const { repo } of picked) cross.use(repo);
  return picked.map(({ f }) => ({ targetType: f.targetType, reason: f.reason, note: f.note ?? undefined }));
}

/**
 * 글감 창에 묶인 릴리스와, 최신 릴리스 뒤에 머지되어 아직 릴리스되지 않은 PR.
 * 초안이 창의 모든 변경을 최신 태그 하나에 몰아 "v0.8.56 adds …"라고 쓰지 않게 사실로 넘긴다.
 */
export function windowFacts(ctx: AppContext, ownerId: string, candidateId: number, row: { title: string; repo: string } = getCandidateRow(ctx, ownerId, candidateId), max = 15): { windowReleases?: string[]; unreleasedPrTitles?: string[] } {
  const { releases, unreleased } = windowSignals(ctx, ownerId, candidateId, row);
  return {
    ...(releases.length > 1 ? { windowReleases: releases.map((s) => String((s.payload as { tag?: string }).tag ?? s.title)) } : {}),
    ...(unreleased.length ? { unreleasedPrTitles: unreleased.slice(0, max).map((pr) => pr.title) } : {}),
  };
}

function windowSignals(ctx: AppContext, ownerId: string, candidateId: number, { title, repo }: { title: string; repo: string }) {
  const signals = ctx.db.select().from(schema.signals).where(and(eq(schema.signals.ownerId, ownerId), eq(schema.signals.candidateId, candidateId))).all();
  const releases = signals.filter((s) => s.kind === "release").sort((a, b) => a.occurredAt - b.occurredAt);
  // 기준은 글감 제목의 릴리스(같은 줄기의 최신판). 옛 줄기의 백포트가 늦게 나왔다고 그 사이 main의 PR을 출시된 것으로 보지 않는다.
  // 릴리스 없이 PR·커밋만 묶인 진행 중 글감은 저장소의 가장 최근 릴리스(다른 글감에 붙었어도)를 기준으로 삼는다.
  const latestAt = (releases.find((s) => s.title === title) ?? releases.at(-1))?.occurredAt ?? repoLatestReleaseAt(ctx, ownerId, repo);
  // 릴리스 직후의 정리 PR(chore(release): 0.6.0, changelog, version bump)은 그 릴리스의 일부다.
  const housekeeping = /^(?:chore|build|ci)\(release\)|^(?:chore|build|ci)(?:\([^)]*\))?!?:\s*(?:release|prepare release|bump version|version bump|update changelog)\b|^(?:release|prepare release|bump version|version bump)\b|^v?\d+\.\d+(?:\.\d+)?$|\bupdate changelog\b/i;
  const unreleased = latestAt === undefined ? [] : signals.filter((s) => s.kind === "pr_merged" && s.occurredAt > latestAt && !housekeeping.test(s.title)).map((s) => ({ title: s.title, number: (s.payload as { number?: number } | null)?.number }));
  return { releases, unreleased };
}

/** 릴리스하지 않은 PR을 가려내는 기준. 번호를 알면 번호로 본다: 제목이 같은 출시된 PR은 남기고, 제목을 고쳐 스쿼시한 커밋은 뺀다. 한쪽이라도 번호가 없으면 제목으로 본다. */
function unreleasedFilter(prs: { title: string; number?: number }[]): (item: { title: string; number?: number }) => boolean {
  const plain = (title: string) => title.replace(/\s*\(#\d+\)\s*$/, "").trim(), numberOf = (title: string) => Number(/\(#(\d+)\)\s*$/.exec(title)?.[1]) || undefined;
  const hidden = prs.map((pr) => ({ title: plain(pr.title), number: pr.number ?? numberOf(pr.title) }));
  return (item) => { const title = plain(item.title), number = item.number ?? numberOf(item.title); return hidden.some((pr) => pr.number && number ? pr.number === number : pr.title === title); };
}

/** 이야기를 찾을 근거. 아직 릴리스하지 않은 PR은 이미 쓸 수 있는 기능처럼 소개되지 않게 뺀다. */
export function storyEvidence(ctx: AppContext, ownerId: string, row: { id: number; title: string; repo: string; evidence: unknown }): Evidence {
  const ev = row.evidence as Evidence, unreleased = unreleasedFilter(windowSignals(ctx, ownerId, row.id, row).unreleased);
  return { ...ev, mergedPrDetails: ev.mergedPrDetails?.filter((pr) => !unreleased(pr)) };
}

/** 본인 Claude로 쓰는 글의 자료. 릴리스하지 않은 PR은 제목과 스쿼시 커밋으로도 남지 않게 한다. "쓸 수 없는 것"에만 적힌다. 일반 병합 안의 커밋은 시각을 저장하지 않아 가릴 수 없다. */
function ownWriterEvidence(ctx: AppContext, ownerId: string, row: { id: number; title: string; repo: string; evidence: unknown }): Evidence & { unreleasedPrTitles?: string[] } {
  const ev = storyEvidence(ctx, ownerId, row), { unreleased } = windowSignals(ctx, ownerId, row.id, row), hidden = unreleasedFilter(unreleased);
  const shipped = (title: string) => !hidden({ title });
  return { ...ev, ...(unreleased.length ? { unreleasedPrTitles: unreleased.map((pr) => pr.title) } : {}), mergedPrTitles: ev.mergedPrTitles?.filter(shipped), commitSubjects: ev.commitSubjects?.filter(shipped) };
}

/**
 * 저장소의 대표 릴리스 시각(글감과 상관없이). 가장 늦게 나온 것이 아니라 제목과 같은 규칙(core/releases)으로 고른다:
 * 옛 줄기의 늦은 백포트(v7.3.5)가 기준이 되면 main의 PR이 모두 출시된 것으로 보인다.
 */
function repoLatestReleaseAt(ctx: AppContext, ownerId: string, repo: string): number | undefined {
  const rows = ctx.db.select({ at: schema.signals.occurredAt, payload: schema.signals.payload, title: schema.signals.title }).from(schema.signals).where(and(eq(schema.signals.ownerId, ownerId), eq(schema.signals.repo, repo), eq(schema.signals.kind, "release"))).all();
  return representative(rows, (r) => String((r.payload as { tag?: string }).tag ?? r.title), (r) => r.at)?.at;
}

/** 탐색으로 덧붙일 수 있는 일상 채널. */
const EXPLORABLE: Channel[] = ["x", "threads", "linkedin"];
const isEveryday = (ch: Channel): boolean => EXPLORABLE.includes(ch) || ch.startsWith("custom_");

/** 추천 밖 채널 중 탐색할 하나. 이 채널로 올린 글(게시 등록)이 2개 미만인 일상 채널 가운데 가장 적게 올린 것. */
export function explorationChannel(ctx: AppContext, ownerId: string, candidates: Channel[]): Channel | undefined {
  const pool = [...new Set(candidates)].filter((ch) => EXPLORABLE.includes(ch));
  if (!pool.length) return undefined;
  const posts = new Map(ctx.db.select({ channel: schema.publications.channel, n: sql<number>`count(*)` }).from(schema.publications).where(eq(schema.publications.ownerId, ownerId)).groupBy(schema.publications.channel).all().map((r) => [r.channel, Number(r.n)]));
  return pool.filter((ch) => (posts.get(ch) ?? 0) < 2).sort((a, b) => (posts.get(a) ?? 0) - (posts.get(b) ?? 0))[0];
}

/**
 * 자동으로 만들 초안 하나의 대상. 판단이 고른 채널 중 첫 일상 채널, 일상 채널을 고르지 않았으면 고른 채널 중 첫째, 고른 채널이 없으면 가장 덜 올린 일상 채널(탐색), 그것도 없으면 첫 일상 채널.
 * 출시용 채널(Show HN·Show GN)은 한 번뿐인 자리라 언제 올릴지 사용자가 정하고, 글을 채운 작성 화면도 열 수 없다. 그래서 일상 채널을 함께 골랐으면 일상 채널부터 쓴다.
 * 출시용 채널과 블로그 개요는 판단이 고를 때만 쓴다. 단 allowLaunch(사용자가 올릴 글을 고른 이번 주 한 편)면 일상 채널이 없을 때 쓴다.
 * 언어는 화면 언어를 우선한다. 나머지 채널·언어는 사용자가 글감 화면에서 요청할 때 만든다(쓰지 않을 초안을 쌓지 않게).
 * 판단이 채널을 고르면 탐색 채널을 덧붙이지 않는다: 초안을 하나로 줄인 대가다. 탐색은 판단이 채널을 고르지 않았을 때만 한다.
 */
export function primaryTarget(ctx: AppContext, ownerId: string, settings: Pick<ReturnType<typeof getSettings>, "channelLangs" | "customChannels" | "ui">, suggested: Channel[] = [], opts: { allowLaunch?: boolean } = {}): { channel: Channel; lang: string } | undefined {
  const targets = enabledTargets(settings.channelLangs, settings.customChannels);
  if (!targets.length) return undefined;
  const channels = [...new Set(targets.map((t) => t.channel))];
  const picked = suggested.filter((ch) => channels.includes(ch));
  const channel = picked.find(isEveryday) ?? picked[0] ?? explorationChannel(ctx, ownerId, channels) ?? channels.find(isEveryday) ?? (opts.allowLaunch ? channels[0] : undefined);
  if (!channel) return undefined;
  const langs = targets.filter((t) => t.channel === channel).map((t) => t.lang);
  const locale = settings.ui?.locale ?? "ko";
  return { channel, lang: langs.includes(locale) ? locale : langs[0] };
}

/** 초안을 쓸 재료가 없는가. 블로그 글은 요약이 비어도 글 원문(제목과 피드 본문)이 재료다. */
export function lacksMaterial(repo: string, evidence: Evidence): boolean {
  return blogHost(repo) === undefined && !evidence.highlights?.some((text) => text.trim());
}

/** 릴리스 노트의 줄, PR, 커밋이 모두 이름만으로 정리 작업인가. 요약 모델이 같은 자료에 다르게 답할 때가 있어(여섯 번에 한 번) 이름으로도 본다. */
const UPKEEP_NAME = /^(?:ci|docs|style|test)(?:\([^)]*\))?:|^(?:chore|build)\([^)]*deps[^)]*\):|^(?:(?:chore|build)(?:\([^)]*\))?: *)?(?:(?:bump|upgrade|update) .*(?:\bdeps?\b|dependenc)|bump \S+ from v?\d)|^fix(?:e[ds])? (?:an? |some |the )?typos?\b|^(?:개발 )?의존성 (?:업데이트|갱신|올림)|^오타 (?:수정|고침)/i;
export function upkeepByName(e: Evidence): boolean {
  const lines = [e.releaseNotes, ...(e.windowReleaseNotes ?? []).map((r) => r.notes)].flatMap((notes) => (notes ?? "").split("\n"));
  const items = [...lines, ...(e.mergedPrTitles ?? []), ...(e.commitSubjects ?? [])].map((line) => line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, "").trim()).filter((line) => line && !line.startsWith("#") && !/^\**full changelog/i.test(line));
  // 첫 릴리스에서는 저장소 전체가 새것이다.
  return e.releaseCount !== 1 && items.length > 0 && items.every((item) => UPKEEP_NAME.test(item));
}

/**
 * 의존성, 오타, CI처럼 정리 작업만 담은 릴리스인가. 요약이 빈 것만으로는 알 수 없다(프로필이나 다른 글감과 겹친 변경도 빠진다).
 * 요약 모델이 정리 작업뿐이라고 밝혔거나 변경의 이름이 모두 정리 작업일 때만 그렇다고 한다. 별 기록이 함께 있거나 소개하려고 만든 글감은 쉬지 않는다.
 */
export function quietRelease(c: { repo: string; type: string }, e: Evidence): boolean {
  return c.type === "release" && (e.upkeepOnly === true || upkeepByName(e)) && Boolean(e.highlightsAt) && lacksMaterial(c.repo, e) && !e.unverifiedHighlights?.length && !e.milestones?.length && !e.introductionSeed;
}

/** 같은 뜻의 단계 표시끼리 묶는다. README에 "alpha channel"이 있다고 "beta 단계"가 확인된 것은 아니다. */
const STAGES = [/\balpha\d*\b|알파/i, /\bbeta\d*\b|베타/i, /\bexperiment(?:s|al)?\b|실험/i, /\b(?:wip|work in progress|early[- ](?:stage|access)|(?:under|in)(?: active)? development)\b|초기 단계|개발 중/i, /\bpre-?release\b|시험판/i];

/** 원자료 어디에도 같은 단계 표시가 없는데 단계를 말하는 문장인가. 버전과 태그의 표시(v1.0.0-beta.2)도 원자료다. */
function unstatedStage(text: string, e: Evidence, view?: ReturnType<typeof getProfile>): boolean {
  const said = STAGES.filter((stage) => stage.test(text));
  if (!said.length) return false;
  // 모델이 만든 프로필은 원자료가 아니다. 작성자가 고친 항목만 본다.
  const source = [e.version, ...(view?.editedFields.includes("stage") ? [view.profile.stage] : []), ...(view?.editedFields.includes("limitations") ? view.profile.limitations : []), e.ompSummary, e.description, e.readmeForChecks || e.readmeExcerpt, e.releaseNotes, ...(e.windowReleaseNotes ?? []).flatMap((r) => [r.tag, r.notes]), ...(e.mergedPrTitles ?? []), ...(e.mergedPrDetails ?? []).map((pr) => pr.body), ...(e.commitSubjects ?? []), e.homepageSource?.text].filter(Boolean).join("\n");
  return said.some((stage) => !stage.test(source));
}

/** 피드가 제목만 준 블로그 글. 사람이 시킬 때만 쓴다(자동으로 쓰면 제목에서 내용을 지어내기 쉽다). 요약이 제목을 되풀이했을 수 있어 요약은 보지 않는다. */
export function titleOnlyPost(repo: string, evidence: Evidence): boolean {
  return blogHost(repo) !== undefined && !evidence.readmeExcerpt?.trim();
}

/**
 * 명시한 선택이 없으면 같은 채널·언어의 최신 유효 초안 목적을 이어받는다.
 * 단, 같은 채널에 실제 게시했다고 확인했다면 다시 쓰는 목적은 업데이트다.
 */
export function requestedIntroduction(ctx: AppContext, ownerId: string, candidateId: number, channel?: Channel, lang?: string, explicit?: boolean): boolean | undefined {
  // 예전에 "서비스 소개"로 만든 블로그 초안을 다시 써도 글을 알리는 초안이 된다.
  if (blogHost(getCandidateRow(ctx, ownerId, candidateId).repo) !== undefined) return false;
  if (explicit !== undefined) return explicit;
  if (!channel || !lang) return undefined;
  const previous = ctx.db.select().from(schema.drafts).where(and(eq(schema.drafts.ownerId, ownerId), eq(schema.drafts.candidateId, candidateId), eq(schema.drafts.channel, channel), eq(schema.drafts.lang, lang), ne(schema.drafts.status, "dropped"))).orderBy(desc(schema.drafts.version)).get();
  if (!previous?.purpose) return undefined;
  // 다른 채널에서 알린 것은 이 채널 독자에게 소개한 것이 아니다. 같은 채널에서 알렸을 때만 업데이트로 바꾼다.
  if (previous.purpose === "introduction") {
    // 나중에 등록·수정한 실제 게시 시각이 생성 시각보다 앞서도, 이 초안의 게시 확인은 유효하다.
    const published = ctx.db.select({ id: schema.publications.id }).from(schema.publications).where(and(eq(schema.publications.ownerId, ownerId), eq(schema.publications.candidateId, candidateId), eq(schema.publications.draftId, previous.id), eq(schema.publications.channel, channel))).get();
    if (published || announcedSince(ctx, ownerId, candidateId, previous.createdAt, channel)) return false;
  }
  return previous.purpose === "introduction";
}

/** 이 글감의 저장소를 at 이후에(같은 시각 포함) 알렸는가. channel을 주면 그 채널에서 알린 것만 본다. */
export function announcedSince(ctx: AppContext, ownerId: string, candidateId: number, at: number, channel?: Channel): boolean {
  const repo = getCandidateRow(ctx, ownerId, candidateId).repo;
  const last = lastAnnouncedAt(ctx, ownerId, repo, channel);
  return last !== undefined && last >= at;
}

export function buildPrompt(ctx: AppContext, ownerId: string, kind: JobKind, candidateId: number, channel?: Channel, lang?: string, opts: { introduction?: boolean; instruction?: string } = {}): PromptSpec {
  const row = getCandidateRow(ctx, ownerId, candidateId);
  const c = { title: row.title, type: row.type, evidence: { ...(row.evidence as Evidence), ...windowFacts(ctx, ownerId, candidateId, row) } };
  const settings = getSettings(ctx, ownerId);
  const profileView = getProfile(ctx, ownerId, row.repo);
  const profile = profileView?.profile;
  const disputed = disputedFor(ctx, ownerId, row.repo);
  const requested = requestedIntroduction(ctx, ownerId, candidateId, channel, lang, opts.introduction);
  const anyUnannounced = enabledTargets(settings.channelLangs, settings.customChannels).some((t) => !hasAnnounced(ctx, ownerId, row.repo, t.channel));
  const introduction = requested ?? (channel ? !hasAnnounced(ctx, ownerId, row.repo, channel) : anyUnannounced);
  const cross = crossRepo(ctx, ownerId);
  if (kind === "digest") return { ...digestPrompt(c, { profile, alreadyTold: alreadyTold(ctx, ownerId, row.repo, { excludeCandidateId: candidateId }).filter((t) => !disputed.includes(t.text)).map((t) => t.text), disputed }), digestSourceHash: sourceHash(row.evidence) };
  // 판단 프롬프트의 소개 절은 결정 규칙(introductionJudgment)과 같은 기준으로 붙인다. 소개 기준으로 점수를 매기게 하고 일반 기준으로 결정하면 안 된다.
  if (kind === "judge") { const prompt: PromptSpec = { ...judgePrompt(c, { recentPublished: recentPublishedTitles(ctx, ownerId, 30, cross), enabledChannels: [...new Set(enabledTargets(settings.channelLangs, settings.customChannels).map((t) => t.channel))], channelPresets: [...new Set(enabledTargets(settings.channelLangs, settings.customChannels).map((t) => t.channel))].map((ch) => channelSpec(ch, settings.customChannels)), feedback: recentFeedback(ctx, ownerId, 10, cross), profile, alreadyPublished: alreadyPublished(ctx, ownerId, row.repo), repoDrops: repoDropCount(ctx, ownerId, row.repo), channelResults: channelResultsForJudge(ctx, ownerId), locale: settings.ui?.locale, introduction: introductionJudgment(ctx, ownerId, row.repo, candidateId), overrides: recentOverrides(ctx, ownerId, 5, cross) }), draftPurpose: introductionJudgment(ctx, ownerId, row.repo, candidateId) ? "introduction" : "update", digestRevision: (row.evidence as Evidence).digestRevision, digestSourceHash: (row.evidence as Evidence).digestSourceHash }; return { ...prompt, otherRepos: [...cross.used] }; }
  if (!channel || !lang) throw new Error("draft needs a channel and a language");
  if (!knownChannel(channel, settings.customChannels)) throw new Error("Unknown channel for this account");
  // 제목 다시 짓기 글감의 블로그 초안은 다시 쓸 때도 같은 요청으로 제목 후보를 만든다(app/blog-retitle).
  if (channel === "blog" && (row.evidence as Evidence).retitle) {
    // 편집 지시("둘째 후보를 줄여")가 가리킬 수 있게 직전 후보 목록을 함께 준다.
    const previous = opts.instruction?.trim() ? ctx.db.select({ body: schema.drafts.body }).from(schema.drafts).where(and(eq(schema.drafts.ownerId, ownerId), eq(schema.drafts.candidateId, candidateId), eq(schema.drafts.channel, channel), eq(schema.drafts.lang, lang), ne(schema.drafts.status, "dropped"))).orderBy(desc(schema.drafts.version)).get()?.body : undefined;
    return retitlePrompt({ title: row.title, type: row.type, evidence: row.evidence as Evidence }, lang, opts.instruction, previous);
  }
  const judgment = row.latestJudgmentId ? ctx.db.select().from(schema.judgments).where(eq(schema.judgments.id, row.latestJudgmentId)).get() : null;
  const prev = ctx.db.select().from(schema.drafts).where(and(eq(schema.drafts.ownerId, ownerId), eq(schema.drafts.candidateId, candidateId), eq(schema.drafts.channel, channel), eq(schema.drafts.lang, lang), ne(schema.drafts.status, "dropped"))).orderBy(desc(schema.drafts.version)).get();
  // 저장소를 알리기 전에 내린 판단의 각도는 첫 소개용이다("…를 소개합니다"). 그 뒤의 업데이트 초안에는 쓰지 않는다.
  // 채널이 섞이면 판단의 각도는 새 독자용 소개다. 이미 알린 채널의 업데이트에 재사용하지 않는다.
  const staleAngle = !introduction && judgment !== null && judgment !== undefined && (blogHost(row.repo) !== undefined
    // 글마다 각도가 따로 있다. 제품 소개 기준으로 내린 예전 판단의 각도만 버린다.
    ? judgment.purpose === "introduction"
    : anyUnannounced || prev?.purpose === "introduction" || announcedSince(ctx, ownerId, candidateId, judgment.createdAt, channel));
  // 첫 소개는 README·프로필을 근거로 쓴다. 판단의 각도는 그 창의 변경(버그 수정 PR 등)에 끌려가 소개를 변경 알림으로 바꿨다(2026-11-12 oh-my-prompt).
  const angle = requested || staleAngle || introduction ? undefined : judgment?.angle ?? undefined;
  // 문체는 설정의 프리셋·지침이 정한다. 예시는 켜져 있을 때만 참고로 붙인다. 다시 쓸 때는 직전 판을 보여줘 같은 문장을 반복하지 않게 한다.
  const prompt: PromptSpec = draftPrompt(c, channel, lang, settings.voice.useExamples ? examplesFor(ctx, ownerId, channel, lang, 4, cross) : [], angle, {
    channelSpec: channelSpec(channel, settings.customChannels),
    guide: voiceGuideFor(settings.voice, lang, channel),
    profile,
    profileClaimsEdited: profileView ? profileView.editedFields.includes("claims") : undefined,
    profileEditedFields: profileView?.editedFields,
    disputed,
    introduction,
    instruction: opts.instruction?.trim() || undefined,
    previous: !opts.introduction && opts.instruction && prev ? { title: prev.title ?? undefined, body: prev.body } : undefined,
  });
  prompt.otherRepos = [...cross.used];
  // 원문 범위는 프롬프트를 만드는 지금 정한다. 작업이 기다리는 사이 README가 생겨도 모델이 본 범위(PR 포함)를 그대로 남긴다.
  if (readmeOnlyIntroduction(introduction ? "introduction" : "update", channel, opts.instruction, c.evidence)) prompt.sourceScope = "readme";
  // 본인 Claude를 연결한 계정의 한국어 글은 저장소에 적힌 까닭에서 쓴다(core/own-writer). 편집 지시나 승인 문장이 있으면 그 요청이 글을 정하므로 전과 같다.
  if (usesOwnClaude(settings.llm) && isOwnWriterChannel(channel) && lang === "ko" && blogHost(row.repo) === undefined && !opts.instruction?.trim() && !prompt.approvedLine) {
    const facts = draftLintFacts(c, profile, introduction ? "introduction" : "update"), spec = channelSpec(channel, settings.customChannels);
    return {
      ...prompt, ownWriter: true, sourceScope: undefined, system: OWN_WRITER_SYSTEM,
      schema: spec.hasTitle ? DRAFT_SCHEMA : { ...DRAFT_SCHEMA, properties: { title: { type: "string", enum: [""] }, body: { type: "string" } } },
      user: ownWriterPrompt({
        name: facts.publicName ?? row.repo.split("/").at(-1)!, channel, introduction, why: profile?.why, limits: profile?.limitations,
        evidence: ownWriterEvidence(ctx, ownerId, row),
        link: spec.linkPlacement === "reply" || spec.linkPlacement === "none" || channel === "threads" ? undefined : introductionLink({ homepage: c.evidence.homepage, repoUrl: c.evidence.repoUrl }) || undefined,
        guide: voiceGuideFor(settings.voice, lang, channel),
        examples: settings.voice.useExamples ? examplesFor(ctx, ownerId, channel, lang, 4, cross) : [],
        never: [...(profile?.unreleased ?? []), ...(profile?.avoid ?? []), ...disputed, ...settings.bannedPhrases],
      }),
    };
  }
  const source = c.evidence.homepageSource;
  // 서버 경로의 첫 소개는 사실 추출 → 조립 파이프라인이 맡는다(app/intro-pipeline). 홈페이지 문구 각색 경로는 로컬 워커에만 남긴다.
  if (introduction && channel === "x" && lang === "ko" && (settings.llm.provider === "local-agent" || ctx.env.introPipeline === false) && !opts.instruction?.trim() && !disputed.length && !settings.voice.useExamples && !settings.voice.guide.trim() && ["plain", "announce"].includes(settings.voice.preset) && source) {
    const facts = draftLintFacts(c, profile, "introduction");
    // 승인 문장을 요구하는 요청은 원문 발췌로 다시 쓰게 하지 않는다(발췌 프롬프트에는 승인 지시가 없다).
    if (!facts.publicName || prompt.approvedLine) return prompt;
    const spec = channelSpec(channel, settings.customChannels);
    const url = c.evidence.homepage ?? "";
    // These are reading sources for a rewrite, not already finished X posts.
    // Keep complete task paragraphs even when their original wording exceeds
    // the post budget; the generated body still has the normal channel limit.
    const bodies = sourceCopyBodies(source, facts.publicName, url, lang, Math.max(1200, spec.maxChars ?? 280), true).filter(body =>
      lintDraft(channel, undefined, body, settings.bannedPhrases, { ...facts, language: lang }, settings.ui?.locale, spec).every(issue => issue.ok || issue.rule === "source_conditions_need_review" || issue.rule === "length" || issue.rule === "foreign_script" || HUMAN_VOICE_RULES.has(issue.rule)));
    if (bodies.length) return adaptedSourcePrompt(prompt, bodies, url, facts.publicName, { planTask: settings.llm.provider !== "local-agent" });
  }
  return prompt;
}

/** 자동 재시도 간격과 상한. 모델 쿼터가 풀리길 기다리되, 같은 실패에 비용을 계속 쓰지 않는다. */
export const SWEEP_BACKOFF_MS = 6 * 3600_000;
export const SWEEP_MAX_FAILURES = 3;

/**
 * 아직 판단하지 않은 후보를 태운다. 자동 모드(watch.mode=auto)인 소유자의 것만, 그중 recentDays 안에 갱신된 것만.
 * 다이제스트가 끝난 후보는 판단부터 잇는다(다이제스트를 반복하지 않는다). 최근에 실패했거나 여러 번 실패한 후보는 건너뛴다.
 * 수동 모드에서는 사용자가 고른 것만 judgeCandidates로 태운다.
 */
/** 지금 요약을 판단·초안에 그대로 쓸 수 있는가: 알릴 변경이 있고, 요약 뒤에 새 신호가 합쳐지지 않았다(판단이 요약 뒤에 바꾼 updatedAt은 새 신호가 아니다). */
export function digestCurrent(c: { updatedAt: number; evidence: unknown }, judgedAt?: number): boolean {
  const ev = c.evidence as Evidence;
  if (!ev.highlightsAt || ev.digestRevision !== DIGEST_REVISION) return false;
  if (ev.digestSourceHash) return ev.digestSourceHash === sourceHash(ev);
  return c.updatedAt <= ev.highlightsAt || (judgedAt !== undefined && judgedAt >= ev.highlightsAt && c.updatedAt <= judgedAt);
}

export function digestUsable(c: { repo: string; updatedAt: number; evidence: unknown }, judgedAt?: number): boolean {
  return digestCurrent(c, judgedAt) && !lacksMaterial(c.repo, c.evidence as Evidence);
}

/** 최근 자료를 정리했지만 알릴 변경이 없다. 이때 소개가 아닌 초안 요청은 queueStep이 거절하므로, 화면은 그 버튼을 보이지 않는다. */
export function nothingToAnnounce(ctx: AppContext, ownerId: string, c: { id: number; repo: string; status: string; updatedAt: number; evidence: unknown }, judgedAt?: number): { rewritable: string[] } | undefined {
  if (!digestCurrent(c, judgedAt) || !lacksMaterial(c.repo, c.evidence as Evidence)) return undefined;
  if (c.status === "dropped") return { rewritable: [] };
  const targets = ctx.db.selectDistinct({ channel: schema.drafts.channel, lang: schema.drafts.lang }).from(schema.drafts).where(and(eq(schema.drafts.ownerId, ownerId), eq(schema.drafts.candidateId, c.id))).all();
  return { rewritable: targets.filter((t) => requestedIntroduction(ctx, ownerId, c.id, t.channel as Channel, t.lang)).map((t) => `${t.channel}:${t.lang}`) };
}

export async function processNewCandidates(ctx: AppContext, ownerId?: string): Promise<number> {
  const where = ownerId ? and(eq(schema.candidates.status, "new"), eq(schema.candidates.ownerId, ownerId)) : eq(schema.candidates.status, "new");
  const rows = ctx.db.select({ id: schema.candidates.id }).from(schema.candidates).where(where).all();
  const now = Date.now();
  // 다른 글감이 GitHub의 답을 기다리는 사이 글감이나 설정이 바뀔 수 있다. 하나씩 처리할 때마다, 그리고 기다린 뒤에 다시 읽는다.
  const ready = (id: number) => {
    const c = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.id, id), eq(schema.candidates.status, "new"))).get();
    if (!c) return undefined;
    const s = getSettings(ctx, c.ownerId);
    if (c.updatedAt < now - s.watch.recentDays * 86400e3) return undefined;
    if (s.watch.mode !== "auto" || !enabledTargets(s.channelLangs, s.customChannels).length) return undefined;
    // 자동 작업 몫이 다 찼으면 넣지 않는다(넣어도 실패로 쌓이고, 실패 횟수 때문에 다음 날에도 다시 시도하지 않게 된다).
    if (!hasBackgroundCapacity(ctx, c.ownerId, 1, s.llm, now)) return undefined;
    // 로컬 워커가 이 저장소의 프로필을 만드는 중이면 기다린다. 프로필이 반영되면 jobs.completeJob이 다시 부른다.
    if (s.llm.provider === "local-agent" && pendingProfileJob(ctx, c.ownerId, c.repo)) return undefined;
    const shared = usesSharedModel(ctx, c.ownerId, s.llm);
    return shared && accountBlock(ctx, c.ownerId) ? undefined : { c, shared };
  };
  let n = 0;
  for (const { id } of rows) {
    let found = ready(id);
    // 공유 모델로 보낼 수 없는 글감은 넣지 않는다. 실패로 쌓이지 않아야 본인 키를 넣었을 때 바로 이어진다.
    if (found?.shared) found = (await checkVisibility(ctx, found.c.ownerId, found.c.repo, 10 * 60_000)) === "public" ? ready(id) : undefined;
    if (!found) continue;
    const { c } = found;
    // 다이제스트 뒤에 새 신호가 합쳐졌으면(updatedAt이 더 늦음) 요약이 낡았으므로 다이제스트부터 다시 한다.
    const kind: JobKind = digestCurrent(c) ? "judge" : "digest";
    const all = ctx.db.select({ id: schema.llmJobs.id, kind: schema.llmJobs.kind, status: schema.llmJobs.status, finishedAt: schema.llmJobs.finishedAt, error: schema.llmJobs.error, meta: schema.llmJobs.meta }).from(schema.llmJobs).where(eq(schema.llmJobs.candidateId, c.id)).all();
    // 어떤 단계든 진행 중이면 기다린다(이번 주 한 편처럼 요약 뒤 초안을 잇는 작업에 판단을 겹쳐 초안을 또 만들지 않게).
    if (all.some((j) => j.status === "pending" || j.status === "claimed")) continue;
    const failed = all.filter((j) => j.kind === kind && j.status === "failed" && !j.error?.startsWith("shared_"));
    if (failed.length >= SWEEP_MAX_FAILURES || failed.some((j) => (j.finishedAt ?? 0) > now - SWEEP_BACKOFF_MS)) continue;
    // 직접 시킨 작업이 실패한 채로 남았을 때만 그 요청을 잇는다. 이미 끝난 요청이 나중의 자동 처리까지 바꾸지 않게 마지막 작업만 본다.
    const last = all.filter((j) => j.kind === "digest" || j.kind === "judge").sort((a, b) => b.id - a.id)[0];
    try { queueStep(ctx, c.ownerId, kind, c.id, undefined, undefined, { background: true, requested: last?.status === "failed" && Boolean(last.meta?.requested) }); n++; }
    catch (err) { if (!(err instanceof GenerationConflictError) && !(err instanceof SharedQuotaError)) throw err; }
  }
  return n;
}

/** 사용자가 고른 후보를 판단한다 (수동 모드의 진입점). 순서대로 돌리고 실패는 건너뛴다. */
export async function judgeCandidates(ctx: AppContext, ownerId: string, ids: number[]): Promise<{ started: number }> {
  let started = 0;
  for (const id of ids) {
    const c = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.id, id), eq(schema.candidates.ownerId, ownerId))).get();
    if (!c || ["dropped", "published"].includes(c.status)) continue;
    started++;
    try { queueStep(ctx, ownerId, "digest", id); } catch (e) { ctx.log.warn({ id, err: (e as Error).message }, "judge failed"); }
  }
  return { started };
}

export function queueStep(ctx: AppContext, ownerId: string, kind: JobKind, candidateId: number, channel?: Channel, lang?: string, opts: { deferred?: boolean; introduction?: boolean; instruction?: string; continuation?: GenerationPlan; automatic?: boolean; background?: boolean; requested?: boolean } = {}): number {
  return ctx.db.$client.transaction(() => {
    const c = getCandidateRow(ctx, ownerId, candidateId);
    if (c.status === "dropped" || (c.status === "published" && kind !== "draft" && !(kind === "digest" && opts.continuation))) throw new GenerationConflictError(say(localeOf(ctx, ownerId), "보관되거나 발행된 글감은 다시 생성할 수 없습니다. 먼저 글감을 복원해 주세요.", "Archived or published candidates cannot be generated again. Restore the candidate first."));
    const evidence = c.evidence as Evidence;
    // 제목 다시 짓기 글감은 blog 제목 후보만 만든다(다른 채널 글·재분석은 이미 게시한 글에서 새 홍보 글을 만든다).
    if (evidence.retitle && !(kind === "draft" && channel === "blog")) throw new GenerationConflictError(say(localeOf(ctx, ownerId), "제목 다시 짓기 글감은 블로그 제목 후보만 만들 수 있습니다.", "A retitle request only generates blog title candidates."));
    if (kind === "draft" && !requestedIntroduction(ctx, ownerId, candidateId, channel, lang, opts.introduction) && evidence.highlightsAt && lacksMaterial(c.repo, evidence)) throw new GenerationConflictError(say(localeOf(ctx, ownerId), "알릴 만한 변경 근거가 없습니다. 소스를 추가한 뒤 다시 분석해 주세요.", "There is no change worth announcing yet. Add a source and analyze again."));
    return enqueueJob(ctx, ownerId, kind, candidateId, channel, lang, { ...buildPrompt(ctx, ownerId, kind, candidateId, channel, lang, opts), ...(opts.requested ? { requested: true } : {}), ...(opts.deferred ? { deferred: true } : {}) }, opts.continuation, opts.automatic, opts.background);
  }).immediate();
}

export function enqueueJob(ctx: AppContext, ownerId: string, kind: JobKind, candidateId: number, channel: Channel | undefined, lang: string | undefined, prompt: PromptSpec, continuation?: GenerationPlan, recordQuotaFailure = false, background = false): number {
  return ctx.db.$client.transaction(() => {
    const open = ctx.db.select().from(schema.llmJobs).where(eq(schema.llmJobs.candidateId, candidateId)).all()
      .find((j) => j.kind === kind && (j.channel ?? undefined) === channel && (j.lang ?? undefined) === lang && (j.status === "pending" || j.status === "claimed"));
    if (open) {
      // 초안은 프롬프트가 다르면 다른 지침으로 다시 쓰라는 요청이라 충돌이다. 다이제스트·판단은 근거 갱신이나 계정 언어 변경으로도
      // 프롬프트가 달라지므로, 이미 대기 중인 같은 단계에 합친다(같은 결과를 두 번 만들 이유가 없다).
      const differs = kind === "draft" && (open.system !== prompt.system || open.user !== prompt.user);
      if (differs || JSON.stringify(open.continuation ?? null) !== JSON.stringify(continuation ?? null)) throw new GenerationConflictError(say(localeOf(ctx, ownerId), "진행 중인 작업이 있습니다. 완료된 뒤 다른 지침으로 다시 요청해 주세요.", "A job is already running. Wait for it to finish, then request again with different instructions."));
      // 자동 처리가 먼저 넣은 분석에 합쳐져도 초안을 달라는 요청은 남긴다.
      const asked = Boolean(prompt.requested) && !open.meta?.requested;
      // 보류한 뒤 같은 작업을 다시 요청했으면 그 결과는 보려는 것이다. 자동 처리나 보류된 앞 단계가 합쳐질 때는 표시를 그대로 둔다.
      const lifted = Boolean(open.meta?.deferred) && !background && !prompt.deferred;
      if (asked || lifted) ctx.db.update(schema.llmJobs).set({ meta: { ...open.meta, ...(asked ? { requested: true } : {}), ...(lifted ? { deferred: false } : {}) } }).where(eq(schema.llmJobs.id, open.id)).run();
      return open.id;
    }
    let refused: string | undefined;
    try { assertSharedAdmission(ctx, ownerId, getCandidateRow(ctx, ownerId, candidateId).repo); assertSharedQueueCapacity(ctx, ownerId); }
    catch (err) {
      if (!recordQuotaFailure || !(err instanceof SharedQuotaError || err instanceof SharedModelBlockedError)) throw err;
      refused = err.message;
    }
    const shared = usesSharedModel(ctx, ownerId) ? sharedMeta(prompt.otherRepos ?? []) : undefined;
    const id = Number(ctx.db.insert(schema.llmJobs).values({ ownerId, kind, candidateId, channel: channel ?? null, lang: lang ?? null, system: prompt.system, user: prompt.user, schemaJson: JSON.stringify(prompt.schema), meta: shared || prompt.editorInstruction !== undefined || prompt.approvedLine !== undefined || prompt.digestSourceHash || prompt.digestRevision || prompt.draftPurpose || prompt.sourceExcerpt || prompt.sourceScope || prompt.ownWriter || prompt.requested || prompt.deferred || background ? { ...(shared ? { shared } : {}), ...(prompt.requested ? { requested: true } : {}), ...(prompt.deferred ? { deferred: true } : {}), ...(prompt.sourceScope ? { sourceScope: prompt.sourceScope } : {}), ...(prompt.ownWriter ? { ownWriter: {} } : {}), ...(prompt.editorInstruction !== undefined ? { editorInstruction: prompt.editorInstruction } : {}), ...(prompt.approvedLine !== undefined ? { approvedLine: prompt.approvedLine } : {}), ...(prompt.digestSourceHash ? { digestSourceHash: prompt.digestSourceHash } : {}), ...(prompt.digestRevision ? { digestRevision: prompt.digestRevision } : {}), ...(prompt.draftPurpose ? { draftPurpose: prompt.draftPurpose } : {}), ...(prompt.sourceExcerpt ? { sourceExcerpt: prompt.sourceExcerpt } : {}), ...(background ? { background: true } : {}) } : null, executor: getSettings(ctx, ownerId).llm.provider === "local-agent" ? "local" : "server", continuation: continuation ?? null, status: refused ? "failed" : "pending", error: refused, finishedAt: refused ? Date.now() : null, createdAt: Date.now() }).run().lastInsertRowid);
    emit(ctx, ownerId, { resource: "jobs", id });
    return id;
  }).immediate();
}

/** 초안 하나의 린트. 저장할 때와 생성 직후 보정할 때 같은 기준을 쓴다. */
/** 블로그 글을 알리는 초안에서 모델이 틀리게 옮긴 글 주소를 바로잡고 문장 끝의 링크를 따로 둔다. channel이 LinkedIn이면 블로그 글이 아니어도 링크와 해시태그를 따로 둔다. 그 밖의 글이거나 사용자가 편집을 지시했으면 그대로 둔다. */
export function withPostLink(ctx: AppContext, ownerId: string, candidateId: number, body: string, editorInstruction?: string, channel?: Channel): string {
  if (editorInstruction?.trim()) return body;
  const c = getCandidateRow(ctx, ownerId, candidateId);
  const post = blogHost(c.repo) !== undefined, apart = channel === "linkedin" ? linkAndTagsApart(body) : post ? linkOnOwnLine(body) : body;
  return !post ? apart : fixPostLink(apart, (c.evidence as Evidence).repoUrl ?? "");
}

export function lintDraftFor(ctx: AppContext, ownerId: string, candidateId: number, channel: Channel, title: string | undefined, body: string, purpose?: DraftPurpose | null, writing: { language?: string; editorInstruction?: string; readmeOnly?: boolean; ownWriter?: boolean; /** 작업을 만들 때 요구한 승인 문장. 그 사이 프로필이 바뀌어도 모델에게 요구한 문장으로 검사한다. */ approvedLine?: string } = {}) {
  const c = getCandidateRow(ctx, ownerId, candidateId);
  const settings = getSettings(ctx, ownerId);
  const readmeOnly = writing.readmeOnly ?? readmeOnlyIntroduction(purpose, channel, writing.editorInstruction, c.evidence as Evidence);
  const { approvedLine, ...rest } = writing;
  const facts = draftLintFacts({ title: c.title, type: c.type, evidence: c.evidence as Evidence }, getProfile(ctx, ownerId, c.repo)?.profile, purpose);
  // 작업의 기록이 있으면(""는 '요구하지 않음') 그것으로 검사한다. 기록이 없는 옛 작업만 지금 프로필을 본다.
  // 고정된 승인 문장은 근거이기도 하다(그 문장의 수치·주장은 작성자가 승인한 것).
  const frozen = approvedLine !== undefined ? { oneLiners: { ...facts.oneLiners, [rest.language?.toLowerCase().startsWith("ko") ? "ko" : "en"]: approvedLine || undefined }, approvedRequired: Boolean(approvedLine), ...(approvedLine && facts.sourceText !== undefined ? { sourceText: `${facts.sourceText}\n\n${approvedLine}` } : {}) } : {};
  return lintDraft(channel, title, body, settings.bannedPhrases, { ...facts, ...frozen, ...rest, readmeOnly }, settings.ui?.locale, channelSpec(channel, settings.customChannels));
}

/** 결과 반영. 다음 단계(판단 → 채널별 초안)는 같은 트랜잭션에서 큐에 넣는다. */
export function applyResult(ctx: AppContext, ownerId: string, args: { sourceScope?: "readme"; ownWriter?: boolean; /** 고친 뒤에도 자료에서 확인하지 못한 문장(core/own-writer). */ gaps?: string[]; /** 그 글을 마지막으로 대조한 답. 문장의 출처와 넣고 뺀 변경을 여기서 읽는다. */ check?: unknown; story?: Story; kind: GenerationKind; candidateId: number; channel?: Channel; lang?: string; result: unknown; model: string; digestSourceHash?: string; digestRevision?: string; draftPurpose?: DraftPurpose; editorInstruction?: string; approvedLine?: string; promptText?: string; sourceExcerpt?: SourceExcerptOrigin; schemaJson?: string; requested?: boolean; deferred?: boolean }, continuation?: GenerationPlan): Applied {
  const c = getCandidateRow(ctx, ownerId, args.candidateId);
  const settings = getSettings(ctx, ownerId);
  const now = Date.now();
  const ev = c.evidence as Evidence;
  // 도는 동안 사용자가 보류했으면 보류를 지키고, 이어지는 단계에도 같은 표시를 넘긴다.
  const keepDeferred = c.status === "deferred" && Boolean(args.deferred);
  const next = (kind: JobKind, channel?: Channel, lang?: string) => enqueueJob(ctx, ownerId, kind, c.id, channel, lang, { ...buildPrompt(ctx, ownerId, kind, c.id, channel, lang), ...(kind === "judge" && args.requested ? { requested: true } : {}), ...(keepDeferred ? { deferred: true } : {}) }, undefined, true);

  if (args.kind === "digest") {
    const r = args.result as { highlights?: unknown; limitations?: unknown; upkeepOnly?: unknown };
    const strs = (x: unknown, n: number) => (Array.isArray(x) ? x.filter((h): h is string => typeof h === "string" && h.trim().length > 0).slice(0, n) : []);
    // 요약도 원자료와 맞춰 본다. 원자료에 없는 수치를 담은 요약은 판단·초안에 넘기지 않는다.
    // 기준은 지금의 근거 + 이 다이제스트가 실제로 본 프롬프트. 작업이 대기하는 사이 수집이 근거를 바꿔도 모델이 본 원자료로 맞춰 본다.
    const grounding = [groundingText({ title: c.title, type: c.type, evidence: ev }, getProfile(ctx, ownerId, c.repo)?.profile), digestGroundingFromPrompt(args.promptText ?? "")].join("\n\n");
    // 먼저 거르고 나서 8개로 자른다. 앞쪽이 걸러져도 뒤쪽의 근거 있는 요약을 살린다.
    const checked = strs(r.highlights, 20).map((text) => ({ text, numbers: unsupportedNumbers(text, grounding) }));
    const highlights = checked.filter((h) => h.numbers.length === 0).map((h) => h.text).slice(0, 8);
    const unverifiedHighlights = checked.filter((h) => h.numbers.length > 0);
    if (unverifiedHighlights.length) ctx.log.info({ candidateId: c.id, dropped: unverifiedHighlights.length }, "digest highlights with unsupported numbers");
    // 지난 요약이 적은 한계는 README의 것이 아니다. 다시 분석하면 새 요약의 것으로 바꾼다.
    const fromReadme = Boolean(ev.limitations?.length) && ev.limitationsSource !== "digest";
    // 버전 번호만 보고 "beta 단계"라고 적은 한계가 자료처럼 글에 들어갔다. 단계를 말하는 문장은 원자료에도 그 말이 있을 때만 남긴다.
    const limitations = fromReadme ? ev.limitations : strs(r.limitations, 3).filter((text) => !unstatedStage(text, ev, getProfile(ctx, ownerId, c.repo)));
    ctx.db.update(schema.candidates).set({ evidence: { ...ev, highlights, upkeepOnly: r.upkeepOnly === true, unverifiedHighlights: unverifiedHighlights.length ? unverifiedHighlights : undefined, highlightsAt: now, digestRevision: args.digestRevision, digestSourceHash: args.digestSourceHash, limitations, limitationsSource: fromReadme ? ev.limitationsSource ?? "readme" : "digest" } as Record<string, unknown>, updatedAt: now }).where(eq(schema.candidates.id, c.id)).run();
    emit(ctx, ownerId, { resource: "candidates", id: c.id });
    // 배포 전에 시작한 작업을 현재 기준으로 인증하거나 후속 생성에 넘기지 않는다.
    // 결과는 보존하고, 작업의 재시도 경로가 현재 프롬프트로 다시 분석하게 한다.
    if (!digestCurrent(getCandidateRow(ctx, ownerId, c.id))) return { kind: "digest", highlights: highlights.length, staleDigest: true };
    recordHighlights(ctx, ownerId, c.repo, c.id, highlights, c.key, now);
    if (continuation) {
      if (!lacksMaterial(c.repo, { ...ev, highlights }) && !(continuation.background && titleOnlyPost(c.repo, ev))) for (const t of continuation.targets) queueStep(ctx, ownerId, "draft", c.id, t.channel, t.lang, { instruction: continuation.instruction, introduction: continuation.introduction, automatic: true, background: continuation.background, deferred: keepDeferred });
    } else next("judge");
    return { kind: "digest", highlights: highlights.length };
  }

  if (args.kind === "judge") {
    const r = args.result as { scores?: Record<string, unknown>; reasoning?: string; suggestedChannels?: unknown; angle?: string };
    const clamp = (n: unknown) => Math.max(0, Math.min(2, Math.round(Number(n) || 0)));
    const given = { runnable: clamp(r.scores?.runnable), numbers: clamp(r.scores?.numbers), lesson: clamp(r.scores?.lesson), novelty: clamp(r.scores?.novelty), audience: clamp(r.scores?.audience) };
    // 아직 알린 적 없는 프로젝트는 이번 창의 변경 크기가 아니라 프로젝트 자체로 결정한다. 알릴 변경이 없어도 소개할 수 있다.
    // 모델이 실제로 본 판단 프롬프트의 기준(작업 메타)을 따른다. 대기하는 사이 다른 글감이 소개를 맡았어도
    // 소개 기준으로 매긴 점수를 일반 기준으로 다시 더하지 않는다. 메타가 없던 예전 작업은 지금 상태로 정한다.
    const eligible = introductionJudgment(ctx, ownerId, c.repo, c.id);
    // 블로그 글은 소개가 아니다. 예전 기준으로 대기하던 판단도 "다른 글감이 소개를 맡았다"고 하지 않는다.
    // 의존성이나 오타만 고친 릴리스는 소개한 적이 없어도 알릴 일이 아니다. 사용자가 직접 시킨 글만 쓴다.
    const quiet = !args.requested && quietRelease(c, ev);
    const introducing = blogHost(c.repo) !== undefined || quiet ? false : args.draftPurpose ? args.draftPurpose === "introduction" : eligible;
    // 새로움은 처음 보는 독자 기준으로 매긴 점수다. 알릴 변경이 없으면 새로운 것도 없다.
    const scores = quiet ? { ...given, novelty: 0 } : given;
    // 소개 기준으로 판단했지만 그사이 다른 글감이 소개를 맡았다. 점수는 그대로 두고 소개 초안을 하나 더 만들지 않는다.
    const reserved = introducing && !eligible;
    const total = introducing ? introductionTotal(scores, settings.rubricWeights) : rubricTotal(scores, settings.rubricWeights);
    const titleOnly = titleOnlyPost(c.repo, ev);
    const noChanges = !introducing && Boolean(ev.highlightsAt) && (titleOnly || lacksMaterial(c.repo, ev));
    const decision: Decision = noChanges ? "ask" : total >= settings.draftThreshold ? "draft" : total >= settings.deferThreshold ? "defer" : "ask";
    const targets = enabledTargets(settings.channelLangs, settings.customChannels);
    const suggested = (Array.isArray(r.suggestedChannels) ? r.suggestedChannels : []).filter((ch): ch is Channel => targets.some((t) => t.channel === ch));
    const material = [groundingText({ title: c.title, type: c.type, evidence: ev }, getProfile(ctx, ownerId, c.repo)?.profile), args.promptText ?? ""].join("\n");
    const written = withoutFalseFirstClaims(String(r.reasoning ?? ""), ev.releaseCount);
    // 문장이 하나뿐이었으면 지운 뒤 "판단 이유" 칸이 비어 보인다.
    const checkedReasoning = withoutUnseenComparisons(written, material) || (written ? say(localeOf(ctx, ownerId), "AI가 쓴 이유가 자료에서 확인되지 않아 지웠습니다. 점수를 참고해 주세요.", "The AI's reason could not be confirmed in the source material, so it was removed. See the scores instead.") : "");
    const reasoningText = titleOnly && noChanges ? say(localeOf(ctx, ownerId), "블로그 피드에 제목만 있고 글 내용이 없어 초안을 자동으로 쓰지 않았습니다. 제목만으로도 쓰려면 ‘그래도 초안 쓰기’를 누르고, 내용은 원문과 비교해 주세요.", "The blog feed has only the title, not the text, so no draft was written automatically. To write from the title anyway, choose “Write draft anyway” and compare it with the post.") : quiet && eligible ? say(localeOf(ctx, ownerId), ...QUIET_REASON) : noChanges ? say(localeOf(ctx, ownerId), "요약에서 알릴 만한 변경 근거를 찾지 못했습니다. 변경 내용이 있는 소스를 추가한 뒤 다시 분석해 주세요.", "The digest found no change worth announcing. Add a source with real changes and analyze again.") : checkedReasoning;
    // 두 번째 글감은 판단 프롬프트가 이미 업데이트 기준이라 reserved가 아니다. 점수가 낮은데 직접 시켰다고 쓰면 소개 초안이 하나 더 생긴다.
    const held = Boolean(args.requested) && !reserved && !noChanges && decision !== "draft" && !eligible && blogHost(c.repo) === undefined && !hasAnnounced(ctx, ownerId, c.repo);
    // 초안이 없는 이유를 첫 줄에 둔다. 글감 목록은 첫 줄만 보여 준다.
    const blocked = reserved && args.requested ? lacksMaterial(c.repo, ev) ? say(localeOf(ctx, ownerId), ...ASKED_RESERVED_EMPTY_REASON) : (decision === "draft" ? say(localeOf(ctx, ownerId), ...ASKED_RESERVED_READY_REASON) : say(localeOf(ctx, ownerId), ...ASKED_RESERVED_REASON)) : reserved ? say(localeOf(ctx, ownerId), ...RESERVED_REASON) : held ? say(localeOf(ctx, ownerId), ...HELD_REASON) : "";
    const reasoning = blocked ? `${blocked}\n\n${reasoningText}` : reasoningText;
    const angle = noChanges ? null : String(r.angle ?? "").trim() || null;
    // 사용자가 직접 시킨 초안은 점수로 막지 않는다. 쓸 재료가 없거나 같은 저장소의 다른 글감이 소개를 맡았을 때만 쓰지 않는다.
    const writes = !blocked && !noChanges && (decision === "draft" || Boolean(args.requested));
    const target = writes ? primaryTarget(ctx, ownerId, settings, suggested, { allowLaunch: args.requested }) : undefined;
    const jid = Number(ctx.db.insert(schema.judgments).values({ ownerId, candidateId: c.id, scores, total, reasoning, angle, decision, suggestedChannels: suggested, model: args.model, purpose: introducing ? "introduction" : null, createdAt: now }).run().lastInsertRowid);
    ctx.db.update(schema.candidates).set({ latestJudgmentId: jid, status: c.status === "drafted" ? "drafted" : keepDeferred ? "deferred" : decision === "defer" && !target ? "deferred" : "judged", updatedAt: now }).where(eq(schema.candidates.id, c.id)).run();
    emit(ctx, ownerId, { resource: "candidates", id: c.id });
    // 초안은 하나만 자동으로 만든다. 채널·언어마다 만들면 대부분 읽히지 않은 채 쌓였다(운영: 36개 중 29개 미검토).
    // 출시용 채널(Show HN·Show GN)과 블로그 개요는 판단이 고를 때만 쓴다(작은 업데이트에 출시 글을 만들지 않게).
    // 단 사용자가 직접 시켰고 켜 둔 채널이 그것뿐이면 쓴다.
    if (target) next("draft", target.channel, target.lang);
    return { kind: "judge", decision, total };
  }

  const channel = args.channel, lang = args.lang;
  if (!channel || !lang) throw new Error("draft needs a channel and a language");
  if (!knownChannel(channel, settings.customChannels)) throw new Error("Unknown channel for this account");
  const r = args.result as { title?: string; body?: string };
  const spec = channelSpec(channel, settings.customChannels);
  const title = spec.hasTitle ? submittedTitle(channel, String(r.title ?? "")) || undefined : undefined;
  const excerpt = args.sourceExcerpt ? readSourceExcerptResult(args.result, args.sourceExcerpt, args.schemaJson) : undefined;
  const origin = args.sourceExcerpt?.adapted ? { ...args.sourceExcerpt, sourceBody: excerpt!.sourceBody } : args.sourceExcerpt;
  // X와 Threads는 백틱을 코드로 바꿔 주지 않아 글자 그대로 보인다.
  const plain = (text: string) => args.ownWriter && !spec.hasTitle ? text.replace(/`([^`\n]+)`/g, "$1") : text;
  const written = excerpt && !origin?.adapted ? excerpt.body : prepareIntroduction(excerpt?.body ?? plain(String(r.body ?? "").trim()), { channel, language: lang, purpose: origin?.adapted ? "introduction" : args.draftPurpose, tone: spec.identity?.tone, editorInstruction: args.editorInstruction, bannedPhrases: settings.bannedPhrases, approved: args.editorInstruction?.trim() ? undefined : args.approvedLine });
  if (!written) throw new Error("empty draft body");
  const body = withPostLink(ctx, ownerId, c.id, written, args.editorInstruction, excerpt && !origin?.adapted ? undefined : channel); // 원문 그대로 옮긴 발췌는 문단을 바꾸지 않는다.
  const adaptedIssues = origin?.adapted ? adaptedSourceIssues(body, origin.sourceBody) : [];
  const lint = [...lintDraftFor(ctx, ownerId, c.id, channel, title, body, args.draftPurpose, { language: lang, editorInstruction: args.editorInstruction, readmeOnly: args.sourceScope === "readme", approvedLine: args.approvedLine, ownWriter: args.ownWriter }), ...adaptedIssues];
  if (args.story) lint.push(...storyRecord(body, args.story));
  const gapLint = args.ownWriter ? sourceGapLint(storedGaps(args.gaps?.map(plain), { title, body }), { title, body }, settings.ui?.locale) : [];
  const notes = args.ownWriter && args.promptText ? draftNotes(args.check, { title, body }, materialOf(args.promptText), settings.bannedPhrases) : undefined;
  if (args.ownWriter) lint.push({ rule: OWN_WRITER_RECORD, ok: true, ...(notes ? { args: { notes } } : {}) } as LintResult, ...gapLint);
  // Known mechanical failures must not create a new version. Human-review
  // warnings about factual scope remain visible and do not veto generation.
  const required = new Set(["length", "has_link", "preferred_link", "introduction_name_missing"]);
  const rejected = origin?.adapted ? [...new Set([...lint.filter(issue => !issue.ok && required.has(issue.rule)), ...adaptedIssues].map(issue => issue.rule))] : [];
  if (rejected.length) return { kind: "draft", draftRejected: rejected };
  const version = ctx.db.select().from(schema.drafts).where(and(eq(schema.drafts.candidateId, c.id), eq(schema.drafts.channel, channel), eq(schema.drafts.lang, lang))).all().length + 1;
  const draftId = Number(ctx.db.insert(schema.drafts).values({ ownerId, candidateId: c.id, channel, lang, version, sourceExcerpt: origin ?? null, purpose: args.draftPurpose ?? null, sourceScope: args.sourceScope ?? null, title: title ?? null, body, mediaHint: spec.mediaHint || null, lint, status: "proposed", model: args.model, voice: settings.voice.preset, styleKey: styleKeyOf(settings.voice), createdAt: now, updatedAt: now }).run().lastInsertRowid);
  // 로컬 작업은 Claude Code가 돌린 것만 Claude가 대조한 글이다. 기다리는 사이 자료나 프로필이 바뀌었으면 옛 자료로 대조한 것이다.
  const byClaude = !args.model.startsWith("local:") || args.model.startsWith("local:claude");
  if (args.ownWriter && args.promptText && !gapLint.length && byClaude) {
    const now = buildPrompt(ctx, ownerId, "draft", c.id, channel, lang, { introduction: args.draftPurpose === "introduction" });
    const same = now.ownWriter && materialOf(now.user) === materialOf(args.promptText);
    const checked = same && autoCheckedRevision(ctx, ownerId, ctx.db.select().from(schema.drafts).where(eq(schema.drafts.id, draftId)).get()!, args.promptText);
    if (checked) ctx.db.update(schema.drafts).set({ lint: lint.map((r) => r.rule === OWN_WRITER_RECORD ? { ...r, args: { ...(notes ? { notes } : {}), checked } } : r) }).where(eq(schema.drafts.id, draftId)).run();
  }
  ctx.db.update(schema.candidates).set({ status: c.status === "published" || keepDeferred ? c.status : "drafted", updatedAt: now }).where(eq(schema.candidates.id, c.id)).run();
  emit(ctx, ownerId, { resource: "drafts", id: draftId });
  emit(ctx, ownerId, { resource: "candidates", id: c.id });
  return { kind: "draft", draftId };
}
