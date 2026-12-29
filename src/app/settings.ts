import { DEFAULT_MODEL, sameKeyTarget } from "../core/models.js";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { DEFAULT_CHANNEL_LANGS, knownChannel, type Channel } from "../core/channels.js";
import { DEFAULT_BANNED_PHRASES } from "../core/lint.js";
import { DEFAULT_VOICE_PRESET } from "../core/voice.js";
import { schema } from "../infra/db/index.js";
import { houseGeminiAvailable } from "./llm-gateway.js";
import { PLAIN_BOX, SecretBox } from "../infra/secrets.js";
import type { Settings, SettingsView } from "../shared/types.js";
import { emit, GenerationConflictError, InvalidInputError, type AppContext } from "./context.js";
import { say } from "../shared/locale.js";

export const DEFAULT_SETTINGS: Settings = {
  rubricWeights: { runnable: 1, numbers: 1, lesson: 1, novelty: 1, audience: 1 },
  draftThreshold: 6,
  deferThreshold: 4,
  channelLangs: DEFAULT_CHANNEL_LANGS,
  bannedPhrases: DEFAULT_BANNED_PHRASES,
  llm: { provider: "gemini", model: "gemini-3.5-flash-lite" },
  watch: { mode: "manual", recentDays: 30 },
  voice: { preset: DEFAULT_VOICE_PRESET, guide: "", useExamples: true },
};

/** 구 설정(enabledChannels: x_en, x_ko, ...)을 channelLangs로 옮긴다. */
function migrateLegacy(data: Partial<Settings> & { enabledChannels?: string[] }): Partial<Settings> {
  if (data.channelLangs || !data.enabledChannels) return data;
  const langs: Partial<Record<Channel, string[]>> = {};
  const add = (ch: Channel, lang: string) => { langs[ch] = [...new Set([...(langs[ch] ?? []), lang])]; };
  for (const c of data.enabledChannels) {
    if (c === "x_en") add("x", "en"); else if (c === "x_ko") add("x", "ko"); else if (c === "linkedin_ko") add("linkedin", "ko");
    else if (c === "threads") add("threads", "ko"); else if (c === "show_hn") add("show_hn", "en"); else if (c === "show_gn") add("show_gn", "ko"); else if (c === "blog_outline") add("blog", "ko");
  }
  const { enabledChannels: _drop, ...rest } = data;
  void _drop;
  return { ...rest, channelLangs: langs };
}

const box = (ctx: AppContext) => ctx.env.secrets ?? PLAIN_BOX;

/** 저장 형태 ↔ 쓰는 형태. 비밀값(API 키, 웹훅 URL)만 봉인한다. */
function sealSecrets(ctx: AppContext, s: Settings): Settings {
  return {
    ...s,
    llm: s.llm.apiKey ? { ...s.llm, apiKey: box(ctx).seal(s.llm.apiKey) } : s.llm,
    notify: s.notify?.discordWebhookUrl ? { ...s.notify, discordWebhookUrl: box(ctx).seal(s.notify.discordWebhookUrl) } : s.notify,
  };
}
function openSecrets(ctx: AppContext, s: Settings): Settings {
  return {
    ...s,
    llm: s.llm.apiKey ? { ...s.llm, apiKey: box(ctx).open(s.llm.apiKey) } : s.llm,
    notify: s.notify?.discordWebhookUrl ? { ...s.notify, discordWebhookUrl: box(ctx).open(s.notify.discordWebhookUrl) } : s.notify,
  };
}

export function getSettings(ctx: AppContext, ownerId: string): Settings {
  const row = ctx.db.select().from(schema.settings).where(eq(schema.settings.ownerId, ownerId)).get();
  const settings = openSecrets(ctx, migrateRubricScale({ ...DEFAULT_SETTINGS, ...migrateLegacy((row?.data as Partial<Settings>) ?? {}) }));
  if (settings.llm.provider === "gemini") settings.llm = { ...settings.llm, model: DEFAULT_MODEL.gemini, draftModel: DEFAULT_MODEL.gemini };
  return settings;
}

/**
 * 예전 기준값은 가중 원점수(Σ점수×가중치, 만점 2Σ가중치) 척도였다. 지금 합계는 10점 만점으로 환산하므로
 * 같은 뜻이 되도록 기준값을 T × 5 / Σ가중치 로 옮긴다. 가중치가 기본(합 5)이면 값이 그대로다.
 */
