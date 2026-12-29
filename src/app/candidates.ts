import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { inWindow } from "../core/cluster.js";
import { schema } from "../infra/db/index.js";
import type { Candidate, CandidateDetail, CandidateListItem, CandidateStatus, Channel, Decision, Draft, Evidence, FeedbackReason, Judgment, Publication, SignalKind } from "../shared/types.js";
import { emit, NotFoundError, type AppContext } from "./context.js";
import { getProfile } from "./profiles.js";
import { alreadyTold } from "./ledger.js";
import { crossLangNumberDiff, sourceConditionReview } from "../core/lint.js";
import { sourceConditionPrNumbers } from "../core/prompts.js";
import { localeOf } from "./i18n.js";
import { conditionReviewState } from "./condition-review.js";
import { anyRepo, sharedPrivate, type CrossRepo } from "./shared-guard.js";

const DAY = 24 * 3600 * 1000;

/** 목록은 큰 원문을 빼서 가볍게 두고, 소유자별 상세 응답은 대조용 원문을 제공한다. */
const forClient = (e: Evidence): Evidence => { const { readmeForChecks: _checks, mergedPrDetails: _prs, homepageSource: _homepage, ...rest } = e; void _checks; void _prs; void _homepage; return rest; };
export const toCandidate = (r: typeof schema.candidates.$inferSelect): Candidate => ({ id: r.id, type: r.type as Candidate["type"], title: r.title, repo: r.repo, key: r.key, evidence: forClient(r.evidence as Evidence), status: r.status as CandidateStatus, latestJudgmentId: r.latestJudgmentId ?? undefined, createdAt: r.createdAt, updatedAt: r.updatedAt });
export const toJudgment = (r: typeof schema.judgments.$inferSelect): Judgment => ({ id: r.id, candidateId: r.candidateId, scores: r.scores as Judgment["scores"], total: r.total, reasoning: r.reasoning, angle: r.angle ?? undefined, decision: r.decision as Decision, suggestedChannels: r.suggestedChannels as Channel[], model: r.model, overriddenDecision: (r.overriddenDecision as "draft" | "drop" | "defer" | null) ?? undefined, overrideReason: r.overrideReason ?? undefined, ...(r.purpose ? { purpose: r.purpose } : {}), createdAt: r.createdAt });
export const toDraft = (r: typeof schema.drafts.$inferSelect): Draft => ({ sourceExcerpt: r.sourceExcerpt ?? undefined, purpose: r.purpose ?? undefined, id: r.id, candidateId: r.candidateId, channel: r.channel as Channel, lang: r.lang, version: r.version, title: r.title ?? undefined, body: r.body, mediaHint: r.mediaHint ?? undefined, lint: r.lint, status: r.status as Draft["status"], model: r.model, voice: r.voice ?? undefined, createdAt: r.createdAt, updatedAt: r.updatedAt });
export const toPublication = (r: typeof schema.publications.$inferSelect): Publication => ({ id: r.id, candidateId: r.candidateId, draftId: r.draftId ?? undefined, channel: r.channel as Channel, lang: r.lang ?? undefined, url: r.url, ...(r.account ? { account: r.account } : {}), publishedAt: r.publishedAt, manualStats: r.manualStats ?? undefined, autoStats: r.autoStats ?? undefined, autoStatsAt: r.autoStatsAt ?? undefined });

export function getCandidateRow(ctx: AppContext, ownerId: string, id: number) {
  const row = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.id, id), eq(schema.candidates.ownerId, ownerId))).get();
  if (!row) throw new NotFoundError("candidate");
  return row;
}

/** 채널·언어마다 최신 유효 버전만 검토 대상으로 본다. 연결할 초안 ID가 없는 과거 게시 기록은 새 초안을 덮지 않는다. */
function unpublished<T extends { id: number; channel: string; lang: string; version: number; status: string }>(drafts: T[], publications: Pick<Publication, "draftId">[]): T[] {
  const latest = new Map<string, T>();
  for (const draft of drafts) {
    if (draft.status === "dropped") continue;
    const key = `${draft.channel}:${draft.lang}`;
    if (!latest.has(key) || latest.get(key)!.version < draft.version) latest.set(key, draft);
  }
  const published = new Set(publications.map((p) => p.draftId));
  return [...latest.values()].filter((d) => !published.has(d.id));
}

