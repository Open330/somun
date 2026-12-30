import { callModel, notSent } from "./model-call.js";
import { outsideRequest, recheckNeeded, SharedModelBlockedError, withRegion } from "./shared-guard.js";
import { SharedQuotaError, usesSharedModel } from "./shared-quota.js";
import { isBetterRepair, keepsEdit } from "../core/draft-repair.js";
import { judgmentTextIssues } from "../core/judgment-text.js";
import { INTRODUCTION_CRITIC_SCHEMA, INTRODUCTION_CRITIC_SYSTEM, INTRODUCTION_EDITOR_SYSTEM, introductionCritiquePrompt, introductionEditPrompt, KOREAN_CRITIC_SCHEMA, KOREAN_CRITIC_SYSTEM, koreanCritiquePrompt } from "../core/introduction-editor.js";
import { draftPurposeOf, koreanRegister } from "../core/prompts.js";
import { voiceGuideFor } from "../core/voice.js";
import { introFactsEligible, introFactsHint, introStory, retellMaterial, storyEligible } from "./intro-pipeline.js";
import { confirmedGaps, OWN_CHECK_SCHEMA, OWN_CHECK_SYSTEM, OWN_CHECK_TOKENS, OWN_WRITER_CALLS, ownCheckPrompt, ownIssueText, ownProblems, ownPickPrompt, ownRereadPrompt, OWN_PICK_SCHEMA, OWN_VERSIONS, offersVersions, pickedIndex, usesOwnClaude, VERSIONS_ASK, withVersions } from "../core/own-writer.js";
import { STORY_KINDS, storyBlock } from "../core/story.js";
import { assembleRetell, isRetellChannel, RETELL_CHECK_SCHEMA, RETELL_CHECK_SYSTEM, RETELL_SYSTEM, retellCheckPrompt, retellLang, retellProblems, retellPrompt, retellSchema, retellStory, type RetellInput } from "../core/retell.js";
import { channelSpec, type Channel } from "../core/channels.js";
import { asc, eq, inArray, and } from "drizzle-orm";
import { schema } from "../infra/db/index.js";
import { LlmError, llmFailureKind, modelFor } from "../infra/llm/providers.js";
import { recordLlmUsage } from "./llm-usage.js";
import { isBlockedError } from "../infra/net.js";
import { localeOf, say } from "./i18n.js";
import type { AppContext } from "./context.js";
import { SIDE_JOB_KINDS } from "../shared/types.js";
import type { JobFailure } from "./job-errors.js";
import { claimJob, completeJob, pendingJobs } from "./jobs.js";
import { getSettings } from "./settings.js";
import { recentUpstreamFailure } from "./keys.js";
import { readSourceExcerptResult } from "./source-excerpt.js";
import { draftIssues, readJobDraft, repairPrompt, repairSchemaJson, SOURCE_EDIT_SYSTEM, worthRepairing } from "./draft-repair.js";
import type { LlmResult } from "../infra/llm/providers.js";
import type { Job } from "../shared/types.js";

/** 자동 보정 상한. 한 번으로는 길이·링크 같은 형식 위반이 남는 일이 잦았다(2026-11-12 실측). 비용 상한을 위해 횟수를 묶는다. */
export const REPAIR_ATTEMPTS = 3;
/** 판단 문장이 깨졌을 때 다시 묻는 횟수. */
export const JUDGMENT_RETRIES = 2;

/**
 * 생성한 초안이 고칠 수 있는 린트에 걸리면, 걸린 내용을 알려 주고 다시 쓰게 한다(최대 REPAIR_ATTEMPTS번).
 * 다시 쓴 쪽이 더 나을 때만 바꾼다. 나아지지 않은 시도는 버리고 가장 나은 판에서 상한까지 다시 시도한다. 남은 위반은 초안의 린트로 화면에 보인다.
 */
async function repairDraft(ctx: AppContext, ownerId: string, job: Job, first: LlmResult, run: (user: string, schemaJson?: string, system?: string) => Promise<LlmResult>): Promise<LlmResult> {
  if (job.sourceExcerpt?.adapted) {
    const selected = readSourceExcerptResult(first.json, job.sourceExcerpt, job.schemaJson);
    job = { ...job, sourceExcerpt: { ...job.sourceExcerpt, sourceBody: selected.sourceBody } };
  }
  let current = first;
  let before = draftIssues(ctx, ownerId, job, first.json, true);
  if (!before?.length || !worthRepairing(ctx, ownerId, job.candidateId)) return first;
  const settings = getSettings(ctx, ownerId);
  const text = (r: LlmResult) => JSON.stringify(readJobDraft(job, r.json, settings.customChannels, settings.bannedPhrases));
  for (let attempt = 1; attempt <= REPAIR_ATTEMPTS && before?.length; attempt++) {
    try {
      const next = await run(repairPrompt(job, current.json, before, settings.customChannels, settings.bannedPhrases), repairSchemaJson(job, current.json), job.sourceExcerpt?.adapted ? SOURCE_EDIT_SYSTEM : undefined);
      const after = draftIssues(ctx, ownerId, job, next.json);
      const better = isBetterRepair(before, after, { before: text(current), after: text(next) });
      ctx.log.info({ jobId: job.id, attempt, before: before.map((l) => l.rule), after: after?.map((l) => l.rule), kept: better ? "repaired" : "previous" }, "draft repair");
      // 모델 출력은 매번 달라서 한 번 나빠졌다고 멈추면 고칠 수 있던 위반이 남는다(2026-11-12 실측). 가장 나은 판에서 상한까지 다시 시도한다.
      if (!better) continue;
      current = next;
      before = after;
    } catch (err) {
      ctx.log.warn({ jobId: job.id, attempt, err: err instanceof Error ? err.message : String(err) }, "draft repair failed; keeping the best draft so far");
      break;
    }
  }
  return current;
}

