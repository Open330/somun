import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, schema } from "../infra/db/index.js";
import type { AppContext } from "./context.js";
import { sendWeeklySummary } from "./notify.js";
import { getSettings, updateSettings } from "./settings.js";

const URL_ = "https://discord.com/api/webhooks/1/synthetic";

function setup(locale: "ko" | "en") {
  const lines: string[] = [];
  const log = pino({ level: "warn" }, { write: (l: string) => void lines.push(l) });
  const ctx: AppContext = { db: openDb(":memory:"), log, env: {}, bus: new EventEmitter(), usage: { record() {} } as unknown as AppContext["usage"] };
  ctx.db.insert(schema.settings).values({ ownerId: "a", data: { ui: { locale }, notify: { weekly: true, discordWebhookUrl: URL_ } }, updatedAt: Date.now() }).run();
  return { ctx, lines };
}

afterEach(() => vi.unstubAllGlobals());

describe("Discord webhook failures", () => {
  it("explains an unreachable Discord in the owner's language and keeps the webhook URL out of the log", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError(`fetch failed for ${URL_}`)));
    const ko = setup("ko");
    expect(await sendWeeklySummary(ko.ctx, "a", true)).toEqual({ ok: false, reason: "Discord에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요." });
    expect(ko.lines).toHaveLength(1);
    expect(ko.lines.join()).not.toContain("synthetic");
    expect(getSettings(ko.ctx, "a").notify?.lastSentAt).toBeUndefined();
    expect((await sendWeeklySummary(setup("en").ctx, "a", true)).reason).toBe("Could not reach Discord. Try again in a moment.");
  });

  it.each([401, 404])("says how to fix a webhook Discord rejects with %i", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status })));
    expect((await sendWeeklySummary(setup("ko").ctx, "a", true)).reason).toContain("URL을 다시 복사해 저장하세요");
  });

  it("keeps the status for other rejections and records a sent summary", async () => {
    const { ctx } = setup("ko");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("", { status: 429 })).mockResolvedValueOnce(new Response(null, { status: 204 })));
    expect(await sendWeeklySummary(ctx, "a", true)).toEqual({ ok: false, reason: "Discord 429" });
    expect((await sendWeeklySummary(ctx, "a", true)).ok).toBe(true);
    expect(getSettings(ctx, "a").notify?.lastSentAt).toBeGreaterThan(0);
  });

  it("does not restore a webhook that was removed while the summary was being sent", async () => {
    const { ctx } = setup("ko");
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => {
      updateSettings(ctx, "a", { notify: { weekly: false, discordWebhookUrl: "" } });
      return new Response(null, { status: 204 });
    }));
    expect((await sendWeeklySummary(ctx, "a", true)).ok).toBe(true);
    expect(getSettings(ctx, "a").notify).toMatchObject({ weekly: false });
    expect(getSettings(ctx, "a").notify?.discordWebhookUrl).toBeUndefined();
  });
});
