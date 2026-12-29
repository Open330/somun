import { and, eq, ne } from "drizzle-orm";
import { schema } from "../infra/db/index.js";
import type { AppContext } from "./context.js";
import { getSettings, updateSettings } from "./settings.js";
import { listSuggestions } from "./learning.js";
import { say } from "./i18n.js";
import { weeklyPickView } from "./weekly-pick.js";
import type { WeeklyPickView } from "../shared/types.js";
import { awaitingPublication, getCandidateDetail } from "./candidates.js";
import { channelSpec, composeLink, type Channel } from "../core/channels.js";
import { postLength } from "../core/post-length.js";
import type { Evidence } from "../shared/types.js";

/**
 * 주간 요약 알림. Discord 웹훅 하나. 수동 모드에서 "들어와야 아는" 문제를 푼다.
 * 내용: 새 글감, 검수 대기 초안, 지침 제안 수. 링크는 서비스 주소.
 */
export async function sendWeeklySummary(ctx: AppContext, ownerId: string, force = false): Promise<{ ok: boolean; reason?: string; sent?: string }> {
  const s = getSettings(ctx, ownerId);
  const url = s.notify?.discordWebhookUrl;
  const lc = s.ui?.locale;
  if (!url) return { ok: false, reason: say(lc, "Discord 웹훅 URL이 없습니다.", "No Discord webhook URL is set.") };
  if (!force && !s.notify?.weekly) return { ok: false, reason: say(lc, "주간 알림이 꺼져 있습니다.", "Weekly summaries are turned off.") };
  const rows = ctx.db.select().from(schema.candidates).where(eq(schema.candidates.ownerId, ownerId)).all();
  const fresh = rows.filter((c) => c.status === "new" && !(c.evidence as { highlightsAt?: number }).highlightsAt);
  const review = rows.filter((c) => c.status === "drafted");
  const deferred = rows.filter((c) => c.status === "deferred");
  const sugg = listSuggestions(ctx, ownerId).length;
  const base = ctx.env.publicUrl ?? "https://somun.jiun.dev";
  const pick = weeklyPickView(ctx, ownerId);
  const awaiting = awaitingPublication(ctx, ownerId);
  const top = [...review, ...fresh].filter((c) => c.id !== pick?.candidateId).slice(0, 5).map((c) => `• ${c.title}  <${base}/c/${c.id}>`).join("\n");
  const content = [
    say(lc, "**소문 주간 요약**", "**somun weekly summary**"),
    ...(pick ? [say(lc, `**이번 주 한 편:** ${pick.title}${pickState(pick, "ko")}  <${base}/c/${pick.candidateId}>`, `**This week's pick:** ${pick.title}${pickState(pick, "en")}  <${base}/c/${pick.candidateId}>`)] : []),
    ...(awaiting.length ? [say(lc, `복사만 하고 게시 기록이 없는 글 ${awaiting.length}개. 게시했다면 링크를 남겨 주세요.`, `${awaiting.length} copied posts have no publication yet. If you posted them, leave the link.`)] : []),
    say(lc, `검수할 초안 ${review.length}개 · 새 글감 ${fresh.length}개 · 보류 ${deferred.length}개${sugg ? ` · 지침 제안 ${sugg}개` : ""}`, `${review.length} drafts to review · ${fresh.length} new candidates · ${deferred.length} deferred${sugg ? ` · ${sugg} guide suggestions` : ""}`),
    top || say(lc, "이번 주는 알릴 게 없습니다. 정상입니다.", "Nothing to announce this week. That is normal."),
    `<${base}/>`,
  ].join("\n");
  const failed = await sendToDiscord(ctx, ownerId, url, { content });
  if (failed) return { ok: false, reason: failed };
  // 보내는 동안 바뀐 설정을 옛 값으로 덮지 않게 다시 읽는다. 웹훅 주소는 넘기지 않으면 지금 값이 남는다.
  updateSettings(ctx, ownerId, { notify: { weekly: getSettings(ctx, ownerId).notify?.weekly ?? false, lastSentAt: Date.now() } });
  return { ok: true, sent: content };
}

const pickState = (p: WeeklyPickView, lc: "ko" | "en") => {
  const ko = lc === "ko";
  if (p.posted) return ko ? " (게시함)" : " (posted)";
  if (p.draft?.status === "copied") return ko ? " (복사함 · 게시했다면 링크를 남겨 주세요)" : " (copied · leave the link if you posted it)";
  if (p.draft) return ko ? " (초안 준비됨)" : " (draft ready)";
  return p.preparing ? (ko ? " (초안 준비 중)" : " (preparing a draft)") : "";
};

/** 월요일 10:00 KST(이번 주 한 편을 고른 뒤)에 weekly가 켜진 모든 소유자에게. */
export async function sendWeeklySummaries(ctx: AppContext): Promise<number> {
  const owners = ctx.db.select({ ownerId: schema.settings.ownerId }).from(schema.settings).all();
  let n = 0;
  for (const { ownerId } of owners) {
    try { if ((await sendWeeklySummary(ctx, ownerId)).ok) n++; } catch (e) { ctx.log.warn({ ownerId, err: (e as Error).message }, "weekly summary failed"); }
  }
  return n;
}