/** 비평·수정 반복 상한. */
export const INTRODUCTION_CRITIQUE_ROUNDS = 2;

type Run = (user: string, schemaJson?: string, system?: string) => Promise<LlmResult>;
type Critique = { publishable: boolean; problems: string[] };

/** 원문 대조 비평 + (한국어면) 표현 전용 비평. 표현 비평은 인용이 초안에 실제로 있는 지적만 쓴다. 표현 비평이 실패해도 일반 비평으로 계속한다. */
async function critiqueIntroduction(ctx: AppContext, job: Job, body: string, run: Run, round: number): Promise<Critique> {
  const critique = (await run(introductionCritiquePrompt(job.user, body, job.lang ?? "ko"), JSON.stringify(INTRODUCTION_CRITIC_SCHEMA), INTRODUCTION_CRITIC_SYSTEM)).json as { publishable?: unknown; problems?: unknown };
  const problems = (Array.isArray(critique?.problems) ? critique.problems : []).filter((p): p is string => typeof p === "string" && p.trim().length > 0).slice(0, 8);
  if ((job.lang ?? "ko").toLowerCase().startsWith("ko")) {
    // 한국어 표현만 따로 본다. 사실·형식까지 보는 비평은 flash-lite에서 한국어 문제를 거의 잡지 못했다(r12).
    try {
      const ko = (await run(koreanCritiquePrompt(body), JSON.stringify(KOREAN_CRITIC_SCHEMA), KOREAN_CRITIC_SYSTEM)).json as { problems?: unknown };
      for (const p of Array.isArray(ko?.problems) ? ko.problems.slice(0, 6) : []) {
        const { quote, why, fix } = (p ?? {}) as { quote?: unknown; why?: unknown; fix?: unknown };
        if (typeof quote === "string" && quote.trim() && body.includes(quote.trim())) problems.push(`“${quote.trim()}”: ${typeof why === "string" ? why : ""}${typeof fix === "string" && fix.trim() ? ` → ${fix.trim()}` : ""}`);
      }
    } catch (err) {
      ctx.log.warn({ jobId: job.id, round, err: err instanceof Error ? err.message : String(err) }, "korean critique failed");
    }
  }
  return { publishable: critique?.publishable === true, problems };
}

/**
 * 첫 소개(X·Threads)의 비평·수정 단계(core/introduction-editor). 같은 모델이 독립 검토 기준으로 원문과 대조해 문제를 인용해 적고,
 * 그 목록과 남은 형식 위반을 고치게 한다. 그대로 게시할 만하다는 답이 나오거나 상한에 닿으면 멈춘다.
 * 형식 위반이 늘거나 새로 생긴 수정본은 버린다. 원문 발췌를 그대로 옮기는 초안은 고치지 않는다.
 */
