import { AsyncLocalStorage } from "node:async_hooks";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { schema } from "../infra/db/index.js";
import type { LlmConfig, SharedBlock } from "../shared/types.js";
import { emit, GenerationConflictError, type AppContext } from "./context.js";
import { githubAccess } from "./github-access.js";
import { localeOf } from "./i18n.js";
import { failureText } from "./job-errors.js";
import { getSettings } from "./settings.js";
import { usesSharedModel } from "./shared-quota.js";
import { listEnabledSources } from "./sources.js";
import type { GhRepo } from "../infra/github/client.js";

/**
 * 공유 모델(운영자 키)을 쓸 수 있는지. 본인 키와 로컬 에이전트에는 적용하지 않는다.
 * - 비공개 저장소의 내용은 보내지 않는다. 공개로 확인되지 않은 저장소도 보내지 않는다.
 * - 만 18세 이상이라고 확인하기 전에는 쓰지 않는다(여러 사람이 로그인하는 배포). 확인한 시각만 설정에 저장한다.
 * - EEA·영국·스위스에서는 쓰지 않는다. 국가는 요청마다 앞단이 붙인 코드로만 판단하고, IP와 국가는 저장하지 않는다.
 * 넣을 때(assertSharedAdmission) 먼저 거르고, 모델을 부르기 직전(assertSharedCall)에 다시 확인한다.
 */
export class SharedModelBlockedError extends GenerationConflictError {
  /**
   * shown은 지금 접속한 사람에게 응답으로만 보이는 문장이다. message는 여러 곳에서 로그에 남으므로 어디에서 접속했는지 드러나지 않는 코드로 둔다:
   * 지역 이유는 하나로 줄인다. 작업에 저장하는 이유도 이 코드다.
   */
  declare readonly message: `shared_${Exclude<SharedBlock, "europe" | "unknown_region"> | "region" | "recheck"}`;
  constructor(readonly shown: string, readonly reason: SharedBlock | "recheck") { super(`shared_${reason === "europe" || reason === "unknown_region" ? "region" : reason}`); }
}
const blocked = (ctx: AppContext, ownerId: string, reason: SharedBlock | "recheck") => new SharedModelBlockedError(failureText(`shared_${reason}`, localeOf(ctx, ownerId)), reason);

// ── 지역 ─────────────────────────────────────────────

/** EU 27개국과 그 일부인 지역(올란드, 프랑스 해외 지역), 아이슬란드·리히텐슈타인·노르웨이, 영국, 스위스. EU는 나라를 특정하지 못한 유럽 주소에 붙는 코드다. */
const EUROPE = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE AX GF GP MQ RE YT MF IS LI NO GB CH EU".split(" "));
export type Region = "ok" | "europe" | "unknown_region";

/** Cloudflare의 CF-IPCountry. 없거나 XX(알 수 없음)·T1(Tor)이면 확인하지 못한 것이다. */
export function regionOf(country: string | undefined): Region {
  const code = country?.trim().toUpperCase() ?? "";
  if (!/^[A-Z]{2}$/.test(code) || code === "XX") return "unknown_region";
  return EUROPE.has(code) ? "europe" : "ok";
}

/** 지금 처리 중인 요청의 지역. 요청 밖(예약 작업, 웹훅, 서버 워커)에서는 비어 있다. */
const request = new AsyncLocalStorage<Region | null>();
export const withRegion = <T>(region: Region, work: () => T): T => request.run(region, work);
/** 요청에서 시작했지만 이용자가 시킨 일이 아닌 작업을 예약 작업과 같은 기준으로 돌린다. */
export const outsideRequest = <T>(work: () => T): T => request.run(null, work);

/** 예약 작업은 접속이 없어 국가를 알 수 없다. 마지막 접속에서 쓸 수 있었는지만 메모리에 두고 이 기간 안에서만 믿는다. 서버를 다시 시작하면 사라진다. */
export const REGION_MEMORY_MS = 14 * 86_400_000;
const lastVisit = new WeakMap<AppContext["db"], Map<string, { ok: boolean; at: number }>>();