/** 웹훅으로 한 번 보낸다. 실패하면 이용자에게 보일 이유를 돌려준다. */
async function sendToDiscord(ctx: AppContext, ownerId: string, url: string, message: { content?: string; embeds?: unknown[] }): Promise<string | undefined> {
  const lc = getSettings(ctx, ownerId).ui?.locale;
  let r: Response;
  try {
    r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...message, allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    // 웹훅 주소는 비밀값이라 오류 문구를 그대로 남기지 않는다.
    ctx.log.warn({ ownerId, err: (e as Error).name }, "discord webhook unreachable");
    return say(lc, "Discord에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.", "Could not reach Discord. Try again in a moment.");
  }
  if (r.status === 401 || r.status === 404) return say(lc, "Discord가 이 웹훅을 찾지 못했습니다. Discord에서 URL을 다시 복사해 저장하세요.", "Discord does not recognize this webhook. Copy the URL from Discord again and save it.");
  return r.ok ? undefined : `Discord ${r.status}`;
}

/** Discord 임베드 설명의 상한은 4096자다. 채워서 여는 주소는 한글 한 자가 9자가 되므로 넘으면 주소를 뺀다. */
const MAX_DESCRIPTION = 4000, MAX_BODY = 1800;

/**
 * 글감의 첫 초안이 준비되면 글 전체를 보낸다. 글이 이용자를 찾아가게 해서, 기다리거나 다시 들어와 볼 일을 없앤다.
 * 글감마다 한 번만 보낸다. 같은 글감에 채널을 더하거나 다시 쓴 초안은 화면 앞에 있을 때 시킨 일이라 보내지 않는다.
 * 확인할 것이 남은 글에는 채워서 여는 주소를 넣지 않는다. 앱에서 확인을 거친 뒤에만 채우는 것과 같은 기준이다.
 */
export async function notifyDraftReady(ctx: AppContext, ownerId: string, draftId: number): Promise<boolean> {
  const s = getSettings(ctx, ownerId), url = s.notify?.discordWebhookUrl, lc = s.ui?.locale;
  if (!url || !s.notify?.drafts) return false;
  const row = ctx.db.select({ candidateId: schema.drafts.candidateId }).from(schema.drafts).where(and(eq(schema.drafts.id, draftId), eq(schema.drafts.ownerId, ownerId))).get();
  if (!row || ctx.db.select({ id: schema.drafts.id }).from(schema.drafts).where(and(eq(schema.drafts.candidateId, row.candidateId), ne(schema.drafts.id, draftId))).limit(1).get()) return false;
  const detail = getCandidateDetail(ctx, ownerId, row.candidateId), draft = detail.drafts.find((d) => d.id === draftId);
  if (!draft || draft.purpose === "retitle") return false;
  const ev = detail.candidate.evidence as Evidence, channel = draft.channel as Channel, spec = channelSpec(channel, s.customChannels);
  const page = `${ctx.env.publicUrl ?? "https://somun.jiun.dev"}/c/${row.candidateId}`;
  const issues = draft.lint.filter((l) => !l.ok).length, unconfirmed = Boolean(draft.conditionReview?.required && draft.conditionReview.confirmedAt === undefined);
  const filled = !issues && !unconfirmed && (spec.maxChars === null || postLength(channel, draft.body) <= spec.maxChars) ? composeLink(spec, draft.body) : "";
  const long = draft.body.length > MAX_BODY;
  // 코드 칸에 넣어야 글이 Discord 서식으로 바뀌지 않고 그대로 복사된다. 글에 코드 울타리가 있으면 칸을 겹칠 수 없어 글 그대로 보낸다.
  const said = [draft.title, long ? `${draft.body.slice(0, MAX_BODY).replace(/[\uD800-\uDBFF]$/, "")}…` : draft.body].filter(Boolean).join("\n\n");
  const fences = said.split("```").length - 1, text = !fences ? `\`\`\`\n${said}\n\`\`\`` : fences % 2 ? `${said}\n\`\`\`` : said;
  const reply = spec.linkPlacement === "reply" ? (draft.purpose === "introduction" ? ev.homepage || ev.repoUrl : ev.repoUrl || ev.homepage) : undefined;
  const lines = (open: string) => [
    text,
    ...(long ? [say(lc, "글이 길어 앞부분만 보냅니다.", "The post is long, so only its beginning is shown.")] : []),
    ...(reply ? [say(lc, `첫 답글에 넣을 주소: <${reply}>`, `Link for the first reply: <${reply}>`)] : []),
    ...(issues || unconfirmed ? [say(lc, "올리기 전에 소문에서 확인할 것이 있습니다.", "There is something to check in somun before you post.")] : []),
    [...(open ? [`[${say(lc, `${spec.label}에 채워서 열기`, `Open in ${spec.label} with this text`)}](${open})`] : []), `[${say(lc, "소문에서 고치기", "Edit in somun")}](${page})`].join(" · "),
  ].join("\n");
  // 주소 속 괄호는 그대로 두면 Discord의 링크 표기를 일찍 닫는다.
  const intent = /\/intent\//.test(filled) ? filled.replaceAll("(", "%28").replaceAll(")", "%29") : "", full = lines(intent);
  const failed = await sendToDiscord(ctx, ownerId, url, { embeds: [{ title: say(lc, `${detail.candidate.title}: ${spec.label} 글이 준비됐습니다`, `${detail.candidate.title}: your ${spec.label} post is ready`).slice(0, 256), url: page, description: full.length <= MAX_DESCRIPTION ? full : lines("") }] });
  if (failed) ctx.log.warn({ ownerId, draftId, reason: failed }, "draft notification failed");
  return !failed;
}
