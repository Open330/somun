import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { outranks } from "../core/releases.js";
import { clusterKeyFor, inWindow, PR_THRESHOLD, strongerType, windowKey, type CandidateType, type SignalLike } from "../core/cluster.js";
import { schema } from "../infra/db/index.js";
import type { Evidence, PrProgress, SignalKind } from "../shared/types.js";
import { emit, type AppContext } from "./context.js";
import { uniqueKey } from "./candidates.js";
import { listEnabledSources } from "./sources.js";

const DAY = 24 * 3600 * 1000;

export type IncomingSignal = { kind: SignalKind; repo: string; ref: string; title: string; payload: Record<string, unknown>; occurredAt: number };
export type ClusterContext = { latestReleaseAt?: number; repoCreatedAt?: number; recentPrCount?: number };

/** 신호 저장 + 후보 묶기. 같은 ref는 한 번만. 연속 릴리스는 10일 내 열린 릴리스 후보에 병합. */
export function ingestSignals(ctx: AppContext, ownerId: string, sourceId: number, incoming: IncomingSignal[], cluster: ClusterContext, evidence: Evidence): { inserted: number; candidates: string[] } {
  let inserted = 0;
  const touched = new Set<string>();
  const now = Date.now();
  ctx.db.transaction((tx) => {
    for (const s of incoming) {
      const dup = tx.select().from(schema.signals).where(and(eq(schema.signals.ownerId, ownerId), eq(schema.signals.ref, s.ref))).get();
      if (dup) {
        // 예전 제목 전용 신호를 재수집으로 보완한다. 신호·글감·초안을 새로 만들지 않는다.
        if (s.kind === "pr_merged" && typeof s.payload.body === "string" && JSON.stringify(dup.payload) !== JSON.stringify(s.payload)) {
          tx.update(schema.signals).set({ payload: { ...(dup.payload as Record<string, unknown>), ...s.payload } }).where(eq(schema.signals.id, dup.id)).run();
          if (dup.candidateId) {
            const cand = tx.select().from(schema.candidates).where(and(eq(schema.candidates.ownerId, ownerId), eq(schema.candidates.id, dup.candidateId))).get();
            if (cand) touched.add(cand.key);
          }
        }
        continue;
      }
      const ck = clusterKeyFor(s as SignalLike, cluster);
      let candidateId: number | null = null;
      if (ck) {
        // 블로그 글은 저장소가 아니라 글 단위. 나머지는 저장소 × 10일 창 하나에 모은다.
        const existing = ck.type === "blog"
          ? tx.select().from(schema.candidates).where(and(eq(schema.candidates.ownerId, ownerId), eq(schema.candidates.key, ck.key))).get()
          : tx.select().from(schema.candidates).where(and(eq(schema.candidates.ownerId, ownerId), eq(schema.candidates.repo, s.repo))).all()
              .filter((c) => isOpen(c, now))
              .sort((a, b) => b.createdAt - a.createdAt)[0];
        const milestone = s.kind === "star_milestone" || s.kind === "download_milestone"
          ? { metric: (s.kind === "star_milestone" ? "stars" : "downloads") as "stars" | "downloads", threshold: Number(s.payload.threshold ?? 0), at: s.occurredAt }
          : null;
        if (existing) {
          candidateId = existing.id;
          const cur = existing.evidence as Evidence;
          const ms = milestone ? [...(cur.milestones ?? []).filter((m) => !(m.metric === milestone.metric && m.threshold === milestone.threshold)), milestone] : cur.milestones;
          const type = strongerType(existing.type as CandidateType, ck.type);
          // 더 강한 신호가 오면 제목이 바뀐다. 같은 등급의 릴리스는 최신 태그일 때만.
          let title = existing.title;
          if (type !== existing.type) title = ck.title;
          else if (ck.type === "release" && existing.type === "release") {
            // 지금 제목의 릴리스(같은 제목의 릴리스 신호)와 비교한다. 제목을 쪼개 태그를 추측하지 않는다.
            const current = tx.select().from(schema.signals).where(and(eq(schema.signals.candidateId, existing.id), eq(schema.signals.kind, "release"), eq(schema.signals.title, existing.title))).get();
            if (!current || outranks(String(s.payload.tag ?? ""), s.occurredAt, String((current.payload as { tag?: string }).tag ?? ""), current.occurredAt)) title = ck.title;
          }
          // 판단 뒤에 더 강한 신호(새 릴리스·유형 승격)가 합쳐지면 예전 판단이 지금 내용을 설명하지 못한다. 다시 판단받도록 되돌린다.
          // 초안이 있는 후보는 사용자의 검토 중 작업을 건드리지 않도록 그대로 둔다.
          const hasDrafts = Boolean(tx.select({ id: schema.drafts.id }).from(schema.drafts).where(eq(schema.drafts.candidateId, existing.id)).get());
          const reopened = (type !== existing.type || title !== existing.title) && ["judged", "deferred"].includes(existing.status) && !hasDrafts;
          tx.update(schema.candidates).set({ ...(reopened ? { status: "new" as const } : {}), type, title, evidence: { ...cur, ...Object.fromEntries(Object.entries(evidence).filter(([, v]) => v !== undefined)), windowReleaseNotes: withReleaseNote(withNoteTimes(tx, existing.id, cur.windowReleaseNotes), s), mergedPrTitles: type === "in-progress" ? withPrTitle(cur.mergedPrTitles, s) : cur.mergedPrTitles, milestones: ms, highlights: cur.highlights, highlightsAt: cur.highlightsAt, limitations: cur.limitationsSource === "digest" && !evidence.limitations?.length ? cur.limitations : evidence.limitations, limitationsSource: cur.limitationsSource === "digest" && !evidence.limitations?.length ? "digest" : evidence.limitationsSource } as Record<string, unknown>, updatedAt: now }).where(eq(schema.candidates.id, existing.id)).run();
          touched.add(existing.key);
        } else {
          const key = ck.type === "blog" ? ck.key : uniqueKey(tx, ownerId, windowKey(s.repo, now));
          const ev: Evidence = { ...evidence, windowReleaseNotes: withReleaseNote(undefined, s), mergedPrTitles: ck.type === "in-progress" ? withPrTitle(undefined, s) : undefined, milestones: milestone ? [milestone] : undefined };
          candidateId = Number(tx.insert(schema.candidates).values({ ownerId, type: ck.type, title: ck.title, repo: s.repo, key, evidence: ev as Record<string, unknown>, status: "new", createdAt: now, updatedAt: now }).run().lastInsertRowid);
          touched.add(key);
        }
      }
      tx.insert(schema.signals).values({ ownerId, sourceId, kind: s.kind, repo: s.repo, ref: s.ref, title: s.title, payload: s.payload, occurredAt: s.occurredAt, candidateId }).run();
      inserted++;
    }
    for (const key of touched) {
      const cand = tx.select().from(schema.candidates).where(and(eq(schema.candidates.ownerId, ownerId), eq(schema.candidates.key, key))).get();
      // 릴리스는 직전 30일, 진행 중 글감은 그것을 만든 최근 7일의 PR을 함께 묶는다(앞서 수집돼 고아로 남은 PR 포함).
      const span = cand?.type === "release" ? 30 * DAY : cand?.type === "in-progress" ? 7 * DAY : 0;
      if (!cand) continue;
      const orphans = span ? tx.select().from(schema.signals).where(and(eq(schema.signals.ownerId, ownerId), eq(schema.signals.repo, cand.repo), eq(schema.signals.kind, "pr_merged"), isNull(schema.signals.candidateId))).all() : [];
      let titles = (cand.evidence as Evidence).mergedPrTitles;
      let attached = 0;
      for (const o of orphans) {
        if (cand.updatedAt - o.occurredAt > span) continue;
        // 최근 릴리스에 이미 들어간 PR(릴리스 시점 이전)은 진행 중 작업이 아니다.
        if (cand.type === "in-progress" && cluster.latestReleaseAt !== undefined && o.occurredAt <= cluster.latestReleaseAt) continue;
        tx.update(schema.signals).set({ candidateId: cand.id }).where(eq(schema.signals.id, o.id)).run();
        titles = withPrTitle(titles, { kind: "pr_merged", title: o.title, payload: o.payload as Record<string, unknown> });
        attached++;
      }
      if (attached) {
        const ev = cand.evidence as Evidence;
        tx.update(schema.candidates).set({ evidence: { ...ev, mergedPrTitles: titles } as Record<string, unknown> }).where(eq(schema.candidates.id, cand.id)).run();
      }
      const details = tx.select().from(schema.signals).where(and(eq(schema.signals.ownerId, ownerId), eq(schema.signals.candidateId, cand.id), eq(schema.signals.kind, "pr_merged"))).orderBy(desc(schema.signals.occurredAt)).all()
        .flatMap((s) => {
          const p = s.payload as { number?: number; body?: string; url?: string; bodyTruncated?: boolean };
          return typeof p.body === "string" && p.body.trim() && p.number && p.url ? [{ number: p.number, title: s.title, body: p.body, url: p.url, bodyTruncated: p.bodyTruncated }] : [];
        }).slice(0, 20);
      const current = tx.select().from(schema.candidates).where(eq(schema.candidates.id, cand.id)).get()!;
      const currentEvidence = current.evidence as Evidence;
      if (JSON.stringify(details) !== JSON.stringify(currentEvidence.mergedPrDetails ?? [])) {
        // 새 조건을 읽지 않은 요약으로 업데이트 초안을 다시 쓰지 않는다. 기존 글은 보존한다.
        tx.update(schema.candidates).set({ evidence: { ...currentEvidence, mergedPrDetails: details.length ? details : undefined, highlightsAt: undefined } as Record<string, unknown> }).where(eq(schema.candidates.id, cand.id)).run();
      }
    }
  });
  if (inserted || touched.size) emit(ctx, ownerId, { resource: "candidates" });
  return { inserted, candidates: [...touched] };
}

