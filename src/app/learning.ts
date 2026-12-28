import { assertSharedAdmission, repoOfDraft } from "./shared-guard.js";
import { assertSharedQueueCapacity, usesSharedModel } from "./shared-quota.js";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { editLessonPrompt } from "../core/prompts.js";
import { knownChannel, type Channel } from "../core/channels.js";
import { channelTag } from "../core/voice.js";
import { schema } from "../infra/db/index.js";
import type { GuideSuggestion } from "../shared/types.js";
import { emit, GenerationConflictError, NotFoundError, type AppContext } from "./context.js";

export const GUIDE_MAX_LINES = 20;
export const GUIDE_MAX_CHARS = 2000;
import { normalizeText, similar } from "./ledger.js";
import { getSettings, updateSettings } from "./settings.js";
import { say } from "./i18n.js";

/**
 * 학습 루프. 검수 행동(수정, 버림)을 다음 초안에 쓰일 것으로 바꾼다.
 *  - 수정 diff, "문체가 아님" 버림 → 지침 제안 (사용자가 승인해야 지침이 된다)
 *  - "사실이 틀림" 버림 → 그 글감의 변경을 원장에 '틀림'으로 표시. 다이제스트·초안이 피한다.
 *  - "글감 아님" 버림 → 저장소별 버림 횟수. 판단이 더 엄격해진다.
 */

const toSuggestion = (r: typeof schema.guideSuggestions.$inferSelect): GuideSuggestion => ({ id: r.id, rule: r.rule, category: r.category as GuideSuggestion["category"], count: r.count, sources: r.sources, status: r.status as GuideSuggestion["status"], createdAt: r.createdAt, updatedAt: r.updatedAt });

export function listSuggestions(ctx: AppContext, ownerId: string, status: GuideSuggestion["status"] = "pending"): GuideSuggestion[] {
  return ctx.db.select().from(schema.guideSuggestions).where(and(eq(schema.guideSuggestions.ownerId, ownerId), eq(schema.guideSuggestions.status, status))).orderBy(desc(schema.guideSuggestions.count), desc(schema.guideSuggestions.updatedAt)).all().map(toSuggestion);
}

/**
 * 채널 표시가 생기기 전(10/6 이전)에 저장된 형식·구성 제안을 채널별로 나눈다(서버 시작 때 한 번).
 * 근거 초안의 채널마다 "[채널] 규칙" 제안을 만들고, 같은 표시의 같은 규칙이 이미 있으면 그쪽에 합친 뒤 원래 행을 지운다.
 * 근거 초안이 지워져 채널을 알 수 없는 제안은 그대로 둔다. 반환: 나눈 제안 수.
 */
export function tagLegacySuggestions(ctx: AppContext): number {
  const legacy = ctx.db.select().from(schema.guideSuggestions).where(eq(schema.guideSuggestions.status, "pending")).all()
    .filter((r) => ["format", "structure"].includes(r.category) && !tagOf(r.rule));
  let n = 0;
  for (const r of legacy) {
    const ids = r.sources.map((src) => src.draftId);
    const drafts = ids.length ? ctx.db.select({ id: schema.drafts.id, channel: schema.drafts.channel }).from(schema.drafts).where(and(eq(schema.drafts.ownerId, r.ownerId), inArray(schema.drafts.id, ids))).all() : [];
    const channels = [...new Set(drafts.map((d) => d.channel))].filter((ch) => knownChannel(ch, getSettings(ctx, r.ownerId).customChannels)) as Channel[];
    if (!channels.length) continue;
    ctx.db.transaction((tx) => {
      for (const channel of channels) {
        const rule = `${channelTag(channel)} ${r.rule}`;
        const norm = normalizeText(rule);
        const sources = r.sources.filter((src) => drafts.some((d) => d.id === src.draftId && d.channel === channel));
        const same = tx.select().from(schema.guideSuggestions).where(eq(schema.guideSuggestions.ownerId, r.ownerId)).all().find((o) => o.id !== r.id && o.status !== "dismissed" && sameRule(o, { rule, normalized: norm }));
        if (same) tx.update(schema.guideSuggestions).set({ count: same.count + sources.length, sources: [...same.sources, ...sources].slice(-10), updatedAt: Date.now() }).where(eq(schema.guideSuggestions.id, same.id)).run();
        else tx.insert(schema.guideSuggestions).values({ ownerId: r.ownerId, rule, normalized: norm, category: r.category, count: sources.length || 1, sources, status: "pending", createdAt: r.createdAt, updatedAt: Date.now() }).run();
      }
      tx.delete(schema.guideSuggestions).where(eq(schema.guideSuggestions.id, r.id)).run();
    });
    emit(ctx, r.ownerId, { resource: "settings" });
    n++;
  }
  return n;
}