/** 목록에 보일 초안의 앞부분. 주소만 있는 줄과 코드 표시는 뺀다. 제목 후보 목록은 글이 아니다. */
function draftPreview(drafts: { id: number; channel: string; purpose: string | null; head: string }[]): CandidateListItem["draftPreview"] {
  const last = drafts.filter((d) => d.purpose !== "retitle").sort((a, b) => b.id - a.id)[0];
  const text = last?.head.split("\n").filter((line) => !/^\s*(?:https?:\/\/\S*|```.*)\s*$/.test(line)).join(" ").replace(/`/g, "").replace(/\s+/g, " ").trim();
  return text ? { channel: last!.channel as Channel, text } : undefined;
}

/**
 * 복사했지만 같은 글감·채널에 게시 기록이 없는 글. 글감·채널마다 하나로 센다(여러 판·언어를 복사해도 게시는 한 번이다).
 * 초안을 잇지 않은 예전 게시 기록도 게시로 본다.
 */
function copiedUnposted<T extends { id: number; candidateId: number; channel: string; status: string; purpose: string | null }>(drafts: T[], publications: { candidateId: number; channel: string }[]): T[] {
  const posted = new Set(publications.map((p) => `${p.candidateId}:${p.channel}`));
  const latest = new Map<string, T>();
  for (const d of drafts) {
    const key = `${d.candidateId}:${d.channel}`;
    // 제목 후보 목록(retitle)은 복사해도 게시할 글이 아니다.
    if (d.status !== "copied" || d.purpose === "retitle" || posted.has(key)) continue;
    if ((latest.get(key)?.id ?? -1) < d.id) latest.set(key, d);
  }
  return [...latest.values()];
}

/** 게시 여부를 물을 판. 복사는 게시가 아니므로(실제로 올렸는지 모른다) 사용자에게 확인을 받는다. 보관한 글감은 뺀다. */
export function awaitingPublication(ctx: AppContext, ownerId: string): { candidateId: number; draftId: number; channel: Channel; lang: string; copiedAt: number }[] {
  const copied = ctx.db.select({ id: schema.drafts.id, candidateId: schema.drafts.candidateId, channel: schema.drafts.channel, lang: schema.drafts.lang, status: schema.drafts.status, purpose: schema.drafts.purpose, copiedAt: schema.drafts.copiedAt, updatedAt: schema.drafts.updatedAt, candidateStatus: schema.candidates.status })
    .from(schema.drafts).innerJoin(schema.candidates, eq(schema.candidates.id, schema.drafts.candidateId))
    .where(and(eq(schema.drafts.ownerId, ownerId), eq(schema.drafts.status, "copied"))).all()
    .filter((d) => d.candidateStatus !== "dropped");
  if (!copied.length) return [];
  const publications = ctx.db.select({ candidateId: schema.publications.candidateId, channel: schema.publications.channel }).from(schema.publications).where(eq(schema.publications.ownerId, ownerId)).all();
  return copiedUnposted(copied, publications)
    .map((d) => ({ candidateId: d.candidateId, draftId: d.id, channel: d.channel as Channel, lang: d.lang, copiedAt: d.copiedAt ?? d.updatedAt }))
    .sort((a, b) => b.copiedAt - a.copiedAt);
}

export function listInbox(ctx: AppContext, ownerId: string): CandidateListItem[] {
  const rows = ctx.db.select().from(schema.candidates).where(eq(schema.candidates.ownerId, ownerId)).orderBy(desc(schema.candidates.updatedAt), desc(schema.candidates.id)).all();
  if (!rows.length) return [];
  // 소유자별 일괄 조회: 글감 수와 무관하게 쿼리 수를 유지하고 IN 인자 개수 제한도 피한다.
  const drafts = ctx.db.select({ id: schema.drafts.id, candidateId: schema.drafts.candidateId, channel: schema.drafts.channel, lang: schema.drafts.lang, version: schema.drafts.version, status: schema.drafts.status, purpose: schema.drafts.purpose, head: sql<string>`substr(${schema.drafts.body}, 1, 240)` }).from(schema.drafts).where(eq(schema.drafts.ownerId, ownerId)).all();
  const publications = ctx.db.select({ candidateId: schema.publications.candidateId, draftId: schema.publications.draftId, channel: schema.publications.channel }).from(schema.publications).where(eq(schema.publications.ownerId, ownerId)).all();
  const draftsByCandidate = new Map<number, typeof drafts>();
  for (const draft of drafts) {
    const group = draftsByCandidate.get(draft.candidateId) ?? [];
    group.push(draft); draftsByCandidate.set(draft.candidateId, group);
  }
  const publicationsByCandidate = new Map<number, Pick<Publication, "draftId">[]>();
  for (const publication of publications) {
    const group = publicationsByCandidate.get(publication.candidateId) ?? [];
    group.push({ draftId: publication.draftId ?? undefined }); publicationsByCandidate.set(publication.candidateId, group);
  }
  let completedCount = 0;
  const selected = rows.map((r) => {
    const left = unpublished(draftsByCandidate.get(r.id) ?? [], publicationsByCandidate.get(r.id) ?? []), preview = draftPreview(left);
    return { ...toCandidate(r), unpublishedDraftCount: left.length, ...(preview ? { draftPreview: preview } : {}) };
  })
    .filter((c) => {
      if (["new", "judged", "drafted"].includes(c.status) || (c.status === "published" && c.unpublishedDraftCount > 0)) return true;
      return completedCount++ < 200;
    });
  const js = ctx.db.select().from(schema.judgments).where(and(eq(schema.judgments.ownerId, ownerId), inArray(schema.judgments.id, ctx.db.select({ id: schema.candidates.latestJudgmentId }).from(schema.candidates).where(eq(schema.candidates.ownerId, ownerId))))).all();
  const byId = new Map(js.map((j) => [j.id, toJudgment(j)]));
  // 게시 여부를 물을 판 수. 이미 읽은 초안·게시 기록으로 센다(쿼리를 늘리지 않는다).
  const dropped = new Set(rows.filter((r) => r.status === "dropped").map((r) => r.id));
  const awaiting = new Map<number, number>();
  for (const d of copiedUnposted(drafts, publications)) if (!dropped.has(d.candidateId)) awaiting.set(d.candidateId, (awaiting.get(d.candidateId) ?? 0) + 1);
  return selected.map((c) => ({ ...c, judgment: c.latestJudgmentId ? byId.get(c.latestJudgmentId) ?? null : null, ...(awaiting.has(c.id) ? { awaitingPublication: awaiting.get(c.id) } : {}) }));
}

export function getCandidateDetail(ctx: AppContext, ownerId: string, id: number): CandidateDetail {
  const c = getCandidateRow(ctx, ownerId, id);
  const judgments = ctx.db.select().from(schema.judgments).where(eq(schema.judgments.candidateId, id)).orderBy(desc(schema.judgments.createdAt)).all().map(toJudgment);
  // 기존 저장 문안을 바꾸지 않고 현재 원문의 조건 확인만 상세 응답에 반영한다.
  const conditionReview = sourceConditionReview(sourceConditionPrNumbers(c.evidence as Evidence), localeOf(ctx, ownerId));
  const profile = getProfile(ctx, ownerId, c.repo);
  const draftRows = ctx.db.select().from(schema.drafts).where(eq(schema.drafts.candidateId, id)).all();
  const drafts = draftRows.map((r) => {
    const d = toDraft(r);
    // README·홈페이지만으로 쓴 소개는 PR 원문을 쓰지 않았으므로 PR 조건 확인 경고를 붙이지 않는다.
    const review = conditionReviewState(r, c.evidence as Evidence, profile?.profile);
    return { ...d, conditionReview: review, lint: [...d.lint.filter((l) => l.rule !== "source_conditions_need_review"), ...(conditionReview && r.sourceScope !== "readme" && !review.autoChecked ? [conditionReview] : [])] };
  });
  const draftById = new Map(draftRows.map((d) => [d.id, d]));
  const publications = ctx.db.select().from(schema.publications).where(eq(schema.publications.candidateId, id)).all().map((r) => {
    const draft = r.draftId === null ? undefined : draftById.get(r.draftId);
    return toPublication(!r.lang && draft?.channel === r.channel && draft.ownerId === r.ownerId ? { ...r, lang: draft.lang } : r);
  });
  const signals = ctx.db.select().from(schema.signals).where(eq(schema.signals.candidateId, id)).orderBy(desc(schema.signals.occurredAt)).limit(30).all().map((s) => ({ id: s.id, kind: s.kind as SignalKind, title: s.title, occurredAt: s.occurredAt }));
  return { ...(sharedPrivate(ctx, ownerId, c.repo) ? { sharedBlocked: "private" as const } : {}), candidate: { ...toCandidate(c), evidence: c.evidence as Evidence }, unpublishedDraftCount: unpublished(drafts, publications).length, judgments, drafts, publications, signals, profile, told: alreadyTold(ctx, ownerId, c.repo, { excludeCandidateId: c.id, limit: 20 }), consistency: crossLangNumberDiff(drafts) };
}

const DEFERRED_BY_EDITOR = "deferred by editor";

/** 이미 돌고 있던 분석·초안이 끝나면서 보류를 풀지 않게 한다. 보류한 뒤 새로 요청한 작업은 표시가 없어 평소처럼 반영된다. */
function markRunningJobs(ctx: AppContext, ownerId: string, id: number, deferred: boolean): void {
  const running = ctx.db.select({ id: schema.llmJobs.id, meta: schema.llmJobs.meta }).from(schema.llmJobs)
    .where(and(eq(schema.llmJobs.ownerId, ownerId), eq(schema.llmJobs.candidateId, id), inArray(schema.llmJobs.kind, ["digest", "judge", "draft"]), inArray(schema.llmJobs.status, ["pending", "claimed"]))).all();
  for (const job of running) if (Boolean(job.meta?.deferred) !== deferred) ctx.db.update(schema.llmJobs).set({ meta: { ...job.meta, deferred } }).where(eq(schema.llmJobs.id, job.id)).run();
}

export function setCandidateStatus(ctx: AppContext, ownerId: string, id: number, status: CandidateStatus): void {
  const c = getCandidateRow(ctx, ownerId, id);
  // 판단이 "초안"이라 한 글감을, 초안을 보기 전에(judged) 보류하면 판단 번복이다. 다음 판단이 사용자의 기준을 알도록 남긴다.
  // 초안이 이미 있는 글감의 보류는 "나중에 올리기"일 수 있어 번복으로 보지 않는다. 보류를 풀면 번복 기록도 지운다.
  // 보관했다가 되돌린 글감에는 "drop"이 남아 있다. 이미 거둔 결정이므로 새 보류로 바꿔 적는다.
  const judgment = c.latestJudgmentId ? ctx.db.select().from(schema.judgments).where(eq(schema.judgments.id, c.latestJudgmentId)).get() : undefined;
  if (status === "deferred" && c.status === "judged" && judgment && judgment.decision === "draft" && (!judgment.overriddenDecision || judgment.overriddenDecision === "drop")) {
    ctx.db.update(schema.judgments).set({ overriddenDecision: "defer", overrideReason: DEFERRED_BY_EDITOR }).where(eq(schema.judgments.id, judgment.id)).run();
    ctx.db.insert(schema.feedback).values({ ownerId, targetType: "judgment", targetId: String(judgment.id), reason: "other", note: DEFERRED_BY_EDITOR, createdAt: Date.now() }).run();
  } else if (status !== "deferred" && c.status === "deferred" && judgment?.overriddenDecision === "defer") {
    ctx.db.update(schema.judgments).set({ overriddenDecision: null, overrideReason: null }).where(eq(schema.judgments.id, judgment.id)).run();
    ctx.db.delete(schema.feedback).where(and(eq(schema.feedback.ownerId, ownerId), eq(schema.feedback.targetType, "judgment"), eq(schema.feedback.targetId, String(judgment.id)), eq(schema.feedback.note, DEFERRED_BY_EDITOR))).run();
  }
  markRunningJobs(ctx, ownerId, id, status === "deferred");
  ctx.db.update(schema.candidates).set({ status, updatedAt: Date.now() }).where(eq(schema.candidates.id, id)).run();
  emit(ctx, ownerId, { resource: "candidates", id });
}

/** 판단 오버라이드. 사유는 feedback에 남아 다음 판단 프롬프트에 들어간다. */
export function overrideJudgment(ctx: AppContext, ownerId: string, id: number, decision: "draft" | "drop", reason: FeedbackReason, note?: string): void {
  const c = getCandidateRow(ctx, ownerId, id);
  if (c.latestJudgmentId) ctx.db.update(schema.judgments).set({ overriddenDecision: decision, overrideReason: note ?? reason }).where(eq(schema.judgments.id, c.latestJudgmentId)).run();
  ctx.db.insert(schema.feedback).values({ ownerId, targetType: "judgment", targetId: String(c.latestJudgmentId ?? id), reason, note: note ?? null, createdAt: Date.now() }).run();
  markRunningJobs(ctx, ownerId, id, false);
  ctx.db.update(schema.candidates).set({ status: decision === "drop" ? "dropped" : "judged", updatedAt: Date.now() }).where(eq(schema.candidates.id, id)).run();
  emit(ctx, ownerId, { resource: "candidates", id });
}

/**
 * 최근의 판단 번복. 글감 제목·점수·판단·사용자의 결정을 함께 넘겨, 판단이 "어떤 글감을 왜 뒤집었는지"를 보고 기준을 맞추게 한다.
 * (예전에는 "other: manual draft request" 한 줄만 남아 무엇을 뒤집었는지 알 수 없었다.) 가중치는 자동으로 바꾸지 않는다.
 */
export function recentOverrides(ctx: AppContext, ownerId: string, limit = 5, cross: CrossRepo = anyRepo()): string[] {
  const rows = ctx.db.select({ j: schema.judgments, title: schema.candidates.title, repo: schema.candidates.repo }).from(schema.judgments).innerJoin(schema.candidates, eq(schema.candidates.id, schema.judgments.candidateId))
    .where(and(eq(schema.judgments.ownerId, ownerId), isNotNull(schema.judgments.overriddenDecision))).orderBy(desc(schema.judgments.id)).limit(limit * 5).all().filter((r) => cross.allows(r.repo)).slice(0, limit);
  for (const r of rows) cross.use(r.repo);
  return rows.map(({ j, title }) => {
    const s = j.scores as Record<string, number>;
    const scores = ["runnable", "numbers", "lesson", "novelty", "audience"].map((k) => `${k} ${s[k] ?? 0}`).join(", ");
    const why = j.overrideReason && j.overrideReason !== "manual draft request" ? ` (${j.overrideReason})` : "";
    const rubric = j.purpose === "introduction" ? " on the introduction rubric (runnable, novelty, audience only)" : "";
    return `"${title}": you said ${j.decision} (${j.total}/10${rubric}; ${scores}) → editor chose ${j.overriddenDecision}${why}`;
  });
}

export function listByStatus(ctx: AppContext, status: CandidateStatus, ownerId?: string) {
  const where = ownerId ? and(eq(schema.candidates.status, status), eq(schema.candidates.ownerId, ownerId)) : eq(schema.candidates.status, status);
  return ctx.db.select().from(schema.candidates).where(where).all();
}

export function recentPublishedTitles(ctx: AppContext, ownerId: string, days: number, cross: CrossRepo = anyRepo()): string[] {
  const since = Date.now() - days * DAY;
  const pubs = ctx.db.select().from(schema.publications).where(and(eq(schema.publications.ownerId, ownerId), gte(schema.publications.publishedAt, since))).all();
  return pubs.map((p) => {
    const c = ctx.db.select().from(schema.candidates).where(eq(schema.candidates.id, p.candidateId)).get();
    if (!c || !cross.allows(c.repo)) return null;
    cross.use(c.repo);
    return `${c.title} (${p.channel})`;
  }).filter((x): x is string => Boolean(x));
}

/** 수집마다 열린 후보의 기본 사실을 최신으로. 다이제스트·omp 요약은 지우지 않는다. */
export function refreshEvidence(ctx: AppContext, ownerId: string, repo: string, incoming: Evidence): number {
  const rows = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.ownerId, ownerId), eq(schema.candidates.repo, repo))).all();
  let n = 0;
  for (const c of rows) {
    if (["dropped", "published"].includes(c.status)) continue;
    const cur = c.evidence as Evidence;
    // README에서 온 한계는 README 결과로 통째로 바꾼다(빈 것도 반영). 다이제스트가 채운 한계만 README가 비어 있을 때 지킨다.
    const keepDigest = cur.limitationsSource === "digest" && !incoming.limitations?.length;
    const limitations = keepDigest ? cur.limitations : incoming.limitations;
    const limitationsSource = keepDigest ? "digest" as const : incoming.limitationsSource ?? "readme" as const;
    // 값이 없는 필드(일시적 조회 실패)는 기존 사실을 지우지 않는다.
    const defined = Object.fromEntries(Object.entries(incoming).filter(([, v]) => v !== undefined)) as Partial<Evidence>;
    // 지난 창의 글감은 자기 릴리스를 설명한다. 새 릴리스의 버전·노트로 덮어쓰지 않는다.
    const past = !inWindow(c.createdAt, Date.now());
    const merged: Evidence = { ...cur, ...defined, homepage: incoming.homepage, homepageSource: incoming.homepageSource, ...(past ? { version: cur.version, releaseNotes: cur.releaseNotes, commitSubjects: cur.commitSubjects } : {}), limitations, limitationsSource, highlights: cur.highlights, highlightsAt: cur.highlightsAt, ompSummary: cur.ompSummary ?? incoming.ompSummary, windowReleaseNotes: cur.windowReleaseNotes };
    ctx.db.update(schema.candidates).set({ evidence: merged as Record<string, unknown> }).where(eq(schema.candidates.id, c.id)).run();
    n++;
  }
  return n;
}