/** 접속을 기억한다. 확인하지 못한 접속은 앞선 기록을 바꾸지 않는다. 막혀 있던 예약 작업을 이제 돌릴 수 있게 됐으면 true. */
export function noteVisit(ctx: AppContext, ownerId: string, region: Region, now = Date.now()): boolean {
  if (!ctx.env.publicService || region === "unknown_region") return false;
  const visits = lastVisit.get(ctx.db) ?? new Map<string, { ok: boolean; at: number }>();
  lastVisit.set(ctx.db, visits);
  const before = visits.get(ownerId);
  visits.set(ownerId, { ok: region === "ok", at: now });
  return region === "ok" && !(before?.ok && now - before.at <= REGION_MEMORY_MS);
}

/** 지역 때문에 공유 모델을 쓸 수 없는 이유. 여러 사람이 로그인하는 배포에서만 본다(혼자 쓰는 서버의 키는 이용자 자신의 것이다). */
export function regionBlock(ctx: AppContext, ownerId: string, now = Date.now()): "europe" | "unknown_region" | undefined {
  if (!ctx.env.publicService) return undefined;
  const here = request.getStore();
  if (here) return here === "ok" ? undefined : here;
  const visit = lastVisit.get(ctx.db)?.get(ownerId);
  if (!visit || now - visit.at > REGION_MEMORY_MS) return "unknown_region";
  return visit.ok ? undefined : "europe";
}

/** 공유 모델을 쓸 수 없는 계정 쪽 이유. 지역은 이용자가 바꿀 수 없으므로 먼저 본다. admitted: 요청에서 지역을 이미 확인한 작업. */
export function accountBlock(ctx: AppContext, ownerId: string, opts: { now?: number; admitted?: boolean } = {}): "europe" | "unknown_region" | "age" | undefined {
  if (!ctx.env.publicService) return undefined;
  return (opts.admitted ? undefined : regionBlock(ctx, ownerId, opts.now)) ?? (getSettings(ctx, ownerId).sharedModelAdultAt ? undefined : "age");
}

// ── 저장소 공개 여부 ─────────────────────────────────

const visibility = new WeakMap<AppContext["db"], Map<string, { private: boolean; at: number }>>();
const slot = (ownerId: string, repo: string) => `${ownerId}\n${repo.toLowerCase()}`;
/** 저장소가 아닌 글감: RSS로 읽은 공개 블로그 글, 이용자가 제목을 다시 지으려고 붙여 넣은 글. */
const notRepo = (repo: string) => /^blog(?:-retitle)?:/.test(repo);

export function noteRepoVisibility(ctx: AppContext, ownerId: string, repo: string, isPrivate: boolean, now = Date.now()): void {
  const map = visibility.get(ctx.db) ?? new Map<string, { private: boolean; at: number }>();
  visibility.set(ctx.db, map);
  const before = map.get(slot(ownerId, repo));
  map.set(slot(ownerId, repo), { private: isPrivate, at: now });
  // 열어 둔 글감 화면이 막힌 이유를 바로 보이게 한다.
  if ((before?.private ?? false) !== isPrivate) emit(ctx, ownerId, { resource: "candidates" });
}

/** 마지막으로 확인한 공개 여부. 확인한 적이 없으면 undefined. */
export function knownVisibility(ctx: AppContext, ownerId: string, repo: string | undefined): "public" | "private" | undefined {
  if (!repo) return undefined;
  if (notRepo(repo)) return "public";
  const known = visibility.get(ctx.db)?.get(slot(ownerId, repo));
  return known && (known.private ? "private" : "public");
}

/** 계정을 지울 때 메모리에 남은 기록도 지운다. */
export function forgetSharedGuard(ctx: AppContext, ownerId: string): void {
  lastVisit.get(ctx.db)?.delete(ownerId);
  const map = visibility.get(ctx.db);
  for (const key of map?.keys() ?? []) if (key.startsWith(`${ownerId}\n`)) map!.delete(key);
}