/** 지침 줄의 채널 표시("[X] …"). 없으면 모든 채널. 같은 표시끼리만 같은 규칙으로 본다. */
const tagOf = (rule: string) => /^\s*\[([^\]]+)\]/.exec(rule)?.[1] ?? "";
const sameRule = (a: { rule: string; normalized: string }, b: { rule: string; normalized: string }) => tagOf(a.rule) === tagOf(b.rule) && similar(a.normalized, b.normalized);

function upsertSuggestion(ctx: AppContext, ownerId: string, rule: string, category: string, source: { kind: "edit" | "drop"; draftId: number; at: number }): GuideSuggestion {
  const norm = normalizeText(rule);
  const rows = ctx.db.select().from(schema.guideSuggestions).where(eq(schema.guideSuggestions.ownerId, ownerId)).all();
  const dup = rows.find((r) => r.status !== "dismissed" && sameRule(r, { rule, normalized: norm }));
  const now = Date.now();
  if (dup) {
    ctx.db.update(schema.guideSuggestions).set({ count: dup.count + 1, sources: [...dup.sources, source].slice(-10), updatedAt: now }).where(eq(schema.guideSuggestions.id, dup.id)).run();
    emit(ctx, ownerId, { resource: "settings" });
    return toSuggestion({ ...dup, count: dup.count + 1, sources: [...dup.sources, source], updatedAt: now });
  }
  const id = Number(ctx.db.insert(schema.guideSuggestions).values({ ownerId, rule, normalized: norm, category, count: 1, sources: [source], status: "pending", createdAt: now, updatedAt: now }).run().lastInsertRowid);
  emit(ctx, ownerId, { resource: "settings" });
  return toSuggestion(ctx.db.select().from(schema.guideSuggestions).where(eq(schema.guideSuggestions.id, id)).get()!);
}

/**
 * 수정 diff나 버린 초안에서 규칙 하나를 뽑는 작업을 큐에 넣는다. 생성과 같은 실행기를 쓴다:
 * local-agent면 사용자의 워커가, 아니면 서버 워커가 처리한다(로컬 모드의 원문이 서버 모델로 새지 않는다).
 * 실패는 삼킨다(검수 흐름을 막지 않기 위해).
 */
export function queueLesson(ctx: AppContext, ownerId: string, input: { draftId: number; candidateId: number; channel: string; lang: string; before: string; after?: string; dropReason?: string; note?: string }): number | undefined {
  try {
    const settings = getSettings(ctx, ownerId);
    const prompt = editLessonPrompt({ channel: input.channel, lang: input.lang, before: input.before, after: input.after, dropReason: input.dropReason, note: input.note, currentGuide: settings.voice.guide || undefined });
    return ctx.db.$client.transaction(() => {
      assertSharedAdmission(ctx, ownerId, repoOfDraft(ctx, input.draftId));
      assertSharedQueueCapacity(ctx, ownerId);
      return Number(ctx.db.insert(schema.llmJobs).values({ ownerId, kind: "lesson", candidateId: input.candidateId, draftId: input.draftId, lessonKind: input.after !== undefined ? "edit" : "drop", meta: usesSharedModel(ctx, ownerId) ? { shared: { repos: [] } } : null, channel: input.channel, lang: input.lang, system: prompt.system, user: prompt.user, schemaJson: JSON.stringify(prompt.schema), executor: settings.llm.provider === "local-agent" ? "local" : "server", status: "pending", createdAt: Date.now() }).run().lastInsertRowid);
    }).immediate();
  } catch (e) {
    ctx.log.warn({ err: (e as Error).message }, "queueLesson failed");
    return undefined;
  }
}

/** lesson 결과 반영. 뽑을 게 없으면 undefined. */
export function applyLesson(ctx: AppContext, ownerId: string, draftId: number, kind: "edit" | "drop", result: { rule?: string; category?: string }): GuideSuggestion | undefined {
  const rule = String(result.rule ?? "").trim();
  const category = String(result.category ?? "none");
  if (!rule || category === "none" || rule.length > 160) return undefined;
  // 형식·구성 규칙은 그 채널의 모양에서 나온다(X를 줄이라는 규칙이 LinkedIn에 들어가면 안 된다). 채널 표시를 붙여 그 채널에만 쓴다.
  const channel = ["format", "structure"].includes(category) ? ctx.db.select({ channel: schema.drafts.channel }).from(schema.drafts).where(and(eq(schema.drafts.id, draftId), eq(schema.drafts.ownerId, ownerId))).get()?.channel : undefined;
  const scoped = channel && knownChannel(channel, getSettings(ctx, ownerId).customChannels) ? `${channelTag(channel as Channel)} ${rule}` : rule;
  return upsertSuggestion(ctx, ownerId, scoped, category, { kind, draftId, at: Date.now() });
}