async function editIntroduction(ctx: AppContext, ownerId: string, job: Job, current: LlmResult, run: Run, rounds = INTRODUCTION_CRITIQUE_ROUNDS): Promise<LlmResult> {
  // 승인 문장을 요구한 X·Threads 소개는 그 문장(+링크)이 글 전부다. 비평·편집은 승인 문장을 바꿀 수만 있어 건너뛴다(채널 해요체 지시와도 부딪힌다).
  if (ctx.env.introductionEditor === false || draftPurposeOf(null, job.user) !== "introduction" || !["x", "threads"].includes(job.channel ?? "") || job.sourceExcerpt || job.approvedLine) return current;
  const settings = getSettings(ctx, ownerId);
  let before = draftIssues(ctx, ownerId, job, current.json);
  if (before === null) return current;
  for (let round = 1; round <= rounds; round++) {
    try {
      const body = readJobDraft(job, current.json, settings.customChannels, settings.bannedPhrases).body;
      const { publishable, problems } = await critiqueIntroduction(ctx, job, body, run, round);
      const remaining = before.map((issue) => `${issue.rule}${issue.detail ? `: ${issue.detail}` : ""}`);
      ctx.log.info({ jobId: job.id, round, publishable, problems, lint: before.map((l) => l.rule) }, "introduction critique");
      if (publishable && !problems.length && !before.length) break;
      if (!problems.length && !remaining.length) break;
      const edited = await run(introductionEditPrompt(job.user, body, job.lang ?? "ko", [...problems, ...remaining], koreanRegister(channelSpec(job.channel as Channel, settings.customChannels).identity?.tone)), job.schemaJson, INTRODUCTION_EDITOR_SYSTEM);
      const after = draftIssues(ctx, ownerId, job, edited.json);
      const editedBody = after === null ? "" : readJobDraft(job, edited.json, settings.customChannels, settings.bannedPhrases).body;
      const keep = after !== null && editedBody.trim().length > 0 && keepsEdit(before, after);
      ctx.log.info({ jobId: job.id, round, after: after?.map((l) => l.rule), kept: keep ? "edited" : "previous" }, "introduction edit");
      if (!keep) continue;
      current = edited;
      before = after;
    } catch (err) {
      ctx.log.warn({ jobId: job.id, round, err: err instanceof Error ? err.message : String(err) }, "introduction critique failed; keeping the draft");
      break;
    }
  }
  return current;
}

/** 다시 쓰기 시도 상한. 시도마다 쓰기 1회와 원문 대조 1회다. */
export const RETELL_ATTEMPTS = 2;
/** 다시 쓰기 전체의 시간 상한. 작업 하나의 상한(180초)을 다 쓰면 원래 초안의 형식 보정까지 못 한다. */
export const RETELL_TIMEOUT_MS = 75_000;

/**
 * 이야기가 있는 첫 소개를 채널 구성에 맞춰 다시 쓴다(core/retell). 형식 점검과 원문 대조를 모두 통과한 글만 돌려준다.
 * 통과하지 못하면 undefined이고, 원래 초안이 전과 같은 보정·편집을 거친다.
 */
async function retellIntroduction(ctx: AppContext, ownerId: string, job: Job, first: LlmResult, run: Run): Promise<LlmResult | undefined> {
  const channel = job.channel;
  if (ctx.env.introductionEditor === false || !job.story || job.sourceExcerpt || job.approvedLine || !isRetellChannel(channel) || !retellLang(job.lang ?? "ko") || !worthRepairing(ctx, ownerId, job.candidateId)) return undefined;
  const settings = getSettings(ctx, ownerId), story = retellStory(channel, job.story), material = retellMaterial(ctx, ownerId, job, story);
  if (!material) return undefined;
  const read = (json: unknown) => readJobDraft(job, json, settings.customChannels, settings.bannedPhrases);
  const draft = read(first.json), lang = job.lang ?? "ko";
  // 문체 지침까지 읽고 쓴 첫 초안이 해요체면 그대로 따른다. 채널 어조만 보면 이용자가 고른 해요체를 합니다체로 바꾼다.
  const register = /(?:아요|어요|예요|해요|돼요|줘요|봐요)[.!。！]/.test(draft.body) && !/니다[.!。！]/.test(draft.body) ? "해요체" : koreanRegister(channelSpec(channel, settings.customChannels).identity?.tone);
  const input: RetellInput = { ...material, channel, lang, register, story, guide: voiceGuideFor(settings.voice, lang, channel), draft };
  let problems: string[] = [];
  for (let attempt = 1; attempt <= RETELL_ATTEMPTS; attempt++) {
    try {
      const res = await run(retellPrompt(input, problems), JSON.stringify(retellSchema(input)), RETELL_SYSTEM), json = assembleRetell(res.json, input);
      const issues = json ? draftIssues(ctx, ownerId, job, json) : null;
      if (!json || !issues) { problems = ["A part was empty. Fill every part."]; continue; }
      const checked = issues.length ? undefined : retellProblems((await run(retellCheckPrompt(input, read(json)), JSON.stringify(RETELL_CHECK_SCHEMA), RETELL_CHECK_SYSTEM)).json);
      ctx.log.info({ jobId: job.id, attempt, issues: issues.map((l) => l.rule), problems: checked?.length }, "introduction retell");
      if (checked && !checked.length) return { ...res, json };
      problems = issues.length ? issues.map((l) => `${l.rule}${l.detail ? `: ${l.detail}` : ""}`) : checked ?? [];
    } catch (err) {
      ctx.log.warn({ jobId: job.id, attempt, err: err instanceof Error ? err.message : String(err) }, "introduction retell failed; keeping the draft");
      return undefined;
    }
  }
  return undefined;
}

/** 본인 Claude의 다시 읽기·대조에 쓰는 시간 상한. 작업 하나의 상한(180초) 안에서 첫 글을 쓸 시간을 남긴다. */
export const OWN_WRITER_TIMEOUT_MS = 110_000;