/** GitHub에 지금 공개인지 묻는다. 찾을 수 없거나 묻지 못하면 undefined이고, 공개로 알던 기록도 버린다. */
export async function checkVisibility(ctx: AppContext, ownerId: string, repo: string | undefined, maxAgeMs = 0): Promise<"public" | "private" | undefined> {
  if (!repo) return undefined;
  if (notRepo(repo)) return "public";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return undefined;
  const known = visibility.get(ctx.db)?.get(slot(ownerId, repo));
  if (known && Date.now() - known.at < maxAgeMs) return known.private ? "private" : "public";
  const lower = repo.toLowerCase();
  const installations = listEnabledSources(ctx, { ownerId, kind: "github" })
    .filter((s) => s.targets.some((t) => t.toLowerCase() === lower || t.toLowerCase() === lower.split("/")[0])).map((s) => (s.options?.installationId ? Number(s.options.installationId) : undefined));
  for (const installationId of new Set([...installations, undefined])) {
    try {
      const { gh } = await githubAccess(ctx, ownerId, installationId);
      const found = await gh.get<GhRepo>(`/repos/${repo}`);
      if (typeof found?.private !== "boolean") continue;
      noteRepoVisibility(ctx, ownerId, repo, found.private);
      return found.private ? "private" : "public";
    } catch (err) { ctx.log.warn({ repo, err: err instanceof Error ? err.message : String(err) }, "repository visibility check failed"); }
  }
  if (known && !known.private) visibility.get(ctx.db)?.delete(slot(ownerId, repo));
  return undefined;
}

/** 계정마다 미리 확인해 두는 저장소 수. */
const REFRESH_LIMIT = 100;
/** 공유 모델을 쓰는 계정의 글감 저장소를 미리 확인한다(서버 시작과 매시간). 예시·피드백을 프롬프트에 넣을지와 화면 안내가 이 기록을 쓴다. */
export async function refreshVisibility(ctx: AppContext): Promise<void> {
  const rows = ctx.db.select({ ownerId: schema.candidates.ownerId, repo: schema.candidates.repo }).from(schema.candidates).orderBy(desc(schema.candidates.updatedAt)).all();
  const byOwner = new Map<string, Set<string>>();
  for (const r of rows) {
    const repos = byOwner.get(r.ownerId) ?? new Set<string>();
    byOwner.set(r.ownerId, repos);
    if (!notRepo(r.repo) && repos.size < REFRESH_LIMIT) repos.add(r.repo);
  }
  for (const [ownerId, repos] of byOwner) {
    if (!usesSharedModel(ctx, ownerId)) continue;
    for (const repo of repos) await checkVisibility(ctx, ownerId, repo, 20 * 3600_000);
  }
}

// ── 막는 곳 ──────────────────────────────────────────

/** 작업을 넣기 전. 이미 아는 이유로 거절될 작업은 만들지 않는다. 공개 여부를 아직 모르면 넣고, 부르기 직전에 확인한다. */
export function assertSharedAdmission(ctx: AppContext, ownerId: string, repo: string | undefined): void {
  if (!usesSharedModel(ctx, ownerId)) return;
  const account = accountBlock(ctx, ownerId);
  if (account) throw blocked(ctx, ownerId, account);
  if (knownVisibility(ctx, ownerId, repo) === "private") throw blocked(ctx, ownerId, "private");
}

/**
 * 모델을 부르기 직전. repos는 프롬프트에 내용이 들어간 저장소 전부다(첫째가 글감의 저장소).
 * admitted: 이용자의 요청에서 지역을 이미 확인하고 넣은 작업. 예약 작업은 지금 다시 본다.
 */
