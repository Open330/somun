import type { Channel } from "./channels.js";
import { postLength } from "./post-length.js";

/**
 * 복사할 때 링크에 채널 표시를 붙인다(순수 함수). 저장된 초안은 그대로 두고 클립보드로 가는 글만 바꾼다.
 * - 저장소 홈페이지와 같은 호스트의 링크: utm_source=<채널>&utm_medium=social&utm_campaign=somun
 * - App Store 캠페인 링크(pt가 이미 있는 것): ct=somun-<채널>. pt 없는 ct는 App Analytics에 잡히지 않으므로 건드리지 않는다.
 * GitHub 링크는 GitHub가 유입 경로를 도메인 단위로 따로 보여 주므로 바꾸지 않는다.
 * Show HN·Show GN은 커뮤니티가 추적 파라미터를 꺼려 붙이지 않는다. 블로그 개요는 링크가 없다.
 */
export const TRACKED_CHANNELS: readonly Channel[] = ["x", "threads", "linkedin"];

// ASCII만 링크로 본다. 한국어 글은 "…/에서"처럼 조사가 링크에 붙어 오는데, 그걸 링크로 읽으면 인코딩돼 문장이 깨진다.
const URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&*+,;=%()'\\]+/g;
/** 문장 끝 구두점은 링크가 아니다. */
const TRAILING = /[.,;:!?]+$/;

const host = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  try { return new URL(raw).hostname.replace(/^www\./, "").toLowerCase(); } catch { return undefined; }
};

export function trackLinks(text: string, opts: { channel: Channel; homepage?: string }): string {
  if (!TRACKED_CHANNELS.includes(opts.channel)) return text;
  const home = host(opts.homepage);
  return text.replace(URL_RE, (match: string, offset: number) => {
    const punctuation = match.match(TRAILING)?.[0] ?? "";
    const unpunctuated = punctuation ? match.slice(0, -punctuation.length) : match;
    const opening = text[offset - 1];
    const closing = opening === "(" && unpunctuated.endsWith(")") ? ")" : opening === "'" && unpunctuated.endsWith("'") ? "'" : "";
    const raw = closing ? unpunctuated.slice(0, -1) : unpunctuated;
    // Consume ambiguous path characters without tagging a partial address.
    if (/[()'\\]/.test(raw)) return match;
    const tail = closing + punctuation;
    let url: URL;
    try { url = new URL(raw); } catch { return match; }
    const h = url.hostname.replace(/^www\./, "").toLowerCase();
    if (h === "apps.apple.com" && url.searchParams.has("pt")) {
      if (url.searchParams.has("ct")) return match;
      url.searchParams.set("ct", `somun-${opts.channel}`);
      return url.toString() + tail;
    }
    if (!home || h !== home || url.searchParams.has("utm_source")) return match;
    url.searchParams.set("utm_source", opts.channel);
    url.searchParams.set("utm_medium", "social");
    url.searchParams.set("utm_campaign", "somun");
    return url.toString() + tail;
  });
}

/**
 * 채널 글자 수 안에 들어갈 때만 채널 표시를 붙인다. lint와 글자 수 표시는 저장된 본문을 재므로,
 * 표시를 붙여 한도를 넘기면(LinkedIn처럼 링크를 그대로 세는 채널, X가 링크로 보지 않는 주소) 검사를 통과한 원문을 그대로 보낸다.
 */
export function trackLinksWithin(text: string, opts: { channel: Channel; homepage?: string; maxChars: number | null }): string {
  const tracked = trackLinks(text, opts);
  return opts.maxChars === null || postLength(opts.channel, tracked) <= opts.maxChars || postLength(opts.channel, tracked) <= postLength(opts.channel, text) ? tracked : text;
}

/**
 * 첫 소개 글의 마지막 줄 링크. 생성 프롬프트와 lint가 같은 값을 쓴다.
 * 홈페이지가 주소 하나면 그대로, 스킴 없는 도메인(GitHub 홈페이지 칸의 "tool.example")이면 https://를 붙이고, 아니면 수집한 원래 주소(저장소, RSS 글).
 */
export function introductionLink(source: { homepage?: string; repoUrl?: string; repo?: string }): string {
  const given = source.homepage?.trim();
  const homepage = given && /^https?:\/\//i.test(given) ? given : given && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]\S*)?$/i.test(given) ? `https://${given}` : undefined;
  // 주소로 풀리지 않는 값(https://example.org:nope 등)은 쓰지 않는다. lint의 preferred_link도 new URL로 본다.
  if (homepage && !/\s/.test(homepage)) {
    // 스킴을 적은 주소는 URL로 풀리면 쓴다(IPv6 등). 점 있는 도메인 규칙은 스킴 없는 값을 고를 때만 위에서 적용했다.
    try { if (new URL(homepage).hostname) return homepage; } catch { /* 원래 주소로 */ }
  }
  // 원래 주소도 절대 http(s) 주소일 때만 요구한다(RSS 항목의 상대 주소 등은 요구하지 않는다).
  const original = source.repoUrl?.trim();
  if (original && /^https?:\/\/\S+$/i.test(original)) {
    try { if (new URL(original).hostname) return original; } catch { /* 요구하지 않음 */ }
  }
  if (original) return "";
  return source.repo?.includes("/") && !source.repo.includes(":") ? `https://github.com/${source.repo}` : "";
}

/** 같은 글의 주소인가. http/https, www, 끝의 /, 조각, 글 주소에 덧붙인 유입 표시는 목적지를 바꾸지 않는다. 글 주소에 있던 쿼리는 그대로 있어야 한다. */
export function samePost(link: string, post: string): boolean {
  try {
    const a = new URL(link), b = new URL(post);
    const path = (url: URL) => { const p = url.pathname.replace(/\/+$/, ""); try { return decodeURIComponent(p).normalize("NFC"); } catch { return p; } };
    const site = (url: URL) => `${url.hostname.replace(/^www\./, "")}:${url.port}`;
    return site(a) === site(b) && path(a) === path(b) && [...b.searchParams].every(([key, value]) => a.searchParams.getAll(key).includes(value));
  } catch { return false; }
}

/**
 * 모델이 옮겨 적다 틀린 글 주소를 바로잡는다. 긴 한글 주소는 한두 글자만 달라져도 열리지 않는다.
 * 본문의 링크가 하나뿐이고, 그 줄에 링크만 있고, 같은 블로그의 주소일 때만 바꾼다. 나머지는 lint(post_link)가 알린다.
 */
export function fixPostLink(body: string, post: string): string {
  const links = body.match(/https?:\/\/\S+/gi) ?? [];
  if (links.length !== 1 || !/^https?:\/\//i.test(post) || samePost(links[0], post) || host(links[0]) !== host(post)) return body;
  return body.split("\n").map((line) => (line.trim() === links[0] ? post : line)).join("\n");
}