export function migrateRubricScale(s: Settings): Settings {
  if (s.rubricScale === 10) return s;
  const sum = Object.values(s.rubricWeights).reduce((a, w) => a + Math.max(0, Number(w) || 0), 0);
  const scale = (t: number) => Math.min(10, Math.max(0, Math.round((sum > 0 ? (t * 5) / sum : t) * 10) / 10));
  return { ...s, rubricScale: 10, draftThreshold: scale(s.draftThreshold), deferThreshold: Math.min(scale(s.deferThreshold), scale(s.draftThreshold)) };
}

function saveSettings(ctx: AppContext, ownerId: string, next: Settings): void {
  const data = sealSecrets(ctx, next) as unknown as Record<string, unknown>;
  ctx.db.insert(schema.settings).values({ ownerId, data, updatedAt: Date.now() })
    .onConflictDoUpdate({ target: schema.settings.ownerId, set: { data, updatedAt: Date.now() } }).run();
}

/**
 * 저장된 비밀값을 모두 열어 본다. 키가 없거나 다르면 여기서 멈춘다(요청마다 500이 나는 대신 시작할 때 알린다).
 */
export function assertSecretsReadable(ctx: AppContext): void {
  const app = ctx.db.select().from(schema.appState).where(eq(schema.appState.key, "github_app")).get();
  if (app) {
    try { JSON.parse(box(ctx).open(app.value)); }
    catch (e) { throw new Error(`stored GitHub App credentials cannot be decrypted (${(e as Error).message}). SOMUN_SECRET_KEY must be the key that encrypted them.`); }
  }
  for (const row of ctx.db.select({ ownerId: schema.settings.ownerId }).from(schema.settings).all()) {
    try { getSettings(ctx, row.ownerId); }
    catch (e) { throw new Error(`stored secrets cannot be decrypted (${(e as Error).message}). SOMUN_SECRET_KEY must be the key that encrypted them.`); }
  }
}

/**
 * 암호화 키를 새로 설정한 뒤 처음 시작할 때, 평문으로 남아 있는 비밀값을 봉인해 다시 저장한다. 바꾼 계정 수를 돌려준다.
 */
export function resealSecrets(ctx: AppContext): number {
  if (!box(ctx).enabled) return 0;
  let n = 0;
  for (const row of ctx.db.select().from(schema.settings).all()) {
    const d = row.data as Partial<Settings>;
    const plain = (d.llm?.apiKey && !SecretBox.isSealed(d.llm.apiKey)) || (d.notify?.discordWebhookUrl && !SecretBox.isSealed(d.notify.discordWebhookUrl));
    if (!plain) continue;
    saveSettings(ctx, row.ownerId, getSettings(ctx, row.ownerId));
    n++;
  }
  return n;
}

export function getSettingsView(ctx: AppContext, ownerId: string): SettingsView {
  const s = getSettings(ctx, ownerId);
  const { apiKey, ...llm } = s.llm;
  const notify = s.notify ? { weekly: s.notify.weekly, drafts: Boolean(s.notify.drafts), lastSentAt: s.notify.lastSentAt, discordWebhookSet: Boolean(s.notify.discordWebhookUrl) } : undefined;
  return { ...s, notify, llm: { ...llm, apiKeySet: Boolean(apiKey), credentialsConfigured: llm.provider === "local-agent" || Boolean(apiKey) || (llm.provider === "gemini" && houseGeminiAvailable(ctx)), apiKeyHint: apiKey ? apiKey.slice(-4) : undefined } };
}

/**
 * 처음 가입한 계정의 게시 언어는 화면 언어를 따른다(영어로 가입한 사람의 첫 초안이 한국어로 나오지 않게).
 * 언어도 채널도 저장된 적이 없을 때만 정한다. 한 번이라도 저장한 계정의 채널은 바꾸지 않는다.
 */