/**
 * 글감에 붙는 PR 제목을 근거에 쌓는다(고아 PR을 붙일 때와 진행 중 글감이 직접 받을 때 같은 규칙).
 * 같은 제목의 다른 PR이 하나로 합쳐지지 않게 번호를 붙여 "제목 (#N)"으로 둔다. 최근 20개.
 */
function withPrTitle(titles: string[] | undefined, s: Pick<IncomingSignal, "kind" | "title" | "payload">): string[] | undefined {
  if (s.kind !== "pr_merged") return titles;
  const n = (s.payload as { number?: number }).number;
  const label = n ? `${s.title} (#${n})` : s.title;
  if (titles?.includes(label)) return titles;
  return [...(titles ?? []), label].slice(-20);
}

/** 시각 없이 저장된 예전 노트에 릴리스 신호의 게시 시각을 채운다(정렬해 최신을 남길 수 있게). */
function withNoteTimes(tx: Pick<AppContext["db"], "select">, candidateId: number, notes: Evidence["windowReleaseNotes"]): Evidence["windowReleaseNotes"] {
  if (!notes?.some((n) => n.at === undefined)) return notes;
  const times = new Map(tx.select({ payload: schema.signals.payload, at: schema.signals.occurredAt }).from(schema.signals).where(and(eq(schema.signals.candidateId, candidateId), eq(schema.signals.kind, "release"))).all().map((r) => [String((r.payload as { tag?: string }).tag ?? ""), r.at]));
  return notes.map((n) => (n.at === undefined ? { ...n, at: times.get(n.tag) } : n));
}

