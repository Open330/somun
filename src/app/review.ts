import { STORY_RECORD } from "../core/story.js";
import { OWN_WRITER_RECORD, recordedGaps, sourceGapLint } from "../core/own-writer.js";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { editRatio } from "../core/metrics.js";
import { channelSpec, type Channel, submittedTitle } from "../core/channels.js";
import { draftLintFacts, lintDraft } from "../core/lint.js";
import { schema } from "../infra/db/index.js";
import type { Draft, Evidence, Example, FeedbackReason } from "../shared/types.js";
import { toDraft } from "./candidates.js";
import { emit, GenerationConflictError, NotFoundError, type AppContext } from "./context.js";
import { getProfile } from "./profiles.js";
import { getSettings } from "./settings.js";
import { say } from "./i18n.js";
import { disputeCandidateFacts, queueLesson } from "./learning.js";
import { adaptedSourceIssues } from "./source-excerpt.js";
import { currentConditionReview } from "./condition-review.js";

/** 검수 루프: 복사/수정/버림이 문체 예시와 피드백을 만든다. */

function getDraftRow(ctx: AppContext, ownerId: string, id: number) {
  const d = ctx.db.select().from(schema.drafts).where(and(eq(schema.drafts.id, id), eq(schema.drafts.ownerId, ownerId))).get();
  if (!d) throw new NotFoundError("draft");
  return d;
}

/** 역순·재전송에도 누적 시간을 줄이지 않는다. 본문·클립보드·키 입력은 수집하지 않는다. */
export function recordDraftReview(ctx: AppContext, ownerId: string, draftId: number, input: { sessionId: string; activeSeconds: number }): void {
  getDraftRow(ctx, ownerId, draftId);
  const previous = ctx.db.select().from(schema.draftReviews).where(eq(schema.draftReviews.id, input.sessionId)).get();
  if (previous && (previous.ownerId !== ownerId || previous.draftId !== draftId)) throw new NotFoundError("review");
  const now = Date.now(), startedAt = previous?.startedAt ?? now;
  const activeSeconds = Math.min(input.activeSeconds, Math.ceil((now - startedAt) / 1000));
  ctx.db.insert(schema.draftReviews).values({ id: input.sessionId, ownerId, draftId, startedAt, activeSeconds, updatedAt: now })
    .onConflictDoUpdate({ target: schema.draftReviews.id, set: { activeSeconds: sql`max(${schema.draftReviews.activeSeconds}, ${activeSeconds})`, updatedAt: now }, where: and(eq(schema.draftReviews.ownerId, ownerId), eq(schema.draftReviews.draftId, draftId)) }).run();
  if (!previous || activeSeconds > previous.activeSeconds) emit(ctx, ownerId, { resource: "reviews", id: draftId });
}

/** 채널·언어별로 프롬프트 후보가 되는 내 예시 수. 오래된 것부터 물러난다. */
export const OWN_EXAMPLE_CAP = 8;
/** 경고된 근거·표현 오류가 문체 예시로 굳지 않게 한다. 복사 사실과 수정량은 별도로 기록한다. */
const EXAMPLE_GATE = new Set(["source_gap", "source_unchecked", "banned_phrases", "no_emoji_bullets", "no_placeholder", "numbers_need_review", "claims_need_review", "source_conditions_need_review", "author_role_need_review", "unreleased_feature", "introduction_requirements", "introduction_invitation", "name_predicate", "command_list", "dangling_opener", "sentence_fragment", "prerequisite_missing", "unsupported_quantity", "ko_translationese", "ko_subject_mismatch", "colon_opening", "feature_list", "self_promotion", "register_mixed", "first_person_need_review", "no_invented_limit", "repo_name", "mixed_korean_terms", "wrong_language", "register_mismatch", "foreign_script"]);

/** 사용자 예시가 채널당 5개 쌓이면 시드는 비활성화. 내 예시는 최근 OWN_EXAMPLE_CAP개만 활성. */
function retireSeeds(ctx: AppContext, ownerId: string, channel: string, lang: string) {
  const active = ctx.db.select().from(schema.examples).where(and(eq(schema.examples.ownerId, ownerId), eq(schema.examples.channel, channel), eq(schema.examples.lang, lang), eq(schema.examples.active, true))).orderBy(desc(schema.examples.createdAt), desc(schema.examples.id)).all();
  const own = active.filter((e) => e.source !== "seed");
  // 상한은 복사로 생긴 예시에만. 손으로 추가했거나 다시 켠 예시는 사용자가 정한 것이라 끄지 않는다.
  const retire = [...(own.length >= 5 ? active.filter((e) => e.source === "seed") : []), ...own.filter((e) => e.draftId !== null).slice(OWN_EXAMPLE_CAP)];
  for (const e of retire) ctx.db.update(schema.examples).set({ active: false }).where(eq(schema.examples.id, e.id)).run();
}