/**
 * 구 글감(신호 종류별 키: release:/milestone:/in-progress:/new-repo:)을 저장소 × 10일 창으로 합친다.
 * 한 번만 돌고(키가 repo:/blog:로 시작하면 건너뜀) 되돌릴 수 없으므로 시작 시 백업 뒤에 부른다.
 */
export function migrateLegacyCandidates(ctx: AppContext): { merged: number; renamed: number } {
  const legacy = ctx.db.select().from(schema.candidates).all().filter((c) => !c.key.startsWith("repo:") && !c.key.startsWith("blog:"));
  if (legacy.length === 0) return { merged: 0, renamed: 0 };
  let merged = 0, renamed = 0;
  const RANK: Record<string, number> = { release: 4, "new-repo": 3, "in-progress": 2, milestone: 1 };
  ctx.db.transaction((tx) => {
    const groups = new Map<string, typeof legacy>();
    for (const c of legacy) { const k = `${c.ownerId}|${c.repo}`; groups.set(k, [...(groups.get(k) ?? []), c]); }
    for (const rows of groups.values()) {
      // 닫힌 것(버림·발행)은 합치지 않고 키만 바꾼다.
      const closed = rows.filter((c) => ["dropped", "published"].includes(c.status));
      const open = rows.filter((c) => !["dropped", "published"].includes(c.status)).sort((a, b) => a.createdAt - b.createdAt);
      for (const c of closed) { tx.update(schema.candidates).set({ key: uniqueKey(tx, c.ownerId, `repo:${c.repo}:${new Date(c.createdAt).toISOString().slice(0, 10)}`) }).where(eq(schema.candidates.id, c.id)).run(); renamed++; }
      // 10일 창으로 묶는다.
      const windows: (typeof open)[] = [];
      for (const c of open) { const w = windows.at(-1); if (w && c.createdAt - w[0].createdAt < 10 * DAY) w.push(c); else windows.push([c]); }
      for (const w of windows) {
        const counted = w.map((c) => ({ c, drafts: tx.select().from(schema.drafts).where(eq(schema.drafts.candidateId, c.id)).all() }));
        counted.sort((a, b) => b.drafts.length - a.drafts.length || (RANK[b.c.type] ?? 0) - (RANK[a.c.type] ?? 0) || b.c.createdAt - a.c.createdAt);
        const keeper = counted[0].c;
        const strongest = w.reduce((t, c) => ((RANK[c.type] ?? 0) > (RANK[t.type] ?? 0) ? c : t), keeper);
        const milestones = w.filter((c) => c.type === "milestone").map((c) => { const [metric, th] = (c.key.split("#")[1] ?? "stars-0").split("-"); return { metric: metric as "stars" | "downloads", threshold: Number(th), at: c.createdAt }; });
        const ev = keeper.evidence as Evidence;
        const highlights = ev.highlights?.length ? ev.highlights : (w.map((c) => (c.evidence as Evidence).highlights).find((h) => h?.length) ?? undefined);
        let nextVersion = Math.max(0, ...counted[0].drafts.map((d) => d.version)) + 1;
        for (const { c, drafts } of counted.slice(1)) {
          tx.update(schema.signals).set({ candidateId: keeper.id }).where(eq(schema.signals.candidateId, c.id)).run();
          for (const d of drafts) tx.update(schema.drafts).set({ candidateId: keeper.id, version: nextVersion++ }).where(eq(schema.drafts.id, d.id)).run();
          tx.update(schema.judgments).set({ candidateId: keeper.id }).where(eq(schema.judgments.candidateId, c.id)).run();
          tx.update(schema.publications).set({ candidateId: keeper.id }).where(eq(schema.publications.candidateId, c.id)).run();
          tx.delete(schema.llmJobs).where(eq(schema.llmJobs.candidateId, c.id)).run();
          tx.delete(schema.candidates).where(eq(schema.candidates.id, c.id)).run();
          merged++;
        }
        const latestJ = tx.select().from(schema.judgments).where(eq(schema.judgments.candidateId, keeper.id)).orderBy(desc(schema.judgments.createdAt)).get();
        const status = counted[0].drafts.length || counted.slice(1).some((x) => x.drafts.length) ? "drafted" : keeper.status;
        tx.update(schema.candidates).set({
          key: uniqueKey(tx, keeper.ownerId, `repo:${keeper.repo}:${new Date(w[0].createdAt).toISOString().slice(0, 10)}`),
          type: strongest.type, title: strongest.type === keeper.type ? keeper.title : strongest.title,
          evidence: { ...ev, highlights, highlightsAt: highlights ? ev.highlightsAt ?? Date.now() : ev.highlightsAt, milestones: milestones.length ? milestones : ev.milestones } as Record<string, unknown>,
          latestJudgmentId: latestJ?.id ?? keeper.latestJudgmentId, status, updatedAt: Date.now(),
        }).where(eq(schema.candidates.id, keeper.id)).run();
        renamed++;
      }
    }
  });
  return { merged, renamed };
}

export type Tx = Parameters<Parameters<AppContext["db"]["transaction"]>[0]>[0];
/** 같은 날 창이 닫히고 다시 열리면 키가 겹친다. 접미사로 피한다. */
export function uniqueKey(tx: Tx, ownerId: string, base: string): string {
  let key = base;
  for (let i = 2; i < 100; i++) {
    const hit = tx.select({ id: schema.candidates.id }).from(schema.candidates).where(and(eq(schema.candidates.ownerId, ownerId), eq(schema.candidates.key, key))).get();
    if (!hit) return key;
    key = `${base}#${i}`;
  }
  return `${base}#${Date.now()}`;
}