/** 릴리스 신호의 노트를 글감 근거에 쌓는다(같은 태그는 한 번). */
function withReleaseNote(notes: Evidence["windowReleaseNotes"], s: IncomingSignal): Evidence["windowReleaseNotes"] {
  if (s.kind !== "release") return notes;
  const tag = String(s.payload.tag ?? s.ref);
  if (notes?.some((n) => n.tag === tag)) return notes;
  // 수집기는 최신 릴리스부터 보낸다. 게시 시각으로 정렬한 뒤 최신 10개를 남긴다(오래된 것부터, 끝이 최신).
  return [...(notes ?? []), { tag, notes: String(s.payload.body ?? "").slice(0, 1500), at: s.occurredAt }].sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).slice(-10);
}

/** 새 신호를 받는 글감: 끝나지 않았고 10일 창 안에 있다. */
const isOpen = (c: { status: string; createdAt: number }, now: number) => !["published", "dropped"].includes(c.status) && inWindow(c.createdAt, now);

/**
 * PR이 몇 개 더 병합되면 글감이 생기는지. 마지막 수집까지 저장한 신호로 세고, 수집할 때와 같이 최근 릴리스에 들어간 PR은 뺀다.
 * 열린 글감이 있는 저장소는 새 PR이 그 글감에 붙어 새 글감이 생기지 않으므로 뺀다. 지금 연결된 저장소만 본다.
 */