function firstChannelLangs(ctx: AppContext, ownerId: string, patch: SettingsPatch): Settings["channelLangs"] | undefined {
  const locale = patch.ui?.locale;
  if (!locale || patch.channelLangs) return undefined;
  const row = ctx.db.select().from(schema.settings).where(eq(schema.settings.ownerId, ownerId)).get();
  const stored = (row?.data ?? {}) as Partial<Settings> & { enabledChannels?: string[] };
  if (stored.ui?.locale || stored.channelLangs || stored.enabledChannels) return undefined;
  // 설정을 저장한 적이 없어도 이미 글감이 있으면(토큰·워커로만 쓰던 계정) 처음이 아니다.
  if (ctx.db.select({ id: schema.candidates.id }).from(schema.candidates).where(eq(schema.candidates.ownerId, ownerId)).limit(1).get()) return undefined;
  return Object.fromEntries(Object.keys(DEFAULT_CHANNEL_LANGS).map((channel) => [channel, [locale]]));
}

/** 문체는 바뀐 항목만 받을 수 있다. guideBase는 고치기 시작한 지침이다. 저장된 지침이 그것과 다르면 덮지 않고 거절한다. */
export type SettingsPatch = Partial<Omit<Settings, "voice">> & { voice?: Partial<Settings["voice"]> };
export function updateSettings(ctx: AppContext, ownerId: string, patch: SettingsPatch, keepApiKey = true, guideBase?: string): SettingsView {
  const current = getSettings(ctx, ownerId);
  if (guideBase !== undefined && guideBase !== current.voice.guide) throw new GenerationConflictError(say(current.ui?.locale ?? "ko", "지침이 그사이 바뀌었습니다. 바뀐 내용을 확인한 뒤 다시 저장해 주세요.", "Your guide changed in the meantime. Check the change, then save again."));
  const next: Settings = { ...current, ...patch, voice: { ...current.voice, ...patch.voice } };
  if (patch.customChannels || patch.channelLangs) {
    const presets = next.customChannels ?? [];
    if (new Set(presets.map((p) => p.id)).size !== presets.length || Object.keys(next.channelLangs).some((id) => !knownChannel(id, presets))) throw new InvalidInputError("Unknown or duplicate channel preset");
    if ((current.customChannels ?? []).some((p) => !presets.some((n) => n.id === p.id))) throw new InvalidInputError("Disable a custom channel instead of removing its preset and history");
  }
  // 웹훅 URL은 빈 문자열이면 지우고, 없으면 기존 값을 지킨다.
  if (patch.notify) next.notify = { ...current.notify, weekly: patch.notify.weekly, drafts: patch.notify.drafts ?? current.notify?.drafts, discordWebhookUrl: patch.notify.discordWebhookUrl === "" ? undefined : patch.notify.discordWebhookUrl ?? current.notify?.discordWebhookUrl, lastSentAt: patch.notify.lastSentAt ?? current.notify?.lastSentAt };
  // 화면 상태는 항목별로 합친다(언어를 바꿔도 온보딩 닫은 시각이 지워지지 않게).
  if (patch.ui) next.ui = { ...current.ui, ...patch.ui };
  next.channelLangs = firstChannelLangs(ctx, ownerId, patch) ?? next.channelLangs;
  // 저장된 키는 그 공급자·주소의 것이다. 바뀌면 지운다. 남기면 예전 키가 다른 회사나 새로 넣은 주소로 나간다.
  if (patch.llm) next.llm = { ...patch.llm, apiKey: patch.llm.apiKey || (keepApiKey && sameKeyTarget(patch.llm, current.llm) ? current.llm.apiKey : undefined) };
  if ((patch.deferThreshold !== undefined || patch.draftThreshold !== undefined) && next.deferThreshold > next.draftThreshold) throw new InvalidInputError(say(current.ui?.locale ?? "ko", "보류 기준은 초안 기준보다 클 수 없습니다.", "The defer threshold can't be higher than the draft threshold."));
  if (next.llm.provider === "gemini") next.llm = { ...next.llm, model: DEFAULT_MODEL.gemini, draftModel: DEFAULT_MODEL.gemini };
  saveSettings(ctx, ownerId, next);
  emit(ctx, ownerId, { resource: "settings" });
  return getSettingsView(ctx, ownerId);
}

/** 문체 설정의 짧은 지문. 초안에 남겨 두고 학습 효과를 설정 버전별로 비교한다. */
export function styleKeyOf(voice: Settings["voice"]): string {
  return createHash("sha256").update(JSON.stringify([voice.preset, voice.guide.trim(), voice.useExamples])).digest("hex").slice(0, 8);
}
