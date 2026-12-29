import { localeOf, say } from "../../app/i18n.js";
import { requestRetitle } from "../../app/blog-retitle.js";
import { RETITLE_POST_MAX } from "../../core/retitle.js";
import { confirmDraftConditions } from "../../app/condition-review.js";
import { recordLocalUsage } from "../../app/llm-usage.js";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { ALL_CHANNELS, channelSpec, enabledTargets, knownChannel, type Channel } from "../../core/channels.js";
import { getCandidateDetail, listInbox, overrideJudgment, setCandidateStatus } from "../../app/candidates.js";
import { resolveFeed } from "../../app/collect-blog.js";
import { backfillStarTrend, collectAll, collectSource, profileMaterialFor } from "../../app/collect.js";
import { checkLocalResult } from "../../app/draft-repair.js";
import { editProfile, EDIT_LIMITS, getProfile, listProfiles, PROFILE_FIELDS, regenerateProfile, resetProfileField } from "../../app/profiles.js";
import { listProducts } from "../../app/products.js";
import { acceptSuggestion, dismissSuggestion, GUIDE_MAX_CHARS, listSuggestions } from "../../app/learning.js";
import { learningStats } from "../../app/learning-stats.js";
import { sendWeeklySummary } from "../../app/notify.js";
import { deleteAccount, exportAccount } from "../../app/account.js";
import { refreshReactions } from "../../app/reactions.js";
import { GenerationConflictError, isTrusted, InvalidInputError, NotFoundError, type AppContext } from "../../app/context.js";
import { assertPublicUrl } from "../../infra/net.js";
import { retryGeneration, generationStatus, claimJob, completeJob, holdsClaim, pendingJobs } from "../../app/jobs.js";
import { keyStatus, modelAvailability } from "../../app/keys.js";
import { ingestSessions } from "../../app/sessions.js";
import { connectorsView, githubAppConfig, issueInstallLink, listInstallationRepos, recordInstallation, setWatchedRepos } from "../../app/connectors.js";
import type { Config } from "../config.js";
import { canConfigureGithubApp, githubAppSetupBlock, startGithubAppSetup } from "./github-app.js";
import { digestCurrent, nothingToAnnounce, queueStep, requestedIntroduction } from "../../app/pipeline.js";
import { listPublicationsWithMetrics, performanceSummary, registerPublication, removePublication, setManualStats, updatePublication } from "../../app/publications.js";
import { addExample, dropDraft, importSeeds, listExamples, recordDraftReview, removeExample, saveDraftEdit, setExampleActive } from "../../app/review.js";
import { getSettings, getSettingsView, updateSettings } from "../../app/settings.js";
import { resumeBackground } from "../region.js";
import { pickWeekly, weeklyPickView } from "../../app/weekly-pick.js";
import { assertModelEndpoint } from "../../app/net-policy.js";
import { prProgress } from "../../app/signals.js";
import { listEnabledSources, listSources, removeSource, upsertSource } from "../../app/sources.js";
import type { ChangeEvent } from "../../shared/types.js";
import { TicketStore, type AuthVars } from "../auth.js";
import { listVideos, requestVideo, videoFile } from "../../app/videos.js";
import { issueBridgeToken, listBridgeTokens, revokeBridgeToken, videoConfig } from "../../app/bridges.js";
import { VIDEO_ASPECTS, VIDEO_DURATIONS } from "../../shared/video.js";
import { launchCheck } from "../../app/launch-check.js";

const channel = z.union([z.enum(ALL_CHANNELS), z.string().regex(/^custom_[a-z0-9-]{1,64}$/)]).transform((c) => c as Channel);
const identity = z.object({ audience: z.string().trim().min(1).max(500), purpose: z.string().trim().min(1).max(500), tone: z.string().trim().min(1).max(500), structure: z.string().trim().min(1).max(1000) });
const lang = z.string().min(2).max(8).regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/);
const reason = z.enum(["wrong_facts", "voice", "wrong_channel", "not_yet", "not_worth", "other"]);
const id = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new NotFoundError("id");
  return n;
};