/**
 * 본인 Claude로 쓴 글을 처음 보는 사람으로 다시 읽고, 자료와 대조해 걸린 문장만 고친다(core/own-writer).
 * 첫 글까지 합쳐 OWN_WRITER_CALLS.server번을 넘지 않는다. 고친 글이 형식 위반을 늘리면 버린다.
 * 마지막 대조에서 남은 문장은 gaps로 돌려준다. 지금 글을 대조하지 못했으면 undefined다.
 */
async function polishOwnDraft(ctx: AppContext, ownerId: string, job: Job, first: LlmResult, run: Run): Promise<{ res: LlmResult; gaps: string[] | undefined; check?: unknown }> {
  const settings = getSettings(ctx, ownerId);
  const read = (json: unknown) => readJobDraft(job, json, settings.customChannels, settings.bannedPhrases);
  let current = first, issues = draftIssues(ctx, ownerId, job, first.json), gaps: string[] | undefined, check: unknown, left = OWN_WRITER_CALLS.server - 1;
  if (!issues) return { res: first, gaps };
  // 쓰는 사이 버리거나 보관한 글감에는 이용자의 사용량을 더 쓰지 않는다.
  const ask: Run = (...args) => { if (!worthRepairing(ctx, ownerId, job.candidateId)) return Promise.reject(new Error("candidate closed")); left--; return run(...args); };
  // 함께 받은 글 가운데 형식을 모두 지킨 것. 대조할 때 current와 견주어 하나를 고른다.
  type Written = { res: LlmResult; issues: NonNullable<ReturnType<typeof draftIssues>> };
  let rivals: Written[] = [];
  const rewrite = async (problems: string[]) => {
    const several = offersVersions(job.channel), answer = await ask(ownRereadPrompt(job.user, read(current.json), problems) + (several ? VERSIONS_ASK : ""), several ? withVersions(job.schemaJson) : job.schemaJson);
    const post = { ...(answer.json as Record<string, unknown> | null) }, others = several ? OWN_VERSIONS.map((key) => post[key]) : [];
    for (const key of OWN_VERSIONS) delete post[key];
    const written = [post, ...others.filter((body): body is string => typeof body === "string" && Boolean(body.trim())).map((body) => ({ ...post, body }))]
      .flatMap((json) => { const after = draftIssues(ctx, ownerId, job, json); return after ? [{ res: { ...answer, json: json as unknown }, issues: after }] : []; })
      // 위반이 그대로이면 다듬은 글을 쓰고, 달라졌으면 나아졌을 때만 쓴다. 위반이 줄어도 근거 없는 수치가 새로 생긴 글은 버린다.
      .filter(({ issues: after }) => (after.length === issues!.length && after.every((a) => issues!.some((b) => b.rule === a.rule && b.detail === a.detail))) || isBetterRepair(issues!, after));
    if (!written.length) return false;
    const best = written.reduce((a, b) => (isBetterRepair(a.issues, b.issues) ? b : a));
    current = best.res; issues = best.issues; gaps = undefined; check = undefined;
    rivals = issues.length ? [] : written.filter((w) => w !== best && !w.issues.length && read(w.res.json).body !== read(best.res.json).body);
    return true;
  };
  try {
    const said = () => issues!.map((issue) => ownIssueText(issue, job.channel));
    await rewrite(said());
    // 한도를 넘은 글은 올릴 수 없다. 대조한 뒤 줄이면 다시 대조해야 하므로 먼저 한 번 더 줄인다.
    if (issues.some((issue) => issue.rule === "length")) await rewrite(said());
    while (left > 0) {
      const options: Written[] = [{ res: current, issues: issues! }, ...rivals];
      rivals = [];
      const posts = options.map((o) => read(o.res.json)), answer = (await ask(options.length > 1 ? ownPickPrompt(job.user, posts) : ownCheckPrompt(job.user, read(current.json)), JSON.stringify(options.length > 1 ? OWN_PICK_SCHEMA : OWN_CHECK_SCHEMA), OWN_CHECK_SYSTEM)).json;
      const picked = options.length > 1 ? pickedIndex(answer, posts) : 0;
      // 고른 번호가 틀렸으면 앞의 글만 다시 대조한다.
      if (picked === undefined && left > 0) continue;
      if (picked !== undefined) { current = options[picked]!.res; issues = options[picked]!.issues; }
      check = picked === undefined ? undefined : answer;
      const found = ownProblems(check, read(current.json));
      gaps = confirmedGaps(found);
      const problems = [...(found ?? []).map((p) => `“${p.sentence}”: ${p.why}`), ...said()];
      ctx.log.info({ jobId: job.id, found: found?.length, issues: issues!.map((l) => l.rule), left, options: options.length, picked, checked: Boolean(gaps) }, "own model draft check");
      // 고친 글은 반드시 다시 대조한다. 대조할 호출이 남지 않으면 고치지 않고 남은 문장을 알린다.
      if (!problems.length || left < 2 || !await rewrite(problems)) break;
    }
  } catch (err) {
    ctx.log.warn({ jobId: job.id, err: err instanceof Error ? err.message : String(err) }, "own model draft check failed; keeping the best draft so far");
  }
  return { res: current, gaps, check };
}

