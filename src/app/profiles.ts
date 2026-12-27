import { reserveSharedExecution } from "./shared-quota.js";
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { profilePrompt, type ProfileMaterial } from "../core/prompts.js";
import { preferredPublicName } from "../core/public-name.js";
import { schema } from "../infra/db/index.js";
import { modelFor, runLlm } from "../infra/llm/providers.js";
import { recordLlmUsage } from "./llm-usage.js";
import { llmCallOptions } from "./llm-gateway.js";
import { guardsModelEndpoint } from "./net-policy.js";
import type { JobMeta, RepoProfile, RepoProfileView } from "../shared/types.js";
import { emit, NotFoundError, type AppContext } from "./context.js";
import { keyPoolOps } from "./keys.js";
import { getSettings } from "./settings.js";
import { localeOf, say } from "./i18n.js";

/**
 * 저장소 프로필: 정체성의 기준선.
 * README 해시가 바뀌면 다시 만든다. 사용자가 고친 필드(edits)는 재생성 뒤에도 우선한다.
 */

const EMPTY: RepoProfile = { what: "", audience: "", why: "", claims: [], stage: "unknown", limitations: [], naming: "", avoid: [], unreleased: [] };

export function readmeHash(readme: string, description?: string): string {
  return createHash("sha1").update(readme).update("\n").update(description ?? "").digest("hex").slice(0, 16);
}

/** 모델이 만든 프로필은 짧게 둔다(기준선이 길면 초안이 목록이 된다). */
// 공개하지 않은 기능은 README로 알 수 없다. 모델 출력에 섞여 와도 받지 않는다(0).
const GENERATED_LIMITS = { claims: 4, limitations: 5, avoid: 8, unreleased: 0 };
/** 사용자가 고친 값은 API가 받는 만큼 그대로 둔다. 조용히 잘리면 넣은 줄이 사라진다. */
export const EDIT_LIMITS = { claims: 6, limitations: 8, avoid: 12, unreleased: 12 };

function normalize(raw: unknown, limits = GENERATED_LIMITS): RepoProfile {
  const r = (raw ?? {}) as Partial<RepoProfile>;
  const strs = (x: unknown, n: number) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim()).slice(0, n) : []);
  const stage = ["experiment", "beta", "stable", "archived", "unknown"].includes(String(r.stage)) ? (r.stage as RepoProfile["stage"]) : "unknown";
  return { what: String(r.what ?? "").trim(), audience: String(r.audience ?? "").trim(), why: String(r.why ?? "").trim(), claims: strs(r.claims, limits.claims), stage, limitations: strs(r.limitations, limits.limitations), naming: String(r.naming ?? "").trim(), avoid: strs(r.avoid, limits.avoid), unreleased: strs(r.unreleased, limits.unreleased),
    // 승인한 한 줄은 사용자만 적는다(모델 출력에 섞여 와도 받지 않는다).
    ...(limits === EDIT_LIMITS ? { oneLinerKo: String(r.oneLinerKo ?? "").trim(), oneLinerEn: String(r.oneLinerEn ?? "").trim(), authored: r.authored === true } : {}) };
}

function merged(row: typeof schema.repoProfiles.$inferSelect): RepoProfileView {
  const base = normalize(row.profile);
  const edits = (row.edits ?? {}) as Partial<RepoProfile>;
  const profile = { ...base, ...normalize({ ...base, ...edits }, EDIT_LIMITS) };
  const editedFields = Object.keys(edits) as (keyof RepoProfile)[];
  const generated: RepoProfile = { ...base, oneLinerKo: "", oneLinerEn: "", authored: false };
  const auto = Object.fromEntries(editedFields.map((field) => [field, generated[field]])) as Partial<RepoProfile>;
  return { repo: row.repo, profile, editedFields, auto, model: row.model, updatedAt: row.updatedAt };
}

export function getProfile(ctx: AppContext, ownerId: string, repo: string): RepoProfileView | undefined {
  const row = ctx.db.select().from(schema.repoProfiles).where(and(eq(schema.repoProfiles.ownerId, ownerId), eq(schema.repoProfiles.repo, repo))).get();
  return row ? merged(row) : undefined;
}

export function listProfiles(ctx: AppContext, ownerId: string): RepoProfileView[] {
  return ctx.db.select().from(schema.repoProfiles).where(eq(schema.repoProfiles.ownerId, ownerId)).all().map(merged);
}

/** 프로필 저장. 사용자가 고친 필드(edits)는 건드리지 않는다. */
function saveProfile(ctx: AppContext, ownerId: string, repo: string, hash: string, profile: RepoProfile, model: string): void {
  const now = Date.now();
  const row = ctx.db.select().from(schema.repoProfiles).where(and(eq(schema.repoProfiles.ownerId, ownerId), eq(schema.repoProfiles.repo, repo))).get();
  if (row) ctx.db.update(schema.repoProfiles).set({ readmeHash: hash, profile: profile as Record<string, unknown>, model, generatedAt: now, updatedAt: now }).where(eq(schema.repoProfiles.id, row.id)).run();
  else ctx.db.insert(schema.repoProfiles).values({ ownerId, repo, readmeHash: hash, profile: profile as Record<string, unknown>, edits: null, model, generatedAt: now, createdAt: now, updatedAt: now }).run();
  emit(ctx, ownerId, { resource: "candidates" });
}