/** 복사한 초안 하나 = 내 예시 하나. 다시 복사하면 같은 예시를 최신 본문으로 바꾼다. */
function upsertOwnExample(ctx: AppContext, ownerId: string, d: { id: number; channel: string; lang: string; candidateId: number; version: number }, input: { title?: string; body: string }, source: "approved" | "edited", now: number) {
  const existing = ctx.db.select({ id: schema.examples.id }).from(schema.examples).where(and(eq(schema.examples.ownerId, ownerId), eq(schema.examples.draftId, d.id))).get();
  // 예시에는 실제로 제출하는 제목을 남긴다(Show GN 게시판 접두어 제외).
  const title = input.title === undefined ? null : submittedTitle(d.channel as Channel, input.title) || null;
  if (existing) ctx.db.update(schema.examples).set({ title, body: input.body, source, active: true, createdAt: now }).where(eq(schema.examples.id, existing.id)).run();
  else ctx.db.insert(schema.examples).values({ ownerId, channel: d.channel, lang: d.lang, title, body: input.body, source, note: `candidate ${d.candidateId} v${d.version}`, draftId: d.id, active: true, createdAt: now }).run();
  retireSeeds(ctx, ownerId, d.channel, d.lang);
}

/**
 * 초안 저장. 수정이면 diff를 남기고 규칙 뽑기를 큐에 넣는다.
 * 문체 예시는 "복사"한 글만 된다: 쓰지 않은 중간 수정은 예시가 아니다. 금지 표현 등 기본 규칙을 어긴 글도 예시로 쓰지 않는다.
 * base는 편집을 시작할 때 본 본문이다. 그사이 다른 탭에서 본문이 바뀌었으면 덮어쓰지 않고 충돌로 돌려준다.
 */
/** 복사 전에 사람이 확인해야 하는 경고: 원자료에서 찾지 못한 수치·주장. */
export const COPY_CONFIRM_RULES = new Set(["source_gap", "source_unchecked", "numbers_need_review", "claims_need_review", "source_conditions_need_review"]);

/**
 * 초안 수정 저장. markCopied는 복사로 기록한다.
 * copyIfClean은 저장한 본문에 COPY_CONFIRM_RULES 경고가 없을 때만 복사로 기록한다(고친 글을 확인 없이 복사하지 않게; 클라이언트는 응답 status로 복사 여부를 정한다).
 */
/** 초안을 검사한 승인 문장(lint의 approved_line 기록). 기록이 없는 옛 초안은 지금 프로필을 쓴다. */
function approvedSnapshot(lint: { rule: string; detail?: string }[], lang: string, sourceText?: string): { oneLiners?: { ko?: string; en?: string }; approvedRequired?: boolean; sourceText?: string } {
  const used = lint.find((r) => r.rule === "approved_line");
  if (!used) return {};
  // 승인 문장은 근거이기도 하다(생성 시점 lintDraftFor와 같은 처리).
  return { oneLiners: lang.toLowerCase().startsWith("ko") ? { ko: used.detail || undefined } : { en: used.detail || undefined }, approvedRequired: Boolean(used.detail), ...(used.detail && sourceText !== undefined ? { sourceText: `${sourceText}\n\n${used.detail}` } : {}) };
}

type DraftEdit = {
  title?: string;
  body: string;
  markCopied: boolean;
  copyIfClean?: boolean;
  base?: { title?: string; body: string; updatedAt?: number };
};

export function saveDraftEdit(ctx: AppContext, ownerId: string, id: number, input: DraftEdit): Draft & { copyHeld?: boolean } {
  return ctx.db.$client.transaction(() => saveDraftEditInTransaction(ctx, ownerId, id, input)).immediate();
}

