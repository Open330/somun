import type { Server } from "node:http";
import { closeServer } from "./shutdown.js";
import { serve } from "@hono/node-server";
import { EventEmitter } from "node:events";
import type { AppContext } from "../app/context.js";
import { startGenerationWorker } from "../app/generation-worker.js";
import { startScheduler } from "../app/scheduler.js";
import { openDb } from "../infra/db/index.js";
import { migrateLegacyCandidates } from "../app/candidates.js";
import { tagLegacySuggestions } from "../app/learning.js";
import { backfillLedger } from "../app/ledger.js";
import { assertSecretsReadable, resealSecrets } from "../app/settings.js";
import { resealGithubApp } from "../app/connectors.js";
import { logger } from "../infra/logger.js";
import { blockOutbound } from "../infra/outbound.js";
import { UsageReporter } from "../infra/usage.js";
import { SecretBox } from "../infra/secrets.js";
import { VideoClient } from "../infra/video.js";
import { syncBridgeTokens } from "../app/bridges.js";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
if (config.SOMUN_BLOCK_OUTBOUND === "true") {
  blockOutbound((host) => logger.warn({ host }, "outbound request blocked"));
  logger.warn("SOMUN_BLOCK_OUTBOUND is on: requests outside this machine are blocked (test environments only)");
}
const db = openDb(config.dbFile);
const usage = new UsageReporter(db, logger, { apiUrl: config.JIUN_API_URL, serviceId: config.JIUN_USAGE_SERVICE_ID, serviceKey: config.JIUN_USAGE_KEY });
// 여러 사람이 로그인하는 배포(JWT)에서는 서버의 특권 자원(서버 토큰의 비공개 저장소, 사설망 주소, 키 풀 상태)을 운영자에게만 준다.
const trustedOwners = config.AUTH_JWKS_URL
  // 익명(인증 없음) 요청의 "local"은 운영자가 아니다. 공유 토큰을 가진 쪽만 운영자로 본다.
  ? [config.SOMUN_ADMIN_OWNER_ID, config.SOMUN_TOKEN ? config.SOMUN_TOKEN_OWNER_ID || "local" : undefined].filter((x): x is string => Boolean(x))
  : undefined;
const ctx: AppContext = { db, log: logger, env: { introductionEditor: process.env.SOMUN_INTRODUCTION_EDITOR !== "false", introPipeline: process.env.SOMUN_INTRO_PIPELINE !== "false", introCandidates: Math.max(1, Math.min(3, Number(process.env.SOMUN_INTRO_CANDIDATES) || 1)), githubToken: config.GITHUB_TOKEN, geminiKeys: config.GEMINI_API_KEYS, llmGateway: config.JIUN_LLM_GATEWAY_URL && config.JIUN_LLM_GATEWAY_KEY ? { url: config.JIUN_LLM_GATEWAY_URL, key: config.JIUN_LLM_GATEWAY_KEY } : undefined, publicUrl: config.SOMUN_PUBLIC_URL, sharedModelDailyLimit: config.SOMUN_SHARED_MODEL_DAILY_LIMIT, sharedModelUnlimitedOwners: config.SOMUN_SHARED_MODEL_UNLIMITED_OWNERS, sharedModelPendingLimit: config.SOMUN_SHARED_MODEL_PENDING_LIMIT, trustedOwners, publicService: Boolean(config.AUTH_JWKS_URL), secrets: new SecretBox(config.SOMUN_SECRET_KEY), video: config.SOMUN_VIDEO_URL && config.SOMUN_VIDEO_TOKEN ? new VideoClient(config.SOMUN_VIDEO_URL, config.SOMUN_VIDEO_TOKEN, config.SOMUN_VIDEO_PUBLIC_URL ?? config.SOMUN_VIDEO_URL) : undefined }, bus: new EventEmitter(), usage };
// 글감 단위 변경(신호별 → 저장소 × 10일 창). 한 번만 실제로 일한다.
{
  const r = migrateLegacyCandidates(ctx);
  if (r.merged || r.renamed) logger.info(r, "legacy candidates migrated to repo windows");
  const n = backfillLedger(ctx);
  if (n) logger.info({ n }, "change ledger backfilled from existing highlights");
  const tagged = tagLegacySuggestions(ctx);
  if (tagged) logger.info({ tagged }, "legacy guide suggestions split by channel");
  // 비밀값 암호화: 키가 맞는지 먼저 확인(틀리면 여기서 종료). 키가 있으면 남은 평문을 봉인한다. 키가 없으면 평문으로 저장된다고 알린다.
  assertSecretsReadable(ctx);
  if (ctx.env.secrets?.enabled) {
    const sealed = resealSecrets(ctx) + (resealGithubApp(ctx) ? 1 : 0);
    if (sealed) logger.info({ sealed }, "plaintext secrets encrypted at rest");
  } else logger.warn("SOMUN_SECRET_KEY is not set: API keys and webhook URLs are stored in plaintext");

}
// 못 보낸 사용량은 5분마다 다시 보낸다.
const usageFlush = setInterval(() => void usage.flush(), 5 * 60_000);
// bridge 토큰 목록을 영상 서버와 맞춘다. 폐기할 때 영상 서버에 닿지 않았어도 늦어도 5분 안에 막힌다.
const syncBridges = () => void syncBridgeTokens(ctx).catch((err: Error) => logger.warn({ err: err.message }, "bridge token sync failed"));
if (ctx.env.video) syncBridges();
const bridgeSync = ctx.env.video ? setInterval(syncBridges, 5 * 60_000) : undefined;
ctx.bus.setMaxListeners(100);

const generationWorker = startGenerationWorker(ctx);
const cron = startScheduler(ctx, config.CRON);
const app = createApp(ctx, config);
const server = serve({ fetch: app.fetch, port: config.PORT }, (info) => {
  logger.info({ port: info.port, db: config.dbFile, cron: config.CRON, auth: config.anonymous ? "anonymous" : config.SOMUN_TOKEN ? "token" : "jwt" }, "somun up");
logger.info({ usage: usage.enabled ? "on" : "off (JIUN_USAGE_KEY unset)" }, "usage reporting");
});

// 놓친 비동기 예외 하나로 서버 전체(수집·생성·API)가 내려가지 않게 기록만 한다. 원인 지점에는 각자 catch를 둔다.
process.on("unhandledRejection", (err) => logger.error({ err: err instanceof Error ? err.message : String(err) }, "unhandled rejection"));

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    cron.stop();
    clearInterval(usageFlush);
    clearInterval(bridgeSync);
    // 못 보낸 사용량은 DB에 남아 다음 시작 뒤에 다시 보낸다. 집계 서버가 느려도 종료를 붙잡지 않는다.
    const flushed = generationWorker.stop().then(() => Promise.race([usage.flush(), new Promise((done) => setTimeout(done, 3_000))]));
    void Promise.allSettled([closeServer(server as Server), flushed]).then(() => process.exit(0));
  });
}
