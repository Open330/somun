import { GitHubClient } from "../infra/github/client.js";
import { installationToken } from "../infra/github/app.js";
import { githubAppConfig, ownerOfInstallation } from "./connectors.js";
import { isTrusted, type AppContext } from "./context.js";
import { localeOf, say } from "./i18n.js";

/**
 * 소유자가 GitHub를 읽을 토큰. 설치 토큰은 그 설치를 연결한 소유자만 쓴다.
 * 서버 토큰은 운영자(trustedOwners)만 비공개 저장소까지 읽고, 나머지는 공개 저장소만(publicOnly).
 */
export async function githubAccess(ctx: AppContext, ownerId: string, installationId?: number): Promise<{ gh: GitHubClient; publicOnly: boolean }> {
  if (installationId) {
    if (ownerOfInstallation(ctx, installationId) !== ownerId) throw new Error(say(localeOf(ctx, ownerId), "이 계정에 연결된 GitHub 설치가 아닙니다.", "This GitHub installation is not linked to this account."));
    const cfg = githubAppConfig(ctx);
    if (!cfg) throw new Error(say(localeOf(ctx, ownerId), "GitHub App이 설정되지 않았습니다.", "The GitHub App is not configured."));
    return { gh: new GitHubClient(await installationToken(cfg, installationId)), publicOnly: false };
  }
  if (!ctx.env.githubToken) throw new Error(say(localeOf(ctx, ownerId), "GitHub 토큰이 없습니다. GitHub App을 설치하거나 GITHUB_TOKEN을 설정하세요.", "No GitHub token. Install the GitHub App or set GITHUB_TOKEN."));
  return { gh: new GitHubClient(ctx.env.githubToken), publicOnly: !isTrusted(ctx, ownerId) };
}
