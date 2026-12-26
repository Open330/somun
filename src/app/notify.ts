import { eq } from "drizzle-orm";
import { schema } from "../infra/db/index.js";
import type { AppContext } from "./context.js";
import { getSettings, updateSettings } from "./settings.js";
import { listSuggestions } from "./learning.js";
import { say } from "./i18n.js";
import { weeklyPickView } from "./weekly-pick.js";
import type { WeeklyPickView } from "../shared/types.js";
import { awaitingPublication } from "./candidates.js";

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
  let r: Response;
  try {
    r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    // 웹훅 주소는 비밀값이라 오류 문구를 그대로 남기지 않는다.
    ctx.log.warn({ ownerId, err: (e as Error).name }, "discord webhook unreachable");
    return { ok: false, reason: say(lc, "Discord에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.", "Could not reach Discord. Try again in a moment.") };
  }
  if (r.status === 401 || r.status === 404) return { ok: false, reason: say(lc, "Discord가 이 웹훅을 찾지 못했습니다. Discord에서 URL을 다시 복사해 저장하세요.", "Discord does not recognize this webhook. Copy the URL from Discord again and save it.") };
  if (!r.ok) return { ok: false, reason: `Discord ${r.status}` };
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
