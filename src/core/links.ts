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

const pathOf = (url: URL): string => { const p = url.pathname.replace(/\/+$/, ""); try { return decodeURIComponent(p).normalize("NFC"); } catch { return p; } };
/** 해시로 화면을 나누는 사이트(#/posts/1)에서는 조각도 목적지다. */
const routeOf = (url: URL): string => (/^#!?\//.test(url.hash) ? url.hash : "");
/** 예전에 모은 Atom 글의 주소에는 풀지 않은 &amp;가 남아 있다. */
const plainAddress = (post: string): string => post.replace(/&amp;/g, "&");

/** 같은 글의 주소인가. http/https, www, 끝의 /, 글 주소에 덧붙인 유입 표시는 목적지를 바꾸지 않는다. 글 주소에 있던 쿼리는 그대로 있어야 한다. */
export function samePost(link: string, post: string): boolean {
  try {
    const a = new URL(link), b = new URL(plainAddress(post));
    const site = (url: URL) => `${url.hostname.replace(/^www\./, "")}:${url.port}`;
    return site(a) === site(b) && pathOf(a) === pathOf(b) && routeOf(a) === routeOf(b) && [...b.searchParams].every(([key, value]) => a.searchParams.getAll(key).includes(value));
  } catch { return false; }
}

/** 본문의 링크 하나가 이 글로 가는가. 주소 뒤에 붙은 따옴표·강조 기호·조사는 떼고도 본다. */
export function linksToPost(token: string, post: string): boolean {
  const bare = token.replace(/[*_~"'”’」』》]+$/u, "");
  return [token, bare, bare.replace(/(?:에서|으로|입니다|에|은|는|이|가|을|를|의|로|와|과|도)$/u, "")].some((candidate) => samePost(candidate, post));
}

/** 두 글자열이 몇 글자 다른가. limit을 넘으면 limit + 1. */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...next) > limit) return limit + 1;
    row = next;
  }
  return row[b.length];
}

/**
 * 모델이 옮겨 적다 틀린 글 주소를 바로잡는다. 긴 한글 주소는 한두 글자만 달라져도 열리지 않는다.
 * 본문의 링크가 하나뿐이고 그 줄에 링크만 있을 때, 마지막 경로의 글자 몇 개만 다르면 바꾼다. 한 서비스에 여러 블로그가 있고
 * 숫자만 다른 주소는 다른 글이므로, 앞 경로·숫자·쿼리가 다르면 두고 lint(post_link)가 알린다.
 */
export function fixPostLink(body: string, address: string): string {
  const links = body.match(/https?:\/\/\S+/gi) ?? [], post = plainAddress(address);
  if (links.length !== 1 || !/^https?:\/\//i.test(post) || !URL.canParse(links[0]) || !URL.canParse(post) || samePost(links[0], post)) return body;
  const a = new URL(links[0]), b = new URL(post);
  const split = (url: URL) => { const path = pathOf(url), at = path.lastIndexOf("/") + 1; return [path.slice(0, at), path.slice(at)]; };
  const [parentA, a1] = split(a), [parentB, b1] = split(b), digits = (s: string) => s.replace(/\D/g, "");
  const limit = Math.max(1, Math.floor(b1.length / 10));
  if (host(links[0]) !== host(post) || a.port !== b.port || parentA !== parentB || a.search !== b.search || a.hash !== b.hash || digits(a1) !== digits(b1)
    || b1.length < 6 || b1.length > 500 || distance(a1, b1, limit) > limit) return body;
  return body.split("\n").map((line) => (line.trim() === links[0] ? post : line)).join("\n");
}

/** 뒤에 올 링크가 있어야 말이 되는 끝말. 링크만 떼면 "…the project at"처럼 끊긴다. */
const NEEDS_LINK = /(?:^|\s)(?:at|on|in|to|from|via|out|of|for|by|with|is|see|visit|check|read|the|and|or)$|[가-힣](?:은|는|을|를|에|에서|의|으로)$/i;

/** 마지막 문장이 시작하는 자리. 앞에 끝난 문장이 없으면 -1. */
function lastSentenceStart(line: string): number {
  const ends = [...line.matchAll(/(?<!\b(?:e\.g|i\.e|vs|etc))[.!?。！？]["”’')]?[ \t]+(?=\S)/gi)], end = ends[ends.length - 1];
  return end ? end.index + end[0].length : -1;
}

/**
 * 마지막 문장 뒤에 붙여 쓴 링크를 다음 단락으로 내린다. 모델은 글 주소를 문장 끝에 이어 쓰는 때가 많은데, 그러면 읽기 어렵고
 * 위의 주소 바로잡기(줄에 링크만 있을 때)도 걸리지 않는다. 링크를 가리키는 이름표("원문: https://…")나 목록 줄은 그대로 둔다.
 * 링크가 문장의 일부면("Check out the project at https://…") 그 문장째 내리고, 앞에 다른 문장이 없으면 그대로 둔다.
 */
export function linkOnOwnLine(body: string): string {
  if ((body.match(/https?:\/\//gi) ?? []).length !== 1) return body;
  const lines = body.trimEnd().split("\n"), last = lines[lines.length - 1], m = /^(.*\S)[ \t]+(https?:\/\/\S+)$/i.exec(last);
  if (!m || /^\s*(?:[-*•#>]|\d+[.)])/.test(m[1]) || /[^\p{L}\p{N}.!?。！？"”’')%]$/u.test(m[1]) || m[1].length < 20) return body;
  const start = lastSentenceStart(last), lead = m[1].slice(Math.max(start, 0));
  // 앞이 끝난 문장이면 lead는 비어 있다(문장 끝 뒤가 바로 링크).
  const part = lead !== "" && !/[.!?。！？]["”’')]?$/.test(m[1]) && (/[.!?。！？]$/.test(m[2]) || NEEDS_LINK.test(m[1]) || (start > 0 && !/\s/.test(lead)));
  if (part) return start > 0 ? [...lines.slice(0, -1), last.slice(0, start).trimEnd(), "", last.slice(start)].join("\n") : body;
  return [...lines.slice(0, -1), m[1], "", m[2]].join("\n");
}

/**
 * LinkedIn은 문단을 나눠야 읽힌다. 마지막 문장 끝에 붙은 링크와 그 뒤 해시태그를 각각 따로 둔다. 링크가 마지막 문장 가운데 있으면 그 문장을 따로 둔다.
 * 링크를 옮길 수 없거나 문단이 7개(LinkedIn 린트의 상한)를 넘게 되면 그대로 둔다.
 */
export function linkAndTagsApart(body: string): string {
  const text = body.trimEnd(), tags = /(?<=https?:\/\/\S+)[ \t]+(#[^\s#]+(?:[ \t]+#[^\s#]+)*)$/i.exec(text);
  const main = tags ? text.slice(0, tags.index) : text;
  let apart = linkOnOwnLine(main);
  if (apart === main && !/(?:^|\n)https?:\/\/\S+$/i.test(main)) {
    const at = main.lastIndexOf("\n") + 1, line = main.slice(at), start = lastSentenceStart(line);
    if (start < 20 || /^\s*(?:[-*•#>]|\d+[.)])/.test(line) || (main.match(/https?:\/\//gi) ?? []).length !== 1 || !/\s\(?https?:\/\/\S+[ \t]+\S/i.test(line.slice(start))) return body;
    apart = `${main.slice(0, at)}${line.slice(0, start).trimEnd()}\n\n${line.slice(start)}`;
  }
  const out = tags ? `${apart}\n\n${tags[1]}` : apart;
  return out === main || out.split(/\n\s*\n/).length > 7 ? body : out;
}