export async function assertSharedCall(ctx: AppContext, ownerId: string, config: LlmConfig, input: { repos: (string | undefined)[]; admitted?: boolean }): Promise<void> {
  if (!usesSharedModel(ctx, ownerId, config)) return;
  const account = accountBlock(ctx, ownerId, { admitted: input.admitted });
  if (account) throw blocked(ctx, ownerId, account);
  const [own, ...others] = input.repos;
  // 방금 비공개로 바뀐 것도 놓치지 않게 앞선 확인을 다시 쓰지 않고 부를 때마다 묻는다.
  const [seen, ...rest] = await Promise.all([own, ...new Set(others.filter((repo) => repo !== own))].map((repo) => checkVisibility(ctx, ownerId, repo)));
  if (seen !== "public") throw blocked(ctx, ownerId, seen ?? "unknown_repo");
  if (rest.some((other) => other !== "public")) throw blocked(ctx, ownerId, "recheck");
}

export const recheckNeeded = (ctx: AppContext, ownerId: string) => blocked(ctx, ownerId, "recheck");

/**
 * 다른 글감에서 온 재료(예시 글, 피드백, 제목)를 프롬프트에 넣어도 되는가. 공유 모델이면 공개로 확인한 저장소의 것만 고르고(allows),
 * 실제로 넣은 것의 저장소만 used에 남긴다(부르기 직전에 다시 확인한다). 고르지 않은 저장소까지 남기면 그 저장소가 사라졌을 때 작업이 멈춘다.
 */
export type CrossRepo = { allows: (repo: string | undefined) => boolean; use: (repo: string | undefined) => void; used: Set<string> };
export function crossRepo(ctx: AppContext, ownerId: string): CrossRepo {
  const shared = usesSharedModel(ctx, ownerId), used = new Set<string>();
  return { used, allows: (repo) => !shared || knownVisibility(ctx, ownerId, repo) === "public", use: (repo) => { if (shared && repo) used.add(repo); } };
}
/** 가리지 않는다(화면 표시처럼 모델로 보내지 않는 곳). */
export const anyRepo = (): CrossRepo => ({ allows: () => true, use: () => {}, used: new Set() });

/**
 * 작업에 남기는 공유 모델 기준. 요청 밖에서 넣은 작업(예약 작업과 그 다음 단계)은 scheduled로 표시해 부르기 직전에 지역을 다시 본다.
 * 자동 작업 몫(background)과는 다르다: 예약으로 시작한 판단·초안도 한도는 지금까지처럼 센다.
 */
export const sharedMeta = (repos: string[]): { repos: string[]; scheduled?: true } => ({ repos, ...(request.getStore() ? {} : { scheduled: true as const }) });

/** 초안의 글감 저장소. 초안이나 글감이 지워졌으면 undefined. */
export const repoOfDraft = (ctx: AppContext, draftId: number): string | undefined =>
  ctx.db.select({ repo: schema.candidates.repo }).from(schema.drafts).innerJoin(schema.candidates, eq(schema.candidates.id, schema.drafts.candidateId)).where(eq(schema.drafts.id, draftId)).get()?.repo;
/**
 * 판단 번복 기록(feedback)의 저장소. 판단이 없던 글감의 번복은 판단 번호 자리에 글감 번호가 들어가 있어 다른 저장소의 판단으로 읽힐 수 있다.
 * 그 판단에 같은 사유가 남아 있을 때만 믿는다.
 */
export const repoOfOverride = (ctx: AppContext, judgmentId: number, why: string): string | undefined =>
  ctx.db.select({ repo: schema.candidates.repo }).from(schema.judgments).innerJoin(schema.candidates, eq(schema.candidates.id, schema.judgments.candidateId)).where(and(eq(schema.judgments.id, judgmentId), isNotNull(schema.judgments.overriddenDecision), eq(schema.judgments.overrideReason, why))).get()?.repo;

/** 공유 모델을 쓰는 계정에서 비공개로 확인된 저장소인가(화면 안내와 이번 주 한 편 고르기). */
export const sharedPrivate = (ctx: AppContext, ownerId: string, repo: string, llm = getSettings(ctx, ownerId).llm): boolean =>
  knownVisibility(ctx, ownerId, repo) === "private" && usesSharedModel(ctx, ownerId, llm);