/** /api 아래 전부. 얇은 층: 검증 → 유스케이스 → JSON. */
export function apiRoutes(ctx: AppContext, config: Config, tickets: TicketStore = new TicketStore()) {
  const app = new Hono<{ Variables: AuthVars }>();
  const body = async <T>(c: { req: { json: () => Promise<unknown> }; get: (key: "ownerId") => string }, schema: z.ZodType<T>): Promise<T> => {
    let input: unknown;
    try {
      input = await c.req.json();
    } catch (err) {
      if (err instanceof SyntaxError) throw new HTTPException(400, { message: "invalid JSON" });
      throw err;
    }
    const parsed = schema.parse(input);
    const current = getSettings(ctx, c.get("ownerId"));
    const customChannels = (parsed as Partial<typeof current>)?.customChannels ?? current.customChannels;
    const check = (value: unknown): void => {
      if (!value || typeof value !== "object") return;
      for (const [key, item] of Object.entries(value)) {
        if (key === "channel" && typeof item === "string" && !knownChannel(item, customChannels)) throw new InvalidInputError("Unknown channel for this account");
        if (key === "channelLangs" && item && typeof item === "object" && Object.keys(item).some((id) => !knownChannel(id, customChannels))) throw new InvalidInputError("Unknown channel for this account");
        check(item);
      }
    };
    check(parsed);
    return parsed;
  };

  app.get("/me", (c) => c.json(c.get("accountWorkspaces") ?? { accountId: c.get("ownerId"), ownerId: c.get("ownerId"), workspaces: [{ ownerId: c.get("ownerId"), primary: true, hasData: true }] }));

  // settings
  app.get("/settings", (c) => c.json(getSettingsView(ctx, c.get("ownerId"))));
  // 공유 모델은 만 18세 이상만 쓴다. 한 번 확인한 시각만 저장하고 생년월일은 받지 않는다.
  app.post("/shared-model/adult", async (c) => {
    await body(c, z.object({ confirmed: z.literal(true) }));
    const ownerId = c.get("ownerId");
    const view = getSettings(ctx, ownerId).sharedModelAdultAt ? getSettingsView(ctx, ownerId) : updateSettings(ctx, ownerId, { sharedModelAdultAt: Date.now() });
    resumeBackground(ctx, ownerId);
    return c.json(view);
  });
  app.patch("/settings", async (c) => {
    const input = await body(c, z.object({
      rubricWeights: z.object({ runnable: z.number().min(0).max(5), numbers: z.number().min(0).max(5), lesson: z.number().min(0).max(5), novelty: z.number().min(0).max(5), audience: z.number().min(0).max(5) })
        .refine((w) => Object.values(w).some((v) => v > 0), "At least one weight must be above 0").optional(),
      draftThreshold: z.number().min(0).max(10).optional(), deferThreshold: z.number().min(0).max(10).optional(),
      channelLangs: z.record(channel, z.array(lang)).optional(),
      customChannels: z.array(z.object({ id: z.string().regex(/^custom_[a-z0-9-]{1,64}$/).transform((id) => id as `custom_${string}`), label: z.string().trim().min(1).max(80), identity, defaultLangs: z.array(lang).min(1).max(8), maxChars: z.number().int().min(100).max(30000).nullable(), maxSentences: z.number().int().min(1).max(50).optional(), hasTitle: z.boolean(), titleMaxChars: z.number().int().min(10).max(300).optional(), rules: z.string().trim().min(1).max(4000), mediaHint: z.string().max(500), composeUrl: z.union([z.string().url().regex(/^https?:\/\//), z.literal("")]), linkPlacement: z.enum(["body", "reply", "none"]).optional(), runbook: z.array(z.string().max(500)).max(10) }).strict().refine((p) => !p.hasTitle || p.titleMaxChars !== undefined, "Title length is required")).max(20).optional(), bannedPhrases: z.array(z.string()).optional(),
      llm: z.object({ provider: z.enum(["gemini", "anthropic", "openai", "local-agent"]), model: z.string().optional(), draftModel: z.string().optional(), apiKey: z.string().optional(), baseUrl: z.string().optional(), agentCli: z.enum(["claude", "codex"]).optional() }).optional(),
      keepApiKey: z.boolean().optional(),
      watch: z.object({ mode: z.enum(["manual", "auto"]), recentDays: z.number().int().min(1).max(365) }).optional(),
      ui: z.object({ onboardingDismissedAt: z.number().optional(), notifyTipDismissedAt: z.number().optional(), locale: z.enum(["ko", "en"]).optional() }).optional(),
      notify: z.object({ discordWebhookUrl: z.string().url().startsWith("https://discord.com/api/webhooks/").or(z.literal("")).optional(), weekly: z.boolean(), drafts: z.boolean().optional() }).optional(),
      voice: z.object({ preset: z.string().max(40), guide: z.string().max(GUIDE_MAX_CHARS), useExamples: z.boolean(), chosenAt: z.number().optional() }).partial().optional(),
      guideBase: z.string().optional(),
      trackLinks: z.boolean().optional(),
    }));
    const { keepApiKey, guideBase, ...patch } = input;
    // 업데이트 전에 열어 둔 화면은 guideBase 없이 문체 전체를 보낸다. 그사이 바뀐 지침을 덮거나 지운 지침을 되살리지 않는다.
    const stored = getSettings(ctx, c.get("ownerId"));
    if (guideBase === undefined && patch.voice?.guide !== undefined && patch.voice.guide !== stored.voice.guide)
      throw new GenerationConflictError(say(stored.ui?.locale ?? "ko", "열어 둔 화면이 예전 버전이라 저장하지 않았습니다. 쓴 내용을 복사해 두고 새로고침한 뒤 다시 저장해 주세요.", "Not saved: this page is from an older version. Copy your text, reload, then save again."));
    if (patch.llm) await assertModelEndpoint(ctx, c.get("ownerId"), patch.llm);
    return c.json(updateSettings(ctx, c.get("ownerId"), patch, keepApiKey ?? true, guideBase));
  });

  // sources
  app.get("/sources", (c) => c.json(listSources(ctx, c.get("ownerId"))));
  app.post("/sources", async (c) => {
    const input = await body(c, z.object({ id: z.number().optional(), kind: z.enum(["github", "npm", "blog", "omp"]), targets: z.array(z.string().min(1)), options: z.record(z.string(), z.string()).optional(), enabled: z.boolean() }));
    const ownerId = c.get("ownerId");
    if (input.kind === "blog") {
      // 새로 넣은 주소만 열어 피드를 찾는다. 이미 연결한 블로그는 응답하지 않아도 끄고 켤 수 있어야 한다.
      const known = input.id === undefined ? [] : listSources(ctx, ownerId).find((s) => s.id === input.id)?.targets ?? input.targets;
      const targets: string[] = [], signal = AbortSignal.timeout(15_000);
      for (const url of input.targets) {
        // 내부 주소는 저장할 때도 확인해 바로 알려준다(수집할 때 다시 확인한다).
        if (!known.includes(url) && !isTrusted(ctx, ownerId)) await assertPublicUrl(url);
        targets.push(known.includes(url) ? url : await resolveFeed(ctx, ownerId, url, signal));
      }
      input.targets = targets;
    }
    return c.json(upsertSource(ctx, ownerId, input));
  });
  app.delete("/sources/:id", (c) => { removeSource(ctx, c.get("ownerId"), id(c.req.param("id"))); return c.body(null, 204); });
  // 저장소가 많으면 수집이 몇 분 걸린다. 응답은 잠깐만 기다리고(프록시 시간 제한 524를 피한다), 그 뒤에는 202로 돌려준 채 뒤에서 끝낸다.
  // 끝나면 글감·소스 변경 이벤트로 화면이 갱신된다.
  app.post("/collect", async (c) => {
    const ownerId = c.get("ownerId");
    // 본문에 sourceId(와 repo)를 주면 그 소스(저장소)만 수집한다. 없으면 지금처럼 계정 전체.
    const raw = await c.req.text();
    const only = raw.trim() ? z.object({ sourceId: z.number().int().positive().optional(), repo: z.string().max(200).optional() }).parse(JSON.parse(raw)) : {};
    if (only.repo && !only.sourceId) return c.json({ error: "repo needs sourceId" }, 400);
    if (only.sourceId && !listEnabledSources(ctx, { ownerId }).some((s) => s.id === only.sourceId)) return c.json({ error: "source not found" }, 404);
    const run = only.sourceId ? collectSource(ctx, ownerId, only.sourceId, only.repo) : collectAll(ctx, ownerId, { fresh: true });
    run.catch((err: Error) => ctx.log.error({ ownerId, err: err.message }, "collect failed"));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([run, new Promise<null>((done) => (timer = setTimeout(() => done(null), config.COLLECT_WAIT_MS)))]).finally(() => clearTimeout(timer));
    return waited ? c.json(waited) : c.json({ pending: true }, 202);
  });

  // candidates
  app.get("/candidates", (c) => c.json(listInbox(ctx, c.get("ownerId"))));
  app.get("/pr-progress", (c) => c.json(prProgress(ctx, c.get("ownerId"))));
  app.get("/candidates/:id", (c) => {
    const detail = getCandidateDetail(ctx, c.get("ownerId"), id(c.req.param("id"))), cand = detail.candidate;
    return c.json({ ...detail, nothingToAnnounce: nothingToAnnounce(ctx, c.get("ownerId"), cand, detail.judgments.find((j) => j.id === cand.latestJudgmentId)?.createdAt) });
  });
  app.post("/candidates/:id/status", async (c) => { setCandidateStatus(ctx, c.get("ownerId"), id(c.req.param("id")), (await body(c, z.object({ status: z.enum(["new", "judged", "drafted", "published", "dropped", "deferred"]) }))).status); return c.body(null, 204); });
  app.post("/candidates/:id/override", async (c) => { const i = await body(c, z.object({ decision: z.enum(["draft", "drop"]), reason, note: z.string().optional() })); overrideJudgment(ctx, c.get("ownerId"), id(c.req.param("id")), i.decision, i.reason, i.note); return c.body(null, 204); });
  // Persist first, acknowledge immediately; clients follow the status resource.
  // 이번 주 한 편. POST는 지금 고르거나(이번 주에 고른 것이 있으면 그대로), again이면 다음 후보로 바꾼다.
  app.get("/weekly-pick", (c) => c.json(weeklyPickView(ctx, c.get("ownerId"))));
  app.post("/weekly-pick", async (c) => c.json(pickWeekly(ctx, c.get("ownerId"), { again: (await body(c, z.object({ again: z.boolean().optional() }))).again })));
  app.post("/candidates/judge", async (c) => {
    // draft: 사용자가 초안을 달라고 했다. 점수가 기준보다 낮아도 초안 하나를 쓴다. 없으면 판단만 하고 기준을 넘을 때만 쓴다.
    const { ids, draft } = await body(c, z.object({ ids: z.array(z.number().int()).min(1).max(50), draft: z.boolean().optional() }));
    if (!enabledTargets(getSettings(ctx, c.get("ownerId")).channelLangs, getSettings(ctx, c.get("ownerId")).customChannels).length) throw new InvalidInputError(say(localeOf(ctx, c.get("ownerId")), "초안을 만들 채널과 언어를 먼저 선택해 주세요.", "Choose a channel and language before preparing drafts."));
    const jobs = ctx.db.$client.transaction(() => [...new Set(ids)].map((cid) => queueStep(ctx, c.get("ownerId"), "digest", cid, undefined, undefined, { requested: draft }))).immediate();
    c.header("Location", "/api/jobs/status"); c.header("Retry-After", "5");
    return c.json({ started: jobs.length, jobs }, 202);
  });
  app.post("/candidates/:id/rejudge", (c) => {
    const cid = id(c.req.param("id"));
    const job = queueStep(ctx, c.get("ownerId"), "digest", cid);
    c.header("Location", `/api/jobs/status?candidateId=${cid}`); c.header("Retry-After", "5");
    return c.json({ started: "queued", jobs: [job] }, 202);
  });
  // 이미 게시한 블로그 글의 제목 후보(blog 채널, retitle 목적). 글 원문과 검색어는 요청이 준다. 게시하지 않는다.
  app.post("/blog-posts/retitle", async (c) => {
    const i = await body(c, z.object({ url: z.string().url().regex(/^https:\/\//).max(500), title: z.string().trim().min(1).max(300), description: z.string().trim().max(1000).optional(), body: z.string().trim().min(200).max(RETITLE_POST_MAX), lang: lang.default("ko"), queries: z.array(z.object({ query: z.string().trim().min(1).max(100), impressions: z.number().int().min(0).optional(), position: z.number().min(0).optional() })).max(20).default([]), frontTerms: z.array(z.string().trim().min(1).max(40)).max(5).default([]), avoid: z.array(z.string().trim().min(1).max(60)).max(20).default([]), targetChars: z.number().int().min(15).max(80).default(40) }).strict());
    const r = requestRetitle(ctx, c.get("ownerId"), i);
    c.header("Location", `/api/jobs/status?candidateId=${r.candidateId}`); c.header("Retry-After", "5");
    return c.json({ started: "queued", candidateId: r.candidateId, jobs: [r.jobId] }, 202);
  });
  app.post("/candidates/:id/redraft", async (c) => {
    const { targets, instruction, introduction } = await body(c, z.object({ introduction: z.boolean().optional(), targets: z.array(z.object({ channel, lang })).min(1).max(30), instruction: z.string().max(600).optional() }));
    const ownerId = c.get("ownerId"), cid = id(c.req.param("id"));
    // 언어가 고정된 채널(Show HN 영어, Show GN·디스콰이엇 한국어)에 다른 언어를 요청하면 만들지 않는다.
    const fixed = targets.find((t) => { const f = channelSpec(t.channel, getSettings(ctx, ownerId).customChannels).fixedLang; return f !== undefined && f !== t.lang; });
    if (fixed) throw new InvalidInputError(say(localeOf(ctx, ownerId), `${fixed.channel} 채널은 정해진 언어로만 쓸 수 있습니다.`, `The ${fixed.channel} channel only supports its fixed language.`));
    const detail = getCandidateDetail(ctx, ownerId, cid), cand = detail.candidate;
    const judgedAt = detail.judgments.find((j) => j.id === cand.latestJudgmentId)?.createdAt;
    const unique = targets.filter((t, i) => targets.findIndex((o) => o.channel === t.channel && o.lang === t.lang) === i);
    const jobs = ctx.db.$client.transaction(() => {
      // 제목 다시 짓기 글감은 요청이 근거라 분석(digest)을 거치지 않는다.
      const direct = unique.filter((t) => digestCurrent(cand, judgedAt) || requestedIntroduction(ctx, ownerId, cid, t.channel, t.lang, introduction) || (t.channel === "blog" && Boolean((cand.evidence as { retitle?: unknown }).retitle)));
      const pending = unique.filter((t) => !direct.includes(t));
      const jobs = direct.map((t) => queueStep(ctx, ownerId, "draft", cid, t.channel, t.lang, { instruction, introduction }));
      if (pending.length) jobs.push(queueStep(ctx, ownerId, "digest", cid, undefined, undefined, { continuation: { targets: pending, instruction, introduction } }));
      return jobs;
    }).immediate();
    c.header("Location", `/api/jobs/status?candidateId=${cid}`); c.header("Retry-After", "5");
    return c.json({ started: "queued", jobs }, 202);
  });

  // videos: 글감 → 짧은 영상(영상 서버 + 사용자의 Claude Code)
  app.get("/video", async (c) => c.json(await videoConfig(ctx, c.get("ownerId"))));
  app.get("/video/bridges", async (c) => c.json(await listBridgeTokens(ctx, c.get("ownerId"))));
  app.post("/video/bridges", async (c) => c.json(await issueBridgeToken(ctx, c.get("ownerId"), (await body(c, z.object({ label: z.string().max(60) }))).label), 201));
  app.delete("/video/bridges/:id", async (c) => c.json(await revokeBridgeToken(ctx, c.get("ownerId"), c.req.param("id"))));
  app.get("/candidates/:id/launch-check", async (c) => c.json(await launchCheck(ctx, c.get("ownerId"), id(c.req.param("id")))));
  app.get("/candidates/:id/videos", async (c) => c.json(await listVideos(ctx, c.get("ownerId"), id(c.req.param("id")))));
  app.post("/candidates/:id/videos", async (c) => {
    const i = await body(c, z.object({ durationSec: z.union([z.literal(VIDEO_DURATIONS[0]), z.literal(VIDEO_DURATIONS[1]), z.literal(VIDEO_DURATIONS[2])]), aspect: z.enum(VIDEO_ASPECTS), draftId: z.number().int().positive().optional() }));
    return c.json(await requestVideo(ctx, c.get("ownerId"), id(c.req.param("id")), i), 202);
  });
  app.get("/videos/:id/file", async (c) => {
    const res = await videoFile(ctx, c.get("ownerId"), id(c.req.param("id")), c.req.header("range"));
    const headers = new Headers();
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) { const v = res.headers.get(h); if (v) headers.set(h, v); }
    headers.set("cache-control", "private, no-store");
    return new Response(res.body, { status: res.status, headers });
  });

  // drafts
  app.post("/drafts/:id/edit", async (c) => c.json(saveDraftEdit(ctx, c.get("ownerId"), id(c.req.param("id")), await body(c, z.object({ title: z.string().optional(), body: z.string().min(1), markCopied: z.boolean(), copyIfClean: z.boolean().optional(), base: z.object({ title: z.string().optional(), body: z.string(), updatedAt: z.number().int().optional() }).optional() })))));
  app.post("/drafts/:id/drop", async (c) => { const i = await body(c, z.object({ reason, note: z.string().optional() })); dropDraft(ctx, c.get("ownerId"), id(c.req.param("id")), i.reason, i.note); return c.body(null, 204); });
  app.patch("/drafts/:id/review", async (c) => { recordDraftReview(ctx, c.get("ownerId"), id(c.req.param("id")), await body(c, z.object({ sessionId: z.string().uuid(), activeSeconds: z.number().int().min(0).max(86400) }))); return c.body(null, 204); });
  app.post("/drafts/:id/conditions/confirm", async (c) => { const input = await body(c, z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/) })); return c.json(confirmDraftConditions(ctx, c.get("ownerId"), id(c.req.param("id")), input.revision, c.get("accountWorkspaces")?.accountId ?? c.get("ownerId"))); });

  // repo profiles (정체성 기준선)
  app.get("/profiles", (c) => c.json(listProfiles(ctx, c.get("ownerId"))));
  app.get("/products", (c) => c.json(listProducts(ctx, c.get("ownerId"))));
  app.get("/profiles/:owner/:name", (c) => { const p = getProfile(ctx, c.get("ownerId"), `${c.req.param("owner")}/${c.req.param("name")}`); return p ? c.json(p) : c.json({ error: "no profile" }, 404); });
  app.patch("/profiles/:owner/:name", async (c) => c.json(editProfile(ctx, c.get("ownerId"), `${c.req.param("owner")}/${c.req.param("name")}`, await body(c, z.object({ what: z.string().max(400).optional(), audience: z.string().max(400).optional(), why: z.string().max(400).optional(), claims: z.array(z.string().max(200)).max(EDIT_LIMITS.claims).optional(), stage: z.enum(["experiment", "beta", "stable", "archived", "unknown"]).optional(), limitations: z.array(z.string().max(300)).max(EDIT_LIMITS.limitations).optional(), naming: z.string().max(200).optional(), avoid: z.array(z.string().max(100)).max(EDIT_LIMITS.avoid).optional(), unreleased: z.array(z.string().max(100)).max(EDIT_LIMITS.unreleased).optional(), oneLinerKo: z.string().max(400).optional(), oneLinerEn: z.string().max(400).optional(), authored: z.boolean().optional() })))));
  app.delete("/profiles/:owner/:name/edits/:field", (c) => {
    const field = PROFILE_FIELDS.find((name) => name === c.req.param("field"));
    if (!field) throw new NotFoundError("profile field");
    return c.json(resetProfileField(ctx, c.get("ownerId"), `${c.req.param("owner")}/${c.req.param("name")}`, field));
  });
  app.post("/profiles/:owner/:name/regenerate", async (c) => {
    const repo = `${c.req.param("owner")}/${c.req.param("name")}`;
    const r = await regenerateProfile(ctx, c.get("ownerId"), await profileMaterialFor(ctx, c.get("ownerId"), repo));
    // local-agent: 워커가 만들면 candidates 변경 이벤트로 화면이 갱신된다.
    return r.queued ? c.json(r, 202) : c.json(r);
  });

  // 계정: 내보내기(JSON), 삭제(확인 문구 필요)
  app.get("/account/export", (c) => { c.header("Content-Disposition", `attachment; filename="somun-export-${new Date().toISOString().slice(0, 10)}.json"`); return c.json(exportAccount(ctx, c.get("ownerId"))); });
  app.post("/account/delete", async (c) => { const { confirm } = await body(c, z.object({ confirm: z.enum(["삭제", "delete"]) })); void confirm; return c.json(deleteAccount(ctx, c.get("ownerId"))); });

  // 알림 시험 발송
  app.post("/notify/test", async (c) => { const r = await sendWeeklySummary(ctx, c.get("ownerId"), true); return r.ok ? c.json(r) : c.json({ error: r.reason }, 400); }); // 화면은 error를 읽는다.

  // 지침 제안 (학습 루프)
  app.get("/suggestions", (c) => c.json(listSuggestions(ctx, c.get("ownerId"))));
  app.post("/suggestions/:id/accept", (c) => { acceptSuggestion(ctx, c.get("ownerId"), id(c.req.param("id"))); return c.body(null, 204); });
  app.post("/suggestions/:id/dismiss", (c) => { dismissSuggestion(ctx, c.get("ownerId"), id(c.req.param("id"))); return c.body(null, 204); });
  app.get("/learning/stats", (c) => c.json(learningStats(ctx, c.get("ownerId"))));
  app.get("/publications/summary", (c) => c.json(performanceSummary(ctx, c.get("ownerId"))));
  app.post("/publications/refresh", async (c) => c.json({ refreshed: await refreshReactions(ctx, c.get("ownerId"), true) }));

  // publications
  app.get("/publications", (c) => c.json(listPublicationsWithMetrics(ctx, c.get("ownerId"))));
  app.post("/publications", async (c) => {
    const ownerId = c.get("ownerId");
    const id = registerPublication(ctx, ownerId, await body(c, z.object({ candidateId: z.number(), draftId: z.number().optional(), channel, lang: lang.optional(), url: z.union([z.string().url(), z.literal("")]).optional(), publishedAt: z.number().int().positive().max(Date.now()).optional(), account: z.string().max(100).optional() })));
    // 발행 전 추세의 기준점이 없으면 뒤에서 GitHub 스타 시각으로 채운다. 실패해도 등록은 그대로다.
    void backfillStarTrend(ctx, ownerId, id).catch((err: Error) => ctx.log.warn({ publicationId: id, err: err.message }, "star trend backfill failed"));
    return c.json({ id });
  });
  app.patch("/publications/:id", async (c) => {
    const ownerId = c.get("ownerId"), publicationId = id(c.req.param("id"));
    updatePublication(ctx, ownerId, publicationId, await body(c, z.object({ url: z.union([z.string().url(), z.literal("")]).optional(), publishedAt: z.number().int().positive().max(Date.now()).optional(), account: z.string().max(100).optional() })));
    void backfillStarTrend(ctx, ownerId, publicationId).catch((err: Error) => ctx.log.warn({ publicationId, err: err.message }, "star trend backfill failed"));
    return c.body(null, 204);
  });
  app.delete("/publications/:id", (c) => { removePublication(ctx, c.get("ownerId"), id(c.req.param("id"))); return c.body(null, 204); });
  app.post("/publications/:id/stats", async (c) => {
    const count = z.number().int().nonnegative();
    setManualStats(ctx, c.get("ownerId"), id(c.req.param("id")), await body(c, z.object({ views: count.optional(), likes: count.optional(), comments: count.optional(), reposts: count.optional(), visits: count.optional(), installs: count.optional(), signups: count.optional() })));
    return c.body(null, 204);
  });

  // examples
  app.get("/examples", (c) => c.json(listExamples(ctx, c.get("ownerId"), c.req.query("channel") as Channel | undefined)));
  app.post("/examples", async (c) => c.json(addExample(ctx, c.get("ownerId"), await body(c, z.object({ channel, lang, title: z.string().optional(), body: z.string().min(1), note: z.string().optional(), source: z.enum(["seed", "approved"]).optional() })))));
  app.post("/examples/import", async (c) => c.json({ inserted: importSeeds(ctx, c.get("ownerId"), (await body(c, z.object({ items: z.array(z.object({ channel, lang, title: z.string().optional(), body: z.string().min(1), note: z.string().optional() })) }))).items) }));
  app.post("/examples/:id/active", async (c) => { setExampleActive(ctx, c.get("ownerId"), id(c.req.param("id")), (await body(c, z.object({ active: z.boolean() }))).active); return c.body(null, 204); });
  app.delete("/examples/:id", (c) => { removeExample(ctx, c.get("ownerId"), id(c.req.param("id"))); return c.body(null, 204); });

  // keys · jobs · omp
  // 서버 키 풀 상태는 운영자만. 다른 계정에는 빈 목록.
  app.get("/keys", (c) => c.json(isTrusted(ctx, c.get("ownerId")) ? keyStatus(ctx) : []));
  app.get("/model-availability", (c) => c.json(modelAvailability(ctx, c.get("ownerId"))));
  app.post("/jobs/:id/retry", (c) => { const job = retryGeneration(ctx, c.get("ownerId"), id(c.req.param("id"))); c.header("Location", "/api/jobs/status"); c.header("Retry-After", "5"); return c.json({ started: "queued", jobs: [job] }, 202); });
  app.get("/jobs/status", (c) => c.json(generationStatus(ctx, c.get("ownerId"), c.req.query("candidateId") === undefined ? undefined : id(c.req.query("candidateId")!))));
  app.get("/jobs/pending", (c) => c.json(pendingJobs(ctx, c.get("ownerId"))));
  app.post("/jobs/:id/claim", async (c) => c.json(claimJob(ctx, c.get("ownerId"), id(c.req.param("id")), (await body(c, z.object({ runner: z.string().min(1).max(200) }))).runner)));
  app.post("/jobs/:id/check", async (c) => c.json(checkLocalResult(ctx, c.get("ownerId"), id(c.req.param("id")), await body(c, z.object({ claimToken: z.string().uuid(), resultJson: z.string().max(200_000) })))));
  const localUsage = z.object({ provider: z.enum(["anthropic", "openai"]), model: z.string().min(1).max(100), startedAt: z.number(), latencyMs: z.number().min(0), inputTokens: z.number().min(0), outputTokens: z.number().min(0), cachedInputTokens: z.number().min(0), status: z.enum(["success", "error"]) });
  app.post("/jobs/:id/complete", async (c) => {
    const ownerId = c.get("ownerId");
    const { usage, ...input } = await body(c, z.object({ claimToken: z.string().uuid(), resultJson: z.string().optional(), error: z.string().optional(), errorCode: z.string().max(100).nullish().catch(""), model: z.string().optional(), usage: z.array(localUsage).max(20).optional() }));
    const jobId = id(c.req.param("id"));
    // 로컬 워커(사용자 구독의 Claude Code·Codex)가 쓴 호출. 클레임이 유효한 첫 완료 보고에서만 기록한다
    // (다시 보내거나 낡은 클레임으로 보낸 보고가 같은 사용량을 거듭 쌓지 않게).
    const counted = Boolean(usage?.length) && holdsClaim(ctx, ownerId, jobId, input.claimToken);
    const result = await completeJob(ctx, ownerId, jobId, input);
    if (counted && usage) recordLocalUsage(ctx, ownerId, usage);
    return c.json(result);
  });
  const sessionsBody = z.object({ repos: z.array(z.object({ repo: z.string(), summary: z.string(), sessions: z.array(z.object({ sessionId: z.string(), source: z.string(), startedAt: z.number(), promptCount: z.number(), retries: z.number().optional(), topic: z.string() })) })) });
  app.post("/sessions", async (c) => c.json(ingestSessions(ctx, c.get("ownerId"), (await body(c, sessionsBody)).repos)));
  app.post("/omp/sessions", async (c) => c.json(ingestSessions(ctx, c.get("ownerId"), (await body(c, sessionsBody)).repos)));

  // connectors · GitHub App
  app.get("/connectors", (c) => c.json(connectorsView(ctx, c.get("ownerId"))));
  app.get("/github/app", (c) => {
    const cfg = githubAppConfig(ctx);
    return c.json({ configured: Boolean(cfg), slug: cfg?.slug, installUrl: cfg?.slug ? `https://github.com/apps/${cfg.slug}/installations/new` : undefined, canConfigure: canConfigureGithubApp(c, config), setupBlock: cfg ? undefined : githubAppSetupBlock(c, config) });
  });
  app.post("/github/app/setup", startGithubAppSetup(ctx, config));
  /** 설치 완료 후 GitHub가 보내는 곳. 로그인된 브라우저에서 열리므로 ownerId를 안다. */
  app.get("/github/installations/:id/repos", async (c) => c.json(await listInstallationRepos(ctx, c.get("ownerId"), id(c.req.param("id")))));
  app.post("/github/installations/:id/watch", async (c) => {
    const { repos } = await body(c, z.object({ repos: z.array(z.string().min(3)).max(500) }));
    const r = setWatchedRepos(ctx, c.get("ownerId"), id(c.req.param("id")), repos);
    // 고른 즉시 한 번 수집한다. 자동 모드가 아니면 글감은 "새 글감"으로만 쌓인다.
    // 소유자별 수집 잠금을 거친다. 크론·"지금 확인"과 겹쳐도 한 번만 돈다.
    if (r.count) void collectAll(ctx, c.get("ownerId")).catch((e: Error) => ctx.log.warn({ err: e.message }, "collect after watch failed"));
    return c.json(r);
  });
  /** 설치 링크(1회용 state 포함). 설치는 이 링크로 시작해야 콜백에서 이 계정의 것으로 확인된다. */
  app.post("/github/install-link", (c) => {
    const url = issueInstallLink(ctx, c.get("ownerId"));
    return url ? c.json({ url }) : c.json({ error: "GitHub App is not configured" }, 404);
  });
  app.get("/github/setup", async (c) => {
    const installationId = id(c.req.query("installation_id") ?? "");
    const r = await recordInstallation(ctx, c.get("ownerId"), installationId, { code: c.req.query("code") || undefined, state: c.req.query("state") || undefined });
    return c.json({ ok: true, ...r });
  });
  /** SSE 1회용 티켓. EventSource는 헤더를 못 붙이므로 토큰 대신 이것을 주소에 넣는다. */
  app.post("/events/ticket", (c) => c.json({ ticket: tickets.issue(c.get("ownerId"), c.get("authMethod")) }));
  // SSE: 내 자원이 바뀌면 알려준다. 화면은 다시 fetch.
  app.get("/events", (c) => {
    const ownerId = c.get("ownerId");
    return streamSSE(c, async (stream) => {
      const onChange = (ev: ChangeEvent & { ownerId: string }) => {
        if (ev.ownerId === ownerId || ev.ownerId === "*") void stream.writeSSE({ event: "change", data: JSON.stringify(ev) });
      };
      ctx.bus.on("change", onChange);
      const ping = setInterval(() => void stream.writeSSE({ event: "ping", data: "" }), 25_000);
      stream.onAbort(() => { ctx.bus.off("change", onChange); clearInterval(ping); });
      await new Promise<void>((resolve) => stream.onAbort(resolve));
    });
  });

  return app;
}