/** 첫 소개 후보 수 상한과 후보 모드의 호출 상한(무료 flash-lite, 유료 0). */
export const INTRODUCTION_CALL_BUDGET = 20;

/**
 * 첫 소개 후보 여러 개를 끝까지(생성 → 형식 보정 → 비평·수정 1라운드) 만들고, 완성본을 다시 비평해 점수가 가장 낮은 것을 고른다.
 * 점수 = 비평 지적 수(한국어는 표현 비평 포함) + 형식 위반 수×2.
 * 근거(2026-11-14 고정 측정): 같은 구성 3회의 완성본 중 하나라도 두 판정자를 통과한 칸이 9~10/10이었고, 이 점수로 고르면 7/10이었다.
 * 후보를 덜 다듬은 채 고르면(12회 예산) 3.7/10으로 나빠졌다. 호출이 상한에 가까워지면 후보를 더 만들지 않는다.
 */
async function bestIntroduction(ctx: AppContext, ownerId: string, job: Job, first: LlmResult, run: Run, calls: () => number, count: number): Promise<LlmResult> {
  const settings = getSettings(ctx, ownerId);
  // 지난 후보의 호출 수로 멈추는 것만으로는 다음 후보가 더 많이 쓸 때 상한을 넘는다. 호출마다 상한을 확인한다.
  const guarded: Run = (user, schemaJson, system) => calls() >= INTRODUCTION_CALL_BUDGET ? Promise.reject(new Error("introduction call budget reached")) : run(user, schemaJson, system);
  const finish = async (res: LlmResult) => editIntroduction(ctx, ownerId, job, await repairDraft(ctx, ownerId, job, res, guarded), guarded, 1);
  const scored: { res: LlmResult; score: number }[] = [];
  const perCandidate: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = calls();
    // 남은 예산이 지난 후보 하나에 든 호출보다 적으면 멈춘다.
    if (i > 0 && INTRODUCTION_CALL_BUDGET - start < Math.max(...perCandidate)) break;
    try {
      const res = await finish(i === 0 ? first : await guarded(job.user, repairSchemaJson(job)));
      const issues = draftIssues(ctx, ownerId, job, res.json);
      if (issues === null) { perCandidate.push(calls() - start); continue; }
      const critique = await critiqueIntroduction(ctx, job, readJobDraft(job, res.json, settings.customChannels, settings.bannedPhrases).body, guarded, 0);
      scored.push({ res, score: critique.problems.length + issues.length * 2 });
    } catch (err) {
      ctx.log.warn({ jobId: job.id, candidate: i, err: err instanceof Error ? err.message : String(err) }, "introduction candidate failed");
    }
    perCandidate.push(calls() - start);
  }
  ctx.log.info({ jobId: job.id, scores: scored.map((c) => c.score), perCandidate }, "introduction candidates");
  if (!scored.length) return first;
  return scored.reduce((a, b) => (b.score < a.score ? b : a)).res;
}

/** 직전에 처리한 소유자. 다음 차례는 그 뒤 소유자부터라 한 사람의 대기열이 다른 사람을 막지 않는다. */
const lastServed = new WeakMap<AppContext["db"], string>();