export function prProgress(ctx: AppContext, ownerId: string): PrProgress[] {
  const now = Date.now();
  const targets = new Set(listEnabledSources(ctx, { ownerId, kind: "github" }).flatMap((s) => s.targets.map((t) => t.toLowerCase())));
  const repos = ctx.db.selectDistinct({ repo: schema.signals.repo }).from(schema.signals)
    .where(and(eq(schema.signals.ownerId, ownerId), eq(schema.signals.kind, "pr_merged"), gt(schema.signals.occurredAt, now - 7 * DAY))).all()
    .map((r) => r.repo).filter((repo) => targets.has(repo.toLowerCase()) || targets.has(repo.split("/")[0].toLowerCase()));
  if (!repos.length) return [];
  const open = new Set(ctx.db.select({ repo: schema.candidates.repo, status: schema.candidates.status, createdAt: schema.candidates.createdAt }).from(schema.candidates)
    .where(eq(schema.candidates.ownerId, ownerId)).all().filter((c) => isOpen(c, now)).map((c) => c.repo));
  return repos.filter((repo) => !open.has(repo)).flatMap((repo) => {
    const { recentPrs, latestReleaseAt } = latestForRepo(ctx, ownerId, repo);
    const merged = recentPrs.filter((p) => latestReleaseAt === undefined || p.at > latestReleaseAt).length;
    return merged > 0 && merged < PR_THRESHOLD ? [{ repo, merged, needed: PR_THRESHOLD - merged }] : [];
  }).sort((a, b) => b.merged - a.merged || a.repo.localeCompare(b.repo));
}

export function latestForRepo(ctx: AppContext, ownerId: string, repo: string) {
  const rows = ctx.db.select().from(schema.signals).where(and(eq(schema.signals.ownerId, ownerId), eq(schema.signals.repo, repo))).orderBy(desc(schema.signals.occurredAt)).limit(50).all();
  const latestRelease = rows.find((r) => r.kind === "release");
  const num = (r: typeof rows[number] | undefined) => (r ? Number((r.payload as { threshold?: number })?.threshold ?? 0) : undefined);
  return {
    latestReleaseAt: latestRelease?.occurredAt,
    recentPrCount: rows.filter((r) => r.kind === "pr_merged" && Date.now() - r.occurredAt < 7 * DAY).length,
    /** 최근 7일에 이미 저장한 PR(ref·머지 시각). 수집할 때마다 같은 PR을 다시 받아 오므로 개수는 ref로 중복을 빼고 센다. */
    recentPrs: rows.filter((r) => r.kind === "pr_merged" && Date.now() - r.occurredAt < 7 * DAY).map((r) => ({ ref: r.ref, at: r.occurredAt })),
    lastStarThreshold: num(rows.find((r) => r.kind === "star_milestone")),
    lastDownloadThreshold: num(rows.find((r) => r.kind === "download_milestone")),
  };
}
