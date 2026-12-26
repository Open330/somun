/** 저장소도 소유자도 아닌 GitHub 화면. */
const SERVICE_PAGES = /^(?:search|users|settings|topics|explore|marketplace|notifications|sponsors|features|login|apps|collections|trending|stars|new|pulls|issues)$/i;

/**
 * GitHub 직접 지정은 소유자, 소유자/저장소, 그 저장소 어느 화면의 주소든 받는다. 주소창에서 복사하면
 * ?tab=readme-ov-file이나 /tree/main이 붙고, 브라우저에 따라 https://가 빠진다.
 */
export function normalizeGithubTarget(input: string): string | null {
  let target = input.trim().replace(/^git@github\.com:/i, "https://github.com/").replace(/^(?=(?:www\.)?github\.com\/)/i, "https://");
  if (/^https?:\/\//i.test(target)) {
    try {
      const url = new URL(target);
      if (!/^(www\.)?github\.com$/.test(url.hostname) || url.port || url.username || url.password) return null;
      const parts = url.pathname.split("/").slice(1);
      if ((!parts[1] && parts.length > 2) || SERVICE_PAGES.test(parts[0])) return null;
      // 조직의 저장소 목록은 github.com/orgs/<조직>/repositories에 있다.
      target = parts[0] === "orgs" ? parts[1] ?? "" : parts.slice(0, 2).join("/");
    } catch { return null; }
  }
  target = target.replace(/\/$/, "").replace(/\.git$/, "");
  return /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?(?:\/[a-z\d_.-]{1,100})?$/i.test(target) && !/\/(?:\.|\.\.)$/.test(target) ? target : null;
}