/** 이 저장소의 대기·진행 중인 프로필 작업. 저장소로 SQL에서 거르고, 프롬프트 원문은 읽지 않는다. */
export function pendingProfileJob(ctx: AppContext, ownerId: string, repo: string) {
  return ctx.db.select({ id: schema.llmJobs.id, status: schema.llmJobs.status, meta: schema.llmJobs.meta }).from(schema.llmJobs)
    .where(and(eq(schema.llmJobs.ownerId, ownerId), eq(schema.llmJobs.kind, "profile"), inArray(schema.llmJobs.status, ["pending", "claimed"]), sql`json_extract(${schema.llmJobs.meta}, '$.repo') = ${repo}`)).get();
}

/**
 * local-agent 모드: 프로필 생성을 사용자의 워커에 맡긴다. 원자료(README 등)가 서버 모델로 가지 않는다.
 * 같은 README로 대기 중인 작업이 있으면 그대로 둔다. README가 바뀌었으면 아직 시작하지 않은 옛 작업을 새 작업으로 바꾼다.
 * 워커가 이미 잡은 작업이 있으면 끝날 때까지 기다린다("busy").
 */
function queueProfile(ctx: AppContext, ownerId: string, material: ProfileMaterial, hash: string): "queued" | "exists" | "busy" {
  const open = pendingProfileJob(ctx, ownerId, material.repo);
  if (open?.meta?.readmeHash === hash) return "exists";
  if (open?.status === "claimed") return "busy";
  if (open) ctx.db.update(schema.llmJobs).set({ status: "failed", error: say(localeOf(ctx, ownerId), "새 README로 다시 요청되어 대체되었습니다.", "Replaced by a request for the new README."), finishedAt: Date.now() }).where(and(eq(schema.llmJobs.id, open.id), eq(schema.llmJobs.status, "pending"))).run();
  const prompt = profilePrompt(material);
  const id = Number(ctx.db.insert(schema.llmJobs).values({ ownerId, kind: "profile", candidateId: 0, meta: { repo: material.repo, readmeHash: hash, queuedAt: Date.now() }, system: prompt.system, user: prompt.user, schemaJson: JSON.stringify(prompt.schema), executor: "local", status: "pending", createdAt: Date.now() }).run().lastInsertRowid);
  emit(ctx, ownerId, { resource: "jobs", id });
  return "queued";
}

/**
 * 워커가 돌려준 프로필 반영. 작업을 넣을 때의 README 해시로 저장한다(그 뒤 README가 바뀌면 다음 수집이 다시 만든다).
 * 요청한 뒤에 모델이 더 새 프로필을 만들었으면(다른 경로로 재생성, 모드 전환) 덮지 않는다.
 * 사용자 수정은 기준이 아니다(generatedAt은 모델이 만들 때만 바뀐다). 기준 시각은 처음 요청한 시각이라 다시 시도해도 같다.
 * meta가 없으면 false.
 */
export function applyProfile(ctx: AppContext, ownerId: string, meta: JobMeta, result: unknown, model: string, jobCreatedAt: number): boolean {
  if (!meta.repo || !meta.readmeHash) return false;
  const queuedAt = meta.queuedAt ?? jobCreatedAt;
  const row = ctx.db.select({ generatedAt: schema.repoProfiles.generatedAt }).from(schema.repoProfiles).where(and(eq(schema.repoProfiles.ownerId, ownerId), eq(schema.repoProfiles.repo, meta.repo))).get();
  if (row?.generatedAt && row.generatedAt > queuedAt) return true;
  saveProfile(ctx, ownerId, meta.repo, meta.readmeHash, normalize(result), model);
  return true;
}

const isLocal = (ctx: AppContext, ownerId: string) => getSettings(ctx, ownerId).llm.provider === "local-agent";

/** 없거나 README가 바뀐 경우에만 생성. 반환값은 생성 여부(local-agent면 큐에 넣은 것). */
export async function ensureProfile(ctx: AppContext, ownerId: string, material: ProfileMaterial): Promise<"kept" | "created" | "refreshed" | "queued"> {
  const hash = readmeHash(material.readme, material.description);
  const row = ctx.db.select().from(schema.repoProfiles).where(and(eq(schema.repoProfiles.ownerId, ownerId), eq(schema.repoProfiles.repo, material.repo))).get();
  if (row && row.readmeHash === hash) return "kept";
  if (isLocal(ctx, ownerId)) return queueProfile(ctx, ownerId, material, hash) === "queued" ? "queued" : "kept";
  const profile = await generate(ctx, ownerId, material, true);
  saveProfile(ctx, ownerId, material.repo, hash, profile.profile, profile.model);
  return row ? "refreshed" : "created";
}

/**
 * 강제 재생성. 사용자가 고친 필드는 그대로 둔다.
 * local-agent면 큐에 넣고 지금의 프로필을 돌려준다. 워커가 같은 저장소를 이미 처리 중이면 busy.
 */