function saveDraftEditInTransaction(ctx: AppContext, ownerId: string, id: number, input: DraftEdit): Draft & { copyHeld?: boolean } {
  const d = getDraftRow(ctx, ownerId, id);
  const settings = getSettings(ctx, ownerId);
  if (input.base && (
    input.base.body !== d.body || (input.base.title ?? "") !== (d.title ?? "") ||
    (input.base.updatedAt !== undefined && input.base.updatedAt !== d.updatedAt)
  )) throw new GenerationConflictError(say(settings.ui?.locale ?? "ko", "편집하는 사이 다른 곳에서 이 초안이 먼저 저장되었습니다.", "This draft was saved elsewhere while you were editing."));
  const changed = d.body !== input.body || (d.title ?? "") !== (input.title ?? "");
  // Keep the version returned to the clipboard distinct even for two edits in one millisecond.
  const now = Math.max(Date.now(), d.updatedAt + 1);
  const cand = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.id, d.candidateId), eq(schema.candidates.ownerId, ownerId))).get();
  // 복사·제출하는 제목은 게시판 접두어를 뗀 것이다(submittedTitle). 예전 "Show GN: …" 제목도 같은 기준으로 본다.
  const base = cand ? draftLintFacts({ title: cand.title, type: cand.type, evidence: cand.evidence as Evidence }, getProfile(ctx, ownerId, cand.repo)?.profile, d.purpose as "introduction" | "update" | "retitle" | null) : {};
  // 앞서 고칠 때 이미 짚은 문장은 다시 저장해도 계속 짚는다.
  const flagged = String((d.lint.find((r) => r.rule === "ko_subject_mismatch" && !r.ok) as { args?: { phrases?: unknown } } | undefined)?.args?.phrases ?? "").split(" / ").filter(Boolean);
  const checkedBody = flagged.reduce((text, phrase) => text.split(phrase).join("\n"), d.body);
  const lint = lintDraft(d.channel as Channel, input.title === undefined ? undefined : submittedTitle(d.channel as Channel, input.title), input.body, settings.bannedPhrases, { ...base, language: d.lang, readmeOnly: d.sourceScope === "readme", editorOverride: d.lint.some((r) => r.rule === "editor_instruction"), ...approvedSnapshot(d.lint, d.lang, base.sourceText), ownWriter: d.lint.some((r) => r.rule === OWN_WRITER_RECORD), checkedBody }, settings.ui?.locale, channelSpec(d.channel as Channel, settings.customChannels));
  lint.push(...d.lint.filter((r) => r.rule === STORY_RECORD || r.rule === OWN_WRITER_RECORD), ...sourceGapLint(recordedGaps(d.lint), { title: input.title, body: input.body }, settings.ui?.locale));
  if (d.sourceExcerpt?.adapted) lint.push(...adaptedSourceIssues(input.body, d.sourceExcerpt.sourceBody));
  const review = currentConditionReview(ctx, ownerId, { ...d, title: input.title ?? null, body: input.body, conditionReview: changed ? null : d.conditionReview });
  const needsConditionReview = review.required && review.confirmedAt === undefined;
  // A clipboard check runs the same rules without crediting the copy or adding an example.
  const checkCopy = input.markCopied || input.copyIfClean !== undefined;
  const copyHeld = Boolean(checkCopy && (needsConditionReview || (input.copyIfClean && lint.some((r) => COPY_CONFIRM_RULES.has(r.rule) && !r.ok && (r.rule !== "source_conditions_need_review" || (review.confirmedAt === undefined && !review.autoChecked))))));
  if (copyHeld) input = { ...input, markCopied: false };
  if (changed) {
    ctx.db.insert(schema.draftEdits).values({ ownerId, draftId: id, channel: d.channel, before: d.body, after: input.body, createdAt: now }).run();
    // 제목 후보 목록은 블로그 개요의 문체 근거가 아니다(같은 blog 채널이라도 학습·예시에 넣지 않는다).
    if (!needsConditionReview && d.purpose !== "retitle") queueLesson(ctx, ownerId, { draftId: id, candidateId: d.candidateId, channel: d.channel, lang: d.lang, before: d.body, after: input.body });
  }
  const status = input.markCopied ? "copied" : changed ? "edited" : d.status;
  // 복사할 때 "생성 원문 → 복사본" 수정량을 한 번 재 둔다(학습 효과 지표). 원문은 첫 수정 기록의 before, 없으면 지금 본문.
  const original = input.markCopied ? ctx.db.select({ before: schema.draftEdits.before }).from(schema.draftEdits).where(eq(schema.draftEdits.draftId, id)).orderBy(asc(schema.draftEdits.createdAt), asc(schema.draftEdits.id)).get()?.before ?? d.body : undefined;
  ctx.db.update(schema.drafts).set({ title: input.title ?? null, body: input.body, lint, status, updatedAt: now, ...(changed ? { conditionReview: null } : {}), ...(original !== undefined ? { editRatio: editRatio(original, input.body), copiedAt: now } : {}) }).where(eq(schema.drafts.id, id)).run();
  if (input.markCopied && !d.sourceExcerpt && d.purpose !== "retitle" && lint.filter((r) => EXAMPLE_GATE.has(r.rule)).every((r) => r.ok)) {
    upsertOwnExample(ctx, ownerId, d, input, original !== d.body || changed ? "edited" : "approved", now);
    emit(ctx, ownerId, { resource: "examples" });
  }
  emit(ctx, ownerId, { resource: "drafts", id });
  const saved = toDraft(getDraftRow(ctx, ownerId, id));
  // 글감 화면(getCandidateDetail)과 같게, 대조를 마친 글에는 조건 확인 경고를 붙이지 않는다.
  return { ...saved, lint: review.autoChecked ? saved.lint.filter((r) => r.rule !== "source_conditions_need_review") : saved.lint, conditionReview: review, ...(copyHeld ? { copyHeld: true } : {}) };
}

