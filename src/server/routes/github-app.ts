import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { githubAppConfig, saveGithubApp } from "../../app/connectors.js";
import type { AppContext } from "../../app/context.js";
import { schema } from "../../infra/db/index.js";
import { appManifest } from "../../infra/github/app.js";
import type { AuthVars } from "../auth.js";
import type { Config } from "../config.js";

const KEY = "github_app_setup";
const COOKIE = "somun_github_app_state";
const COOKIE_PATH = "/api/github/app";
const TTL = 15 * 60_000;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function canConfigureGithubApp(c: Context<{ Variables: AuthVars }>, config: Config): boolean {
  return Boolean(config.SOMUN_ADMIN_OWNER_ID && c.get("authMethod") !== "anonymous" && c.get("ownerId") === config.SOMUN_ADMIN_OWNER_ID);
}

/** 등록할 수 없는 이유. 화면이 무엇을 설정해야 하는지 알려 줄 때 쓴다. */
export function githubAppSetupBlock(c: Context<{ Variables: AuthVars }>, config: Config): "anonymous" | "no-admin" | "not-admin" | undefined {
  if (canConfigureGithubApp(c, config)) return undefined;
  if (c.get("authMethod") === "anonymous") return "anonymous";
  return config.SOMUN_ADMIN_OWNER_ID ? "not-admin" : "no-admin";
}

export function startGithubAppSetup(ctx: AppContext, config: Config) {
  return (c: Context<{ Variables: AuthVars }>) => {
    if (!canConfigureGithubApp(c, config)) return c.json({ error: "admin required" }, 403);
    if (githubAppConfig(ctx)) return c.json({ error: "GitHub App already configured" }, 409);
    const state = randomBytes(32).toString("hex");
    const now = Date.now();
    const value = JSON.stringify({ hash: hash(state), ownerId: c.get("ownerId"), expiresAt: now + TTL });
    ctx.db.insert(schema.appState).values({ key: KEY, value, updatedAt: now }).onConflictDoUpdate({ target: schema.appState.key, set: { value, updatedAt: now } }).run();
    const base = config.SOMUN_PUBLIC_URL ?? new URL(c.req.url).origin;
    setCookie(c, COOKIE, state, { httpOnly: true, sameSite: "Lax", secure: new URL(base).protocol === "https:", path: COOKIE_PATH, maxAge: TTL / 1000 });
    c.header("Cache-Control", "no-store");
    return c.json({ manifest: appManifest(base.replace(/\/$/, "")), createUrl: `https://github.com/settings/apps/new?state=${state}` });
  };
}

/** Public redirect: the administrator's one-time state and browser cookie authorize this callback. */
export function githubAppCreated(ctx: AppContext) {
  return async (c: Context) => {
    // GitHub에서 돌아온 브라우저에는 JSON 원문 대신 다시 시작할 수 있는 화면을 보인다.
    const fail = (error: string, status: 400 | 409 | 502, reason: "expired" | "exists" | "github") =>
      c.req.header("accept")?.includes("text/html") ? c.redirect(`/setup/github-app?error=${reason}`) : c.json({ error }, status);
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const state = c.req.query("state");
    const cookie = getCookie(c, COOKIE);
    const code = c.req.query("code");
    if (!state || !cookie || state !== cookie || !code) return fail("invalid setup callback", 400, "expired");
    const authorized = ctx.db.$client.transaction(() => {
      const row = ctx.db.select().from(schema.appState).where(eq(schema.appState.key, KEY)).get();
      if (!row) return false;
      const pending = JSON.parse(row.value) as { hash: string; expiresAt: number };
      if (pending.hash !== hash(state) || pending.expiresAt <= Date.now()) return false;
      ctx.db.delete(schema.appState).where(eq(schema.appState.key, KEY)).run();
      return true;
    }).immediate();
    if (!authorized) return fail("invalid or expired setup state", 400, "expired");
    deleteCookie(c, COOKIE, { path: COOKIE_PATH });
    if (githubAppConfig(ctx)) return fail("GitHub App already configured", 409, "exists");
    const response = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
      method: "POST", headers: { Accept: "application/vnd.github+json", "User-Agent": "somun" }, signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!response?.ok) return fail("GitHub App conversion failed; restart setup", 502, "github");
    const parsed = z.object({ id: z.number().int().positive(), slug: z.string().min(1), pem: z.string().min(1), webhook_secret: z.string().optional(), client_id: z.string().optional(), client_secret: z.string().optional() }).safeParse(await response.json().catch(() => null));
    if (!parsed.success) return fail("invalid GitHub App response; restart setup", 502, "github");
    if (!saveGithubApp(ctx, parsed.data)) return fail("GitHub App already configured", 409, "exists");
    ctx.log.info({ slug: parsed.data.slug, id: parsed.data.id }, "github app created");
    return c.redirect("/connectors?app=created");
  };
}