/** One leased job at a time per process, round-robin across owners. HTTP handlers only enqueue. */
export async function processServerJob(ctx: AppContext, signal?: AbortSignal): Promise<boolean> {
  const owners = ctx.db.selectDistinct({ ownerId: schema.llmJobs.ownerId }).from(schema.llmJobs)
    .where(and(eq(schema.llmJobs.executor, "server"), inArray(schema.llmJobs.status, ["pending", "claimed"]))).orderBy(asc(schema.llmJobs.ownerId)).all().map((r) => r.ownerId);
  const last = lastServed.get(ctx.db);
  const start = last === undefined ? 0 : owners.findIndex((o) => o > last);
  const rotated = start <= 0 ? owners : [...owners.slice(start), ...owners.slice(0, start)];
  for (const ownerId of rotated) {
    let job = pendingJobs(ctx, ownerId, "server")[0];
    if (!job) continue;
    const claim = claimJob(ctx, ownerId, job.id, "server", "server");
    if (!claim.claimToken) continue;
    lastServed.set(ctx.db, ownerId);
    const candidate = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.id, job.candidateId), eq(schema.candidates.ownerId, ownerId))).get();
    if (!(SIDE_JOB_KINDS as readonly string[]).includes(job.kind) && (!candidate || (candidate.status === "dropped" || (candidate.status === "published" && job.kind !== "draft" && !(job.kind === "digest" && job.continuation))))) {
      completeJob(ctx, ownerId, job.id, { claimToken: claim.claimToken, error: say(localeOf(ctx, ownerId), "글감이 삭제·보관·발행되어 생성을 중단했습니다.", "Generation stopped because the candidate was deleted, archived, or published.") }, "server");
      return true;
    }
    const settings = getSettings(ctx, ownerId);
    const started = Date.now(), config = settings.llm;
    // lesson은 분석 모델(다이제스트와 같은 기본 모델)로 돌린다.
    // profile 작업은 로컬 워커만 처리하므로(profiles.queueProfile) 여기에는 생성 단계와 lesson만 온다.
    const modelKind = (job.kind === "lesson" ? "digest" : job.kind) as "digest" | "judge" | "draft";
    let mainRecorded = false;
    // 프롬프트에 내용이 들어간 저장소. 글감이 지워진 작업은 저장소를 알 수 없어 공유 모델로 보내지 않는다.
    const repos = [candidate?.repo ?? job.repo, ...(job.shared?.repos ?? [])], admitted = Boolean(job.shared && !job.shared.scheduled && !job.background);
    try {
      // 확인 없이 들어온 작업(기준이 생기기 전, 본인 키로 넣은 뒤 공유 모델로 바꾼 것)은 다른 저장소의 내용이 섞였는지 알 수 없다.
      if (!job.shared && usesSharedModel(ctx, ownerId, config)) throw recheckNeeded(ctx, ownerId);
      const call = (user: string, schemaJson = job.schemaJson, system = job.system, cfg = config, stop = signal) => callModel(ctx, ownerId, cfg, { system, user, schema: JSON.parse(schemaJson), schemaName: job.kind === "judge" ? "judgment" : job.kind === "lesson" ? "edit_lesson" : job.kind, ...(system === OWN_CHECK_SYSTEM || (job.ownWriter && usesOwnClaude(config) && offersVersions(job.channel)) ? { maxTokens: OWN_CHECK_TOKENS } : {}) }, modelKind, { repos, admitted, background: Boolean(job.background), signal: stop });
      // 본 호출은 끝나는 즉시 기록한다. 뒤의 보정·반영이 실패해도 이미 쓴 호출이 오류로 잘못 남지 않게.
      // 모델 호출 수를 작업마다 센다(첫 소개 호출 예산 확인용). 보정·재시도까지 포함한다.
      let calls = 0;
      const counted = (user: string, schemaJson?: string, system?: string) => { calls++; return call(user, schemaJson, system); };
      // 서버에서 도는 X·Threads 첫 소개는 원문에서 검증한 사실(필수 전제어·핵심 동작)을 프롬프트에 덧붙인다. 보정·비평도 같은 프롬프트를 본다.
      const own = Boolean(job.ownWriter) && usesOwnClaude(config);
      let gaps: string[] | undefined, check: unknown;
      if (!job.ownWriter && introFactsEligible(ctx, ownerId, job)) {
        try { job = { ...job, user: job.user + await introFactsHint(ctx, ownerId, job, counted) }; }
        catch (err) { ctx.log.warn({ jobId: job.id, err: err instanceof Error ? err.message : String(err) }, "introduction facts failed; drafting without them"); }
      }
      // 모든 채널의 첫 소개에 원문에서 인용한 계기·배운 점·잰 값을 붙인다. 찾지 못하면 전과 같은 요청이다.
      if (!job.ownWriter && storyEligible(ctx, ownerId, job)) {
        try { const story = await introStory(ctx, ownerId, job, counted); if (STORY_KINDS.some((kind) => story[kind])) job = { ...job, story, user: `${job.user}\n${storyBlock(story, job.channel ?? "", retellMaterial(ctx, ownerId, job, story)?.topics)}` }; }
        catch (err) { ctx.log.warn({ jobId: job.id, err: err instanceof Error ? err.message : String(err) }, "introduction story failed; drafting without it"); }
      }
      let res = await counted(job.user, repairSchemaJson(job));
      mainRecorded = true;
      recordLlmUsage(ctx, ownerId, config, started, { res });
      // 판단 이유·각도의 글자 깨짐(가나·한자 혼입, 음차)과 각도의 금지어는 다시 생성한다. 횟수를 묶어 비용을 제한한다.
      if (job.kind === "judge") {
        for (let attempt = 1; attempt <= JUDGMENT_RETRIES; attempt++) {
          const r = (res.json ?? {}) as { reasoning?: unknown; angle?: unknown };
          const issues = judgmentTextIssues({ reasoning: String(r.reasoning ?? ""), angle: String(r.angle ?? "") }, settings.ui?.locale === "en" ? "en" : "ko", settings.bannedPhrases);
          if (!issues.length) break;
          ctx.log.info({ jobId: job.id, attempt, issues }, "judgment text retry");
          const t = Date.now();
          try { const retry = await counted(`${job.user}\n\n## Fix before returning\nYour previous answer had these problems in reasoning or angle:\n- ${issues.join("\n- ")}\nReturn the full JSON again with the same judgment and clean wording.`); recordLlmUsage(ctx, ownerId, config, t, { res: retry }); res = retry; }
          catch (err) { if (!notSent(err)) recordLlmUsage(ctx, ownerId, config, t, { failedModel: modelFor(config, modelKind), error: err }); break; }
        }
      }
      if (job.kind === "draft" && job.channel && job.lang) {
        const extra = async (user: string, schemaJson?: string, system?: string, cfg = config, stop = signal) => {
          const t = Date.now();
          try { const r = await call(user, schemaJson, system, cfg, stop); recordLlmUsage(ctx, ownerId, cfg, t, { res: r }); return r; }
          catch (err) { if (!notSent(err)) recordLlmUsage(ctx, ownerId, cfg, t, { failedModel: modelFor(cfg, modelKind), error: err }); throw err; }
        };
        // 보정·편집도 같은 모델(~/.agents/AI_API.md: 문장 생성처럼 품질이 값어치를 하는 단계만 3.7-flash). 개인 키·다른 제공사는 사용자가 고른 모델 그대로.
        const run: Run = (user, schemaJson, system) => { calls++; return extra(user, schemaJson, system); };
        if (own) {
          const time = AbortSignal.timeout(OWN_WRITER_TIMEOUT_MS), stop = signal ? AbortSignal.any([signal, time]) : time;
          const polished = await polishOwnDraft(ctx, ownerId, job, res, (user, schemaJson, system) => { calls++; return extra(user, schemaJson, system, config, stop); });
          res = polished.res; gaps = polished.gaps; check = polished.check;
        }
        const limit = AbortSignal.timeout(RETELL_TIMEOUT_MS), before = calls, stop = signal ? AbortSignal.any([signal, limit]) : limit;
        const retold = own ? res : await retellIntroduction(ctx, ownerId, job, res, (user, schemaJson, system) => { calls++; return extra(user, schemaJson, system, config, stop); });
        // 후보 비교의 호출 예산에는 다시 쓰기를 넣지 않는다.
        const spent = calls - before;
        const candidates = ctx.env.introCandidates ?? 1;
        // 승인 문장을 요구한 작업은 후보 비교(비평 점수)로 다른 문장을 고르지 않는다.
        if (retold) res = retold;
        else if (candidates > 1 && ctx.env.introductionEditor !== false && !job.approvedLine && introFactsEligible(ctx, ownerId, job)) {
          res = await bestIntroduction(ctx, ownerId, job, res, run, () => calls - spent, candidates);
        } else {
          res = await repairDraft(ctx, ownerId, job, res, run);
          res = await editIntroduction(ctx, ownerId, job, res, run);
        }
      }
      ctx.log.info({ jobId: job.id, kind: job.kind, calls }, "generation calls");
      // 이용자가 시킨 작업의 다음 단계는 처음 요청에서 확인한 지역을 잇는다. 예약 작업의 다음 단계는 다시 확인한다.
      const claimToken = claim.claimToken, finish = () => completeJob(ctx, ownerId, job.id, { claimToken, gaps, check, story: job.story, resultJson: JSON.stringify(res.json), model: `${res.provider}/${res.model}${res.keyLabel ? `@${res.keyLabel}` : ""}` }, "server");
      if (admitted) withRegion("ok", finish); else outsideRequest(finish);
    } catch (err) {
      // Upstream error bodies may echo credentials; persist only a bounded diagnostic.
      const lc = settings.ui?.locale, kind = llmFailureKind(err);
      const address = config.provider === "openai" && Boolean(config.baseUrl?.trim());
      // 사용자가 넣은 키일 때만 키를 확인하라고 한다. 공유 모델의 키는 사용자가 고칠 수 없다. Gemini는 틀린 키에 400을 준다.
      const rejectedKey = err instanceof LlmError && Boolean(config.apiKey) && (err.status === 401 || err.status === 403 || (err.status === 400 && /API_KEY_INVALID|API key not valid/i.test(err.body ?? "")));
      const failure: JobFailure | undefined = rejectedKey ? "rejected_key" : address && kind === "unreachable" ? "unreachable_address" : address && kind === "not_api" ? "not_api_address" : kind;
      // 제한 시간을 넘긴 원인이 모델의 서버 오류(503 등)였다면 그렇게 알린다. "다시 시도"만으로는 사용자가 기다릴지 모델을 바꿀지 판단할 수 없다.
      const upstream = config.provider === "gemini" && !config.apiKey ? recentUpstreamFailure(ctx, modelFor(config, modelKind)) : undefined;
      const error = err instanceof SharedModelBlockedError || err instanceof SharedQuotaError ? err.message : err instanceof Error && ["TimeoutError", "AbortError"].includes(err.name)
        ? upstream
          ? say(lc, `${modelFor(config, modelKind)} 모델이 서버 오류(HTTP ${upstream})로 응답하지 않아 생성 제한 시간을 넘겼습니다. 몇 분 뒤 다시 시도하거나 설정에서 다른 모델을 골라 주세요.`, `${modelFor(config, modelKind)} kept returning a server error (HTTP ${upstream}), so generation timed out. Try again in a few minutes or pick another model in settings.`)
          : say(lc, "생성 제한 시간을 넘겼거나 서버가 종료되었습니다. 다시 시도해 주세요.", "Generation timed out or the server stopped. Please try again.")
        : isBlockedError(err) ? say(lc, "모델 주소(baseUrl)가 사설망·예약 주소를 가리켜 요청하지 않았습니다. 설정에서 공인 주소로 바꿔 주세요.", "The model address (baseUrl) points to a private or reserved network, so no request was sent. Use a public address in settings.")
        : err instanceof LlmError && err.retryAt ? (() => {
          const when = new Date(err.retryAt).toISOString().slice(0, 16).replace("T", " ");
          const reason = err.code === "pool_exhausted"
            ? say(lc, "선택한 공유 모델을 지금 사용할 수 없습니다", "The selected shared model is currently unavailable")
            : err.code === "upstream_unavailable" || (err.status && err.status >= 500 && err.code !== "gateway_busy")
              ? say(lc, "모델 서버가 응답하지 못했습니다", "The model server could not respond")
              : say(lc, "공유 모델 요청이 제한되었습니다", "Shared model requests are temporarily limited");
          return say(lc, `${reason}(${err.code ?? `HTTP ${err.status}`}). ${when} UTC 이후 다시 시도하거나 설정에서 다른 모델 또는 로컬 워커를 선택해 주세요.`, `${reason} (${err.code ?? `HTTP ${err.status}`}). Try again after ${when} UTC, or choose another model or a local worker in settings.`);
        })()
        : err instanceof LlmError && err.status && err.status >= 500 ? say(lc, `모델 서버가 응답하지 못했습니다(HTTP ${err.status}). 잠시 뒤 다시 시도하거나 설정에서 다른 모델 또는 로컬 워커를 선택해 주세요.`, `The model server could not respond (HTTP ${err.status}). Try again later, or choose another model or a local worker in settings.`)
        : failure === "rejected_key" ? failure
        : err instanceof LlmError && err.status ? say(lc, `모델 요청 실패 (HTTP ${err.status}). 모델 설정과 사용 한도를 확인한 뒤 다시 시도해 주세요.`, `Model request failed (HTTP ${err.status}). Check the model settings and usage limits, then try again.`)
        : failure ? failure
        : say(lc, "생성하지 못했습니다. 모델 설정·API 키·응답 형식을 확인한 뒤 다시 시도해 주세요.", "Generation failed. Check the model settings, API key, and response format, then try again.");
      completeJob(ctx, ownerId, job.id, { claimToken: claim.claimToken, error }, "server");
      if (!mainRecorded && !notSent(err)) recordLlmUsage(ctx, ownerId, config, started, { failedModel: modelFor(config, modelKind), error: err });
      ctx.log.warn({ jobId: job.id, error }, "generation failed");
    }
    return true;
  }
  return false;
}