/** 승인: 지침 끝에 한 줄 붙인다. */
export function acceptSuggestion(ctx: AppContext, ownerId: string, id: number): void {
  const r = ctx.db.select().from(schema.guideSuggestions).where(and(eq(schema.guideSuggestions.id, id), eq(schema.guideSuggestions.ownerId, ownerId))).get();
  if (!r) throw new NotFoundError("suggestion");
  const settings = getSettings(ctx, ownerId);
  const guide = settings.voice.guide.trim();
  // 지침은 모든 초안 프롬프트에 들어간다. 끝없이 붙지 않게 줄 수와 길이를 묶는다(설정 화면의 한도와 같다).
  // 이미 비슷한 줄이 있으면 붙이지 않고 승인만 기록한다(한도와 무관).
  const duplicate = guide.split("\n").some((l) => sameRule({ rule: l, normalized: normalizeText(l) }, r));
  const lines = guide.split("\n").filter((l) => l.trim()).length;
  if (!duplicate && lines >= GUIDE_MAX_LINES) throw new GenerationConflictError(say(settings.ui?.locale, `지침이 ${lines}줄로 한도(${GUIDE_MAX_LINES}줄)에 닿았습니다. 문체 화면에서 겹치거나 오래된 줄을 정리한 뒤 추가해 주세요.`, `Your guide has ${lines} lines, the limit is ${GUIDE_MAX_LINES}. Remove overlapping or old lines on the Voice page, then add it.`));
  if (!duplicate && guide.length + r.rule.length + 1 > GUIDE_MAX_CHARS) throw new GenerationConflictError(say(settings.ui?.locale, `지침이 ${guide.length}자로 한도(${GUIDE_MAX_CHARS}자)를 넘게 됩니다. 긴 줄을 줄이거나 정리한 뒤 추가해 주세요.`, `Your guide has ${guide.length} characters and would pass the ${GUIDE_MAX_CHARS}-character limit. Shorten or remove lines, then add it.`));
  if (!duplicate) updateSettings(ctx, ownerId, { voice: { ...settings.voice, guide: guide ? `${guide}\n${r.rule}` : r.rule, chosenAt: settings.voice.chosenAt ?? Date.now() } });
  ctx.db.update(schema.guideSuggestions).set({ status: "accepted", updatedAt: Date.now() }).where(eq(schema.guideSuggestions.id, id)).run();
  emit(ctx, ownerId, { resource: "settings" });
}

export function dismissSuggestion(ctx: AppContext, ownerId: string, id: number): void {
  const r = ctx.db.update(schema.guideSuggestions).set({ status: "dismissed", updatedAt: Date.now() }).where(and(eq(schema.guideSuggestions.id, id), eq(schema.guideSuggestions.ownerId, ownerId))).run();
  if (r.changes === 0) throw new NotFoundError("suggestion");
  emit(ctx, ownerId, { resource: "settings" });
}

/** "사실이 틀림": 그 글감의 원장 항목을 틀림으로 표시. */
export function disputeCandidateFacts(ctx: AppContext, ownerId: string, candidateId: number): number {
  return ctx.db.update(schema.changeLedger).set({ disputedAt: Date.now() }).where(and(eq(schema.changeLedger.ownerId, ownerId), eq(schema.changeLedger.candidateId, candidateId), isNull(schema.changeLedger.disputedAt))).run().changes;
}

export function disputedFor(ctx: AppContext, ownerId: string, repo: string): string[] {
  return ctx.db.select().from(schema.changeLedger).where(and(eq(schema.changeLedger.ownerId, ownerId), eq(schema.changeLedger.repo, repo), sql`${schema.changeLedger.disputedAt} is not null`)).orderBy(desc(schema.changeLedger.disputedAt)).limit(20).all().map((r) => r.text);
}

/** "글감 아님"으로 버린 횟수 (저장소별, 180일). 판단 프롬프트에 들어간다. */
export function repoDropCount(ctx: AppContext, ownerId: string, repo: string): number {
  const since = Date.now() - 180 * 86400e3;
  const rows = ctx.db.select().from(schema.feedback).where(and(eq(schema.feedback.ownerId, ownerId), eq(schema.feedback.reason, "not_worth"))).all().filter((f) => f.createdAt >= since);
  if (rows.length === 0) return 0;
  // feedback.targetId는 draft id(문자열) 또는 judgment id. 저장소로 잇기 위해 둘 다 후보를 거친다.
  let n = 0;
  for (const f of rows) {
    const tid = Number(f.targetId);
    const cid = f.targetType === "draft" ? ctx.db.select({ c: schema.drafts.candidateId }).from(schema.drafts).where(eq(schema.drafts.id, tid)).get()?.c : ctx.db.select({ c: schema.judgments.candidateId }).from(schema.judgments).where(eq(schema.judgments.id, tid)).get()?.c;
    if (cid === undefined) continue;
    const cand = ctx.db.select({ repo: schema.candidates.repo }).from(schema.candidates).where(eq(schema.candidates.id, cid)).get();
    if (cand?.repo === repo) n++;
  }
  return n;
}