export async function regenerateProfile(ctx: AppContext, ownerId: string, material: ProfileMaterial): Promise<{ queued: boolean; busy?: boolean; profile?: RepoProfileView }> {
  const hash = readmeHash(material.readme, material.description);
  if (isLocal(ctx, ownerId)) {
    // 같은 README여도 사용자가 다시 만들라고 한 것이므로, 아직 시작하지 않은 작업은 새로 넣는다.
    const open = pendingProfileJob(ctx, ownerId, material.repo);
    if (open?.status === "claimed") return { queued: false, busy: true, profile: getProfile(ctx, ownerId, material.repo) };
    if (open) ctx.db.update(schema.llmJobs).set({ status: "failed", error: say(localeOf(ctx, ownerId), "새 요청으로 대체되었습니다.", "Replaced by a newer request."), finishedAt: Date.now() }).where(and(eq(schema.llmJobs.id, open.id), eq(schema.llmJobs.status, "pending"))).run();
    queueProfile(ctx, ownerId, material, hash);
    return { queued: true, profile: getProfile(ctx, ownerId, material.repo) };
  }
  const profile = await generate(ctx, ownerId, material);
  saveProfile(ctx, ownerId, material.repo, hash, profile.profile, profile.model);
  return { queued: false, profile: getProfile(ctx, ownerId, material.repo) };
}

export function editProfile(ctx: AppContext, ownerId: string, repo: string, edits: Partial<RepoProfile>): RepoProfileView {
  const row = ctx.db.select().from(schema.repoProfiles).where(and(eq(schema.repoProfiles.ownerId, ownerId), eq(schema.repoProfiles.repo, repo))).get();
  const now = Date.now();
  const clean = Object.fromEntries(Object.entries(edits).filter(([, v]) => v !== undefined));
  if (row) ctx.db.update(schema.repoProfiles).set({ edits: { ...(row.edits ?? {}), ...clean }, updatedAt: now }).where(eq(schema.repoProfiles.id, row.id)).run();
  else ctx.db.insert(schema.repoProfiles).values({ ownerId, repo, readmeHash: "", profile: EMPTY as unknown as Record<string, unknown>, edits: clean, model: "user", createdAt: now, updatedAt: now }).run();
  emit(ctx, ownerId, { resource: "candidates" });
  return getProfile(ctx, ownerId, repo)!;
}

export const PROFILE_FIELDS = ["what", "audience", "why", "claims", "stage", "limitations", "naming", "avoid", "unreleased", "oneLinerKo", "oneLinerEn", "authored"] as const satisfies readonly (keyof RepoProfile)[];

/** 직접 수정한 칸 하나를 자동 값으로 되돌린다. 자동으로 만든 값은 그대로 있으므로 고친 값만 뺀다. 다음에 다시 만들 때 이 칸도 새로 채워진다. */
export function resetProfileField(ctx: AppContext, ownerId: string, repo: string, field: keyof RepoProfile): RepoProfileView {
  const row = ctx.db.select().from(schema.repoProfiles).where(and(eq(schema.repoProfiles.ownerId, ownerId), eq(schema.repoProfiles.repo, repo))).get();
  if (!row) throw new NotFoundError("profile");
  const edits = row.edits ?? {};
  if (!Object.hasOwn(edits, field)) return merged(row);
  const rest = Object.fromEntries(Object.entries(edits).filter(([key]) => key !== field));
  ctx.db.update(schema.repoProfiles).set({ edits: Object.keys(rest).length ? rest : null, updatedAt: Date.now() }).where(eq(schema.repoProfiles.id, row.id)).run();
  emit(ctx, ownerId, { resource: "candidates" });
  return getProfile(ctx, ownerId, repo)!;
}

/** 서버 모델로 바로 만든다(local-agent가 아닐 때만). 분석 모델(다이제스트와 같은 등급)을 쓴다. */
async function generate(ctx: AppContext, ownerId: string, material: ProfileMaterial, background = false): Promise<{ profile: RepoProfile; model: string }> {
  const cfg = getSettings(ctx, ownerId).llm;
  const startedAt = Date.now();
  let res;
  reserveSharedExecution(ctx, ownerId, Date.now(), cfg, { background });
  try { res = await runLlm({ ...cfg }, profilePrompt(material), "digest", keyPoolOps(ctx), ctx.env.geminiKeys, undefined, { guardBaseUrl: guardsModelEndpoint(ctx, ownerId, cfg), ...llmCallOptions(ctx, ownerId) }); }
  catch (err) { recordLlmUsage(ctx, ownerId, cfg, startedAt, { failedModel: modelFor(cfg, "digest"), error: err }); throw err; }
  recordLlmUsage(ctx, ownerId, cfg, startedAt, { res });
  const profile = normalize(res.json);
  // 생성 모델이 고른 CLI 표기(tend)보다 제품 제목의 표기(Tend)를 쓴다.
  profile.naming = preferredPublicName(profile.naming, { siteName: material.siteName, readme: material.readme });
  return { profile, model: `${res.provider}/${res.model}${res.keyLabel ? `@${res.keyLabel}` : ""}` };
}