/**
 * 한 번 도는 동안만 쓰는 신호. 서버가 멈추거나 제한 시간이 지나면 멈춘다.
 * 작업자는 1초마다 돈다. 서버와 수명이 같은 신호에 AbortSignal.any를 매번 달면 Node 22에서 한 번에 약 1.7KB가 풀리지 않고 남아,
 * 운영 서버가 37시간 만에 메모리 부족으로 죽었다(2026-12-30). 그래서 끝날 때 직접 뗀다.
 */
export function turnSignal(parent: AbortSignal, ms: number): { signal: AbortSignal; done: () => void } {
  const turn = new AbortController(), stop = () => turn.abort(parent.reason);
  const timer = setTimeout(() => turn.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), ms);
  if (parent.aborted) stop(); else parent.addEventListener("abort", stop, { once: true });
  return { signal: turn.signal, done: () => { clearTimeout(timer); parent.removeEventListener("abort", stop); } };
}

export function startGenerationWorker(ctx: AppContext): { stop: () => Promise<void> } {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let running: Promise<void> = Promise.resolve();
  const controller = new AbortController();
  const tick = () => {
    running = (async () => {
      let worked = false;
      const turn = turnSignal(controller.signal, 180_000);
      try { worked = await processServerJob(ctx, turn.signal); }
      catch (err) { ctx.log.error({ err: (err as Error).message }, "generation worker failed"); }
      finally { turn.done(); }
      if (!stopped) timer = setTimeout(tick, worked ? 0 : 1000);
    })();
  };
  timer = setTimeout(tick, 0);
  return { stop: async () => { stopped = true; clearTimeout(timer); controller.abort(); await running; } };
}