export function dropDraft(ctx: AppContext, ownerId: string, id: number, reason: FeedbackReason, note?: string): void {
  const d = getDraftRow(ctx, ownerId, id);
  ctx.db.update(schema.drafts).set({ status: "dropped", updatedAt: Date.now() }).where(eq(schema.drafts.id, id)).run();
  ctx.db.insert(schema.feedback).values({ ownerId, targetType: "draft", targetId: String(id), reason, note: note ?? null, createdAt: Date.now() }).run();
  // 사유별로 갈 곳이 다르다. 문체 → 지침 제안, 사실 틀림 → 원장에 틀림 표시, 글감 아님 → 저장소별 횟수(판단이 읽음).
  if ((reason === "voice" || reason === "wrong_channel" || reason === "other") && d.purpose !== "retitle") queueLesson(ctx, ownerId, { draftId: id, candidateId: d.candidateId, channel: d.channel, lang: d.lang, before: d.body, dropReason: reason, note });
  if (reason === "wrong_facts") disputeCandidateFacts(ctx, ownerId, d.candidateId);
  emit(ctx, ownerId, { resource: "drafts", id });
}

const toExample = (e: typeof schema.examples.$inferSelect): Example => ({ id: e.id, channel: e.channel as Channel, lang: e.lang, title: e.title ?? undefined, body: e.body, source: e.source as Example["source"], note: e.note ?? undefined, active: e.active, createdAt: e.createdAt });

export function listExamples(ctx: AppContext, ownerId: string, channel?: Channel): Example[] {
  const where = channel ? and(eq(schema.examples.ownerId, ownerId), eq(schema.examples.channel, channel)) : eq(schema.examples.ownerId, ownerId);
  return ctx.db.select().from(schema.examples).where(where).orderBy(desc(schema.examples.createdAt)).all().map(toExample);
}

export function addExample(ctx: AppContext, ownerId: string, input: { channel: Channel; lang: string; title?: string; body: string; note?: string; source?: "seed" | "approved" }): Example {
  const id = Number(ctx.db.insert(schema.examples).values({ ownerId, channel: input.channel, lang: input.lang, title: input.title ?? null, body: input.body, note: input.note ?? null, source: input.source ?? "approved", active: true, createdAt: Date.now() }).run().lastInsertRowid);
  emit(ctx, ownerId, { resource: "examples" });
  return toExample(ctx.db.select().from(schema.examples).where(eq(schema.examples.id, id)).get()!);
}

/** 시드 코퍼스 가져오기. 같은 본문은 다시 넣지 않는다. */
export function importSeeds(ctx: AppContext, ownerId: string, items: { channel: Channel; lang: string; title?: string; body: string; note?: string }[]): number {
  const seen = new Set(ctx.db.select({ body: schema.examples.body }).from(schema.examples).where(eq(schema.examples.ownerId, ownerId)).all().map((r) => r.body));
  let n = 0;
  for (const it of items) {
    if (seen.has(it.body)) continue;
    ctx.db.insert(schema.examples).values({ ownerId, channel: it.channel, lang: it.lang, title: it.title ?? null, body: it.body, note: it.note ?? null, source: "seed", active: true, createdAt: Date.now() }).run();
    seen.add(it.body);
    n++;
  }
  if (n) emit(ctx, ownerId, { resource: "examples" });
  return n;
}

export function setExampleActive(ctx: AppContext, ownerId: string, id: number, active: boolean): void {
  const r = ctx.db.update(schema.examples).set({ active }).where(and(eq(schema.examples.id, id), eq(schema.examples.ownerId, ownerId))).run();
  if (r.changes === 0) throw new NotFoundError("example");
  emit(ctx, ownerId, { resource: "examples" });
}

export function removeExample(ctx: AppContext, ownerId: string, id: number): void {
  const r = ctx.db.delete(schema.examples).where(and(eq(schema.examples.id, id), eq(schema.examples.ownerId, ownerId))).run();
  if (r.changes === 0) throw new NotFoundError("example");
  emit(ctx, ownerId, { resource: "examples" });
}
