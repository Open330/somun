import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../infra/db/index.js";
import type { Evidence } from "../shared/types.js";
import { InvalidInputError, type AppContext } from "./context.js";
import { localeOf, say } from "./i18n.js";
import { fetchForOwner } from "./net-policy.js";
import { ingestSignals, type IncomingSignal } from "./signals.js";
import { listEnabledSources, markPolled } from "./sources.js";

/**
 * 블로그 커넥터. RSS 2.0 / Atom 피드 URL을 소스로 두고, 새 글을 blog 글감으로 만든다.
 * 의존성 없이 정규식으로 읽는다. 제목·링크·날짜·요약만 있으면 된다.
 */
const DAY = 86400e3;

export type FeedItem = { title: string; url: string; publishedAt: number; summary?: string };

/*
 * 남의 서버가 준 최대 5MB 본문을 읽는다. 여기서 멈추면 서버 전체가 멈추므로 모두 본문 길이에 비례하는 시간에 끝나야 한다.
 * 그래서 "여는 것부터 닫는 것까지"를 정규식 하나로 찾지 않는다. 닫는 것이 없으면 여는 곳마다 끝까지 다시 읽는다.
 */
const CDATA = "<![CDATA[";
const entities = (s: string): string => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");

/** 태그 안쪽. 따옴표로 묶은 속성값 안의 <와 >는 태그의 끝이 아니다. 조각 수를 묶고 닫는 >를 요구하지 않아 되짚어 읽지 않는다. */
const INSIDE = `(?:=\\s*(?:"[^"]*"|'[^']*')|[^<>=]+|=){1,200}`;
const TAG = new RegExp(`<${INSIDE}>?`, "g"), LINK = new RegExp(`<link(?=\\s)${INSIDE}`, "gi");

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "\u2026", ndash: "\u2013", mdash: "\u2014", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", middot: "\u00b7" };
/** 128~159번. 비어 있는 번호는 공백으로 둔다. */
const WINDOWS_1252 = "\u20ac \u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152 \u017d  \u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153 \u017e\u0178";
/** 이스케이프를 한 단계만 푼다. 두 단계를 한꺼번에 풀면 본문에 적은 &lt;div&gt;가 태그가 된다. 글자가 아닌 번호는 그대로 둔다. */
const characters = (s: string): string => s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,6}));/gi, (raw, hex?: string, dec?: string, name?: string) => {
  if (name) return Object.hasOwn(NAMED, name) ? NAMED[name] : raw;
  const code = hex ? parseInt(hex, 16) : Number(dec);
  if (code < 32 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return raw;
  // 브라우저처럼 128~159는 예전 윈도우 글꼴 번호로 읽는다(&#146;은 ’).
  return code >= 128 && code < 160 ? WINDOWS_1252[code - 128] : String.fromCodePoint(code);
});
/** 이스케이프를 풀어서 나온 글에서는 HTML에 있는 태그만 태그로 본다. a < b나 Vec<T>는 글이다. */
const HTML_TAG = new RegExp(`<!doctype\\b[^<>]*>|<\\?xml[^<>]*>|</?(?:a|abbr|acronym|address|area|article|aside|audio|b|bdi|bdo|big|blockquote|body|br|button|canvas|caption|center|cite|code|col|colgroup|data|datalist|dd|del|details|dfn|dialog|div|dl|dt|em|embed|fieldset|figcaption|figure|font|footer|form|frame|frameset|h[1-6]|head|header|hgroup|hr|html|i|iframe|img|input|ins|kbd|label|legend|li|link|main|map|mark|marquee|math|menu|meta|meter|nav|nobr|noscript|object|ol|optgroup|option|output|p|param|path|picture|pre|progress|q|rp|rt|ruby|s|samp|script|search|section|select|slot|small|source|span|strike|strong|style|sub|summary|sup|svg|table|tbody|td|template|textarea|tfoot|th|thead|time|title|tr|track|tt|u|ul|var|video|wbr|[a-z][a-z0-9]{0,30}[-:][a-z0-9-]{1,60})(?=[\\s/>])(?:${INSIDE})?>?`, "gi");
const space = (m: string): string => (m.endsWith(">") ? " " : m);
/** 문단이 바뀌는 자리와 줄만 바뀌는 자리. XML에 올 수 없는 글자라 글과 섞이지 않는다. */
const BREAK = "\u0001", LINE = "\u0002";
const BLOCK = /^<\/?(?:p|div|hr|h[1-6]|li|ul|ol|dl|dt|dd|pre|blockquote|table|tr|section|article|figure|figcaption)(?=[\s/>])/i;
/** 글자 사이에 끼는 태그. 브라우저처럼 붙여 읽는다("<b>멈췄다</b>."가 "멈췄다 ."가 되지 않게). */
const INLINE = /^<\/?(?:a|b|i|em|strong|span|code|mark|u|s|del|ins|kbd|small|font)(?=[\s/>])/i;
const spaceOrBreak = (m: string): string => (!m.endsWith(">") ? m : BLOCK.test(m) ? BREAK : /^<br[\s/>]/i.test(m) ? LINE : INLINE.test(m) ? "" : " ");
type Gap = (tag: string) => string;
const stripTags = (s: string, gap: Gap = space): string => s.replace(TAG, gap);
/** 풀어서 나온 글의 태그를 뺀다. 그림(svg)과 수식(math) 안에는 <g>, <mi>처럼 HTML에 없는 태그가 오므로 모두 뺀다. */
const stripHtml = (s: string, gap: Gap = space): string => s.split(/(?=<\/?(?:svg|math)[\s/>])/i).map((part) => part.replace(/^<(?:svg|math)/i.test(part) ? TAG : HTML_TAG, gap)).join("");
const stripComments = (s: string): string => s.split("<!--").map((part, i) => { if (!i) return part; const end = part.indexOf("-->"); return end < 0 ? `<!--${part}` : ` ${part.slice(end + 3)}`; }).join("");

/** 스크립트와 스타일의 내용은 글이 아니다. 닫는 태그가 없으면 그대로 둔다. */
const stripCode = (s: string): string => s.split(/(?=<(?:script|style)[\s>])/i).map((part) => {
  const name = /^<(script|style)/i.exec(part)?.[1];
  const end = name ? part.toLowerCase().indexOf(`</${name.toLowerCase()}`) : -1;
  return end < 0 ? part : ` ${part.slice(end)}`;
}).join("");

/** 본문을 CDATA 조각과 나머지로 나눈다. ]]>를 적으려고 둘로 나눈 CDATA는 이어 붙인다. */
function pieces(s: string): { text: string; cdata: boolean }[] {
  const out: { text: string; cdata: boolean }[] = [], parts = s.split("]]>"), last = parts.pop()!;
  const add = (text: string, cdata: boolean) => {
    const before = out.at(-1);
    if (before?.cdata === cdata) before.text += text;
    else if (text) out.push({ text, cdata });
  };
  for (const part of parts) {
    const i = part.indexOf(CDATA);
    if (i < 0) add(`${part}]]>`, false);
    else { add(part.slice(0, i), false); add(part.slice(i + CDATA.length), true); }
  }
  add(last, false);
  return out;
}

/** 이미 저장한 글과 비교하는 주소. 읽는 방식을 바꾸면 같은 글이 다시 수집된다. */
const addressOf = (s: string): string => entities(stripTags(pieces(s).map((p) => p.text).join(""))).replace(/\s+/g, " ").trim();

/**
 * 사람이 읽을 글. CDATA 안은 HTML이라 태그를 빼고 한 번만 푼다. 그 밖의 글은 한 번 풀면 HTML이므로(html) 태그를 빼고 다시 푼다.
 * 태그가 이스케이프되지 않은 채 섞여 있으면(XHTML) 풀어서 나온 태그는 글에 적은 것이다.
 */
function textOf(s: string, html: boolean, gap: Gap = space): string {
  const markup = (m: string): string => (gap === space ? stripComments(m) : stripCode(stripComments(m)));
  return pieces(s.replaceAll(BREAK, " ").replaceAll(LINE, " ")).map(({ text, cdata }) => {
    const bare = stripTags(markup(text), gap), once = characters(bare);
    return !html || cdata || bare !== text ? once : characters(stripHtml(markup(once), gap));
  }).join("").replace(/\s+/g, " ").trim();
}
/** 제목은 이스케이프를 두 번 한 피드도 있다(&amp;#8217;). &nbsp; 같은 이름은 글에 적은 것일 수 있어 숫자와 괄호·따옴표만 더 푼다. */
const titleOf = (s: string): string => textOf(s, false).replace(/&(?:#x?[0-9a-f]{1,7}|lt|gt|quot|apos);/gi, characters).trim();

function rawTag(block: string, name: string): { attrs: string; body: string } | undefined {
  const open = new RegExp(`<${name}(\\s[^<>]*)?>`, "i").exec(block);
  if (!open) return undefined;
  const rest = block.slice(open.index + open[0].length), end = rest.search(new RegExp(`</${name}>`, "i"));
  return end < 0 ? undefined : { attrs: open[1] ?? "", body: rest.slice(0, end) };
}
function tag(block: string, name: string, read: (s: string) => string = titleOf): string | undefined {
  const found = rawTag(block, name);
  return found && read(found.body);
}
const attributesOf = (markup: string): Record<string, string | undefined> => {
  const attrs = Object.create(null) as Record<string, string | undefined>;
  for (const m of markup.matchAll(/\s([^\s=<>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4];
  return attrs;
};
/** Atom은 type이 html·xhtml일 때만 HTML이고, 없으면 글자 그대로다. */
const saysHtml = (attrs: string): boolean => /html$/i.test(attributesOf(attrs).type?.trim() ?? "");
function titleIn(block: string, isAtom: boolean): string {
  const found = rawTag(block, "title");
  return !found ? "" : isAtom && saysHtml(found.attrs) ? textOf(found.body, true) : titleOf(found.body);
}
function summaryOf(block: string, name: string, isAtom: boolean): string {
  const found = rawTag(block, name);
  // Atom content에는 그림 같은 자료가 그대로 올 수 있다.
  const type = isAtom ? attributesOf(found?.attrs ?? "").type?.trim() : undefined;
  if (!found || (type && !/^(?:text$|html$|xhtml$|text\/|application\/xhtml)/i.test(type))) return "";
  // 문단을 살린다. 한 덩어리로 붙이면 조건 확인 화면이 글 전체를 조건 하나로 보여 준다.
  return textOf(found.body, !isAtom || saysHtml(found.attrs), spaceOrBreak)
    // 줄바꿈 하나는 문장 가운데일 수 있어 잇는다. 나누면 조건 문장이 갈라져 찾지 못한다. 둘 이상이면 문단이다.
    .replace(/\u0002(?: ?\u0002)+/g, BREAK).replaceAll(LINE, " ").split(BREAK).map((part) => part.replace(/ {2,}/g, " ").trim()).filter(Boolean).join("\n\n");
}
/** 초안의 근거로 쓰는 글의 길이. 모델에 여러 번 넣으므로 묶는다. */
export const POST_TEXT_MAX = 6000;
/** 길면 낱말이 끝난 곳에서 자른다. 숫자 가운데서 자르면 없는 숫자가 된다. */
function cutText(text: string): string {
  if (text.length <= POST_TEXT_MAX) return text;
  const head = text.slice(0, POST_TEXT_MAX + 1), at = Math.max(head.lastIndexOf(" "), head.lastIndexOf("\n"));
  return head.slice(0, at > POST_TEXT_MAX / 2 ? at : POST_TEXT_MAX).trimEnd();
}
/**
 * 글 내용. 많은 피드가 description에 한두 문장만 두고 본문은 content에 준다(토스·우아한형제들·Cloudflare·GitHub 블로그, 2026-12-26).
 * 가장 긴 것을 쓴다. 빈 description이 본문을 가리지도 않는다.
 */
function postText(block: string, isAtom: boolean): string {
  return cutText([summaryOf(block, isAtom ? "summary" : "description", isAtom), summaryOf(block, "content", isAtom), summaryOf(block, "content:encoded", false)].reduce((a, b) => (b.length > a.length ? b : a)));
}
/** <name>…</name> 묶음들. */
function blocksOf(xml: string, name: string): string[] {
  const open = new RegExp(`<${name}[\\s>]`, "i");
  return xml.split(new RegExp(`</${name}>`, "i")).slice(0, -1).flatMap((part) => { const i = part.search(open); return i < 0 ? [] : [part.slice(i)]; });
}
/** <link> 태그들의 속성. */
function* linkTags(markup: string): Generator<Record<string, string | undefined>> {
  for (const [link] of markup.matchAll(LINK)) yield attributesOf(link);
}
const isAlternate = (link: { rel?: string }): boolean => /\balternate\b/i.test(link.rel ?? "");

/** 태그마다 접두사를 붙인 Atom(<a:feed><a:entry>). 맨 바깥 태그의 접두사만 떼어 보통 Atom으로 읽는다. */
function withoutPrefix(xml: string): string {
  const root = /<[a-z][^\s<>]*/i.exec(stripComments(xml.slice(0, 10_000)))?.[0], prefix = /^<([\w.-]+):feed$/i.exec(root ?? "")?.[1];
  return prefix ? xml.replaceAll(`<${prefix}:`, "<").replaceAll(`</${prefix}:`, "</") : xml;
}

export function parseFeed(source: string): FeedItem[] {
  const out: FeedItem[] = [], xml = withoutPrefix(source);
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const blocks = blocksOf(xml, isAtom ? "entry" : "item");
  for (const b of blocks) {
    const title = titleIn(b, isAtom);
    let url = "";
    if (isAtom) {
      const links = [...linkTags(b)].filter((link) => link.href);
      url = (links.find(isAlternate) ?? links[0])?.href ?? "";
    } else url = tag(b, "link", addressOf) ?? tag(b, "guid", addressOf) ?? "";
    const dateRaw = tag(b, isAtom ? "published" : "pubDate") ?? tag(b, isAtom ? "updated" : "dc:date") ?? "";
    const publishedAt = Date.parse(dateRaw);
    const summary = postText(b, isAtom);
    if (title && url && !Number.isNaN(publishedAt)) out.push({ title, url, publishedAt, summary: summary || undefined });
  }
  return out;
}

/** 글에 넣을 주소. 피드가 유입을 세려고 붙인 값(네이버 fromRss, Medium source=rss, utm_*)을 뺀다. 수집한 글을 가리는 주소(ref)에는 쓰지 않는다. */
export function shareableUrl(raw: string): string {
  const plain = entities(raw);
  if (!URL.canParse(plain)) return raw;
  // 나머지 글자는 그대로 둔다. URL로 다시 쓰면 값 없는 항목(?p)이나 한글 주소가 바뀐다.
  const [, path, query, hash] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(plain)!;
  const kept = (query ?? "").split("&").filter((part) => !/^(?:utm_\w+|fromRss)(?:=|$)|^(?:source|trackingCode)=rss(?:-|$)/.test(part)).join("&");
  return path + (kept ? `?${kept}` : "") + (hash ?? "");
}

const MAX_FEED_BYTES = 5_000_000;
/** 피드 하나에서 한 번에 가져올 최신 글 수. 글마다 DB에 쓰므로, 수만 개짜리 피드 하나가 서버를 멈추지 않게 묶는다. */
const MAX_POSTS = 50;

/** 본문을 max 바이트까지만 읽는다. Content-Length가 없는(청크·압축) 응답도 묶는다. 넘으면 null. */
export async function readCapped(r: Response, max: number): Promise<string | null> {
  if (!r.body) return "";
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** 주석, 스크립트, 스타일, 제목을 뺀 본문. 그 안의 글자는 태그가 아니다. 스스로 닫은 <title />에는 안이 없다. 다른 태그의 속성값에 적힌 <script>도 태그가 아니다. */
function markupOf(text: string): string {
  const open = new RegExp(`<!--(-?>)?|<title\\s+/>|<(script|style|title)(?=[\\s>])|<[a-z]${INSIDE}`, "gi");
  let out = "", at = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const comment = m[0].startsWith("<!--");
    if (!comment && !m[2]) continue;
    out += text.slice(at, m.index);
    if (m[1]) { at = open.lastIndex; continue; }
    const close = comment ? /--!?>/g : new RegExp(`</${m[2]}`, "gi");
    close.lastIndex = m.index + m[0].length;
    if (!close.exec(text)) return out;
    at = open.lastIndex = close.lastIndex;
  }
  return out + text.slice(at);
}

/** 응답이 피드인가. 웹 페이지(html)가 먼저 나오면 아니다. */
const isFeed = (text: string): boolean => /^(rss|feed|rdf)$/i.test(/<(?:[\w-]+:)?(rss|feed|rdf|html)[\s>]/i.exec(markupOf(text))?.[1] ?? "");

/** 웹 페이지가 <link rel="alternate">로 알려 주는 피드 주소들(앞의 3개). 글 피드가 보통 댓글 피드보다 앞에 온다. */
function advertisedFeeds(html: string, base: string): string[] {
  const found = new Set<string>();
  for (const link of linkTags(markupOf(html))) {
    if (found.size === 3) break;
    if (!link.href || !isAlternate(link) || !/^application\/(rss|atom)\+xml/i.test(link.type ?? "")) continue;
    try { found.add(new URL(entities(link.href).trim(), base).href); } catch { /* 잘못된 주소는 건너뛴다 */ }
  }
  return [...found];
}

type Read = { text: string; url: string } | { status: number };
/** 피드나 웹 페이지를 읽는다. 타임아웃은 본문 읽기까지 묶고, 비정상적으로 크면 읽지 않는다. */
async function read(ctx: AppContext, ownerId: string, url: string, signal: AbortSignal): Promise<Read> {
  try {
    const r = await fetchForOwner(ctx, ownerId, url, { headers: { "User-Agent": "somun/1.0 (+https://somun.jiun.dev)", Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.5" }, signal });
    if (!r.ok) { await r.body?.cancel(); ctx.log.warn({ feedUrl: url, status: r.status }, "feed fetch failed"); return { status: r.status }; }
    const text = Number(r.headers.get("content-length") ?? 0) > MAX_FEED_BYTES ? null : await readCapped(r, MAX_FEED_BYTES);
    if (text !== null) return { text, url: r.url || url };
    ctx.log.warn({ feedUrl: url }, "feed too large");
  } catch (e) { ctx.log.warn({ feedUrl: url, err: (e as Error).message }, "feed fetch failed"); }
  return { status: 0 };
}

/** 첫 화면을 읽지 못하게 막은 블로그의 RSS가 보통 있는 주소. Medium은 주소 앞쪽에 /feed가 들어간다. */
function usualFeed(address: string): string {
  const { origin, hostname, pathname } = new URL(address), name = pathname.split("/")[1];
  return hostname.replace(/^www\./, "") === "medium.com" && name ? `https://medium.com/feed/${name}` : `${origin}/feed`;
}

/**
 * 주소만 보고 그 블로그의 피드를 아는 서비스. 휴대폰에서 공유한 네이버·티스토리 주소는 페이지가 피드를 알려 주지 않고,
 * Medium은 페이지를 읽지 못하게 막지만 피드는 열어 둔다. 넣은 주소에 적힌 블로그의 것만 돌려준다.
 */
function serviceFeed(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const { hostname, pathname, searchParams } = new URL(address), name = pathname.split("/")[1];
  if (/^(m\.)?blog\.naver\.com$/.test(hostname)) {
    const id = searchParams.get("blogId") ?? name;
    return /^[\w-]+$/.test(id) ? `https://rss.blog.naver.com/${id}.xml` : undefined;
  }
  if (hostname.endsWith(".tistory.com") && hostname !== "www.tistory.com") return `https://${hostname}/rss`;
  if (/^(www\.)?medium\.com$/.test(hostname)) return name?.startsWith("@") ? usualFeed(address) : undefined; // 그 밖의 이름은 간행물인지 서비스 화면인지 알 수 없다.
  return hostname.endsWith(".medium.com") ? usualFeed(address) : undefined;
}
/** 네이버는 없는 블로그에도 제목이 빈 피드를 준다. */
const hasTitle = (feed: string): boolean => Boolean(tag(feed, "title"));

/**
 * 블로그를 연결할 때 넣은 주소에서 수집할 피드 주소를 찾는다. 피드면 그대로, 웹 페이지면 페이지가 알려 주는 피드를 쓴다.
 * 사이트 첫 화면을 넣었을 때만 흔한 주소(티스토리 등)도 열어 본다. 하위 주소에서 짐작하거나, 없는 블로그라 첫 화면으로
 * 넘어간 곳의 피드를 쓰면 남의 글을 가져올 수 있다.
 */
export async function resolveFeed(ctx: AppContext, ownerId: string, address: string, signal: AbortSignal): Promise<string> {
  const locale = localeOf(ctx, ownerId);
  const page = await read(ctx, ownerId, address, signal);
  if ("text" in page && isFeed(page.text)) return address;
  const known = serviceFeed(address), feed = known && await read(ctx, ownerId, known, signal);
  if (feed && "text" in feed && isFeed(feed.text) && hasTitle(feed.text)) return known;
  if ("status" in page && [401, 403, 429, 999].includes(page.status)) {
    const usual = usualFeed(address);
    throw new InvalidInputError(say(locale,
      `이 블로그는 자동으로 주소를 읽지 못하게 막고 있습니다(HTTP ${page.status}). RSS 주소를 직접 넣어 주세요. 보통 이 주소입니다: ${usual} 열리지 않으면 블로그의 RSS·구독 링크를 확인해 주세요.`,
      `This blog blocks automatic reading (HTTP ${page.status}). Enter its RSS address instead. It is usually: ${usual} If that doesn't open, look for an RSS or subscribe link on the blog.`));
  }
  if ("status" in page) {
    const why = page.status ? ` (HTTP ${page.status})` : "";
    throw new InvalidInputError(say(locale, `블로그 주소를 열지 못했습니다${why}. 주소를 확인해 주세요.`, `Couldn't open that blog address${why}. Check it and try again.`));
  }
  const front = new URL(address).pathname === "/", sentToFront = !front && new URL(page.url).pathname === "/";
  const candidates = sentToFront ? [] : advertisedFeeds(page.text, page.url);
  for (const url of candidates) {
    const found = await read(ctx, ownerId, url, signal);
    if ("text" in found && isFeed(found.text)) return url;
  }
  if (front) {
    // 느린 블로그에서도 시간 안에 끝나게 함께 읽고, 앞의 주소를 먼저 쓴다.
    const usual = ["/rss", "/feed", "/rss.xml", "/feed.xml"].map((path) => new URL(path, page.url).href);
    const found = (await Promise.all(usual.map((url) => read(ctx, ownerId, url, signal)))).findIndex((r) => "text" in r && isFeed(r.text));
    if (found >= 0) return usual[found];
  }
  throw new InvalidInputError(say(locale, "이 주소에서 블로그 글 목록(RSS)을 찾지 못했습니다. 블로그 첫 화면 주소나 RSS 주소를 넣어 주세요. 블로그 설정에서 RSS가 꺼져 있을 수도 있습니다.", "Couldn't find a post feed (RSS) at that address. Enter your blog's home page or its RSS address. RSS may also be turned off in your blog settings."));
}

/** 이 피드의 글을 가져온 적이 있는가. 한 서비스(host)에 여러 블로그가 있어 host로는 가리지 않는다. */
const collectedBefore = (ctx: AppContext, ownerId: string, posts: FeedItem[]): boolean =>
  ctx.db.select({ id: schema.signals.id }).from(schema.signals).where(and(eq(schema.signals.ownerId, ownerId), inArray(schema.signals.ref, posts.slice(0, 500).map((p) => `blog:${p.url}`)))).limit(1).get() !== undefined;

export async function collectBlogSource(ctx: AppContext, sourceId: number): Promise<Record<string, number>> {
  const source = listEnabledSources(ctx, { kind: "blog" }).find((s) => s.id === sourceId);
  if (!source) return {};
  const ownerId = source.ownerId;
  const since = Date.now() - 30 * DAY;
  const summary: Record<string, number> = {};
  try {
    for (const feedUrl of source.targets) {
      const r = await read(ctx, ownerId, feedUrl, AbortSignal.timeout(15_000));
      // 피드가 아닌 주소를 "새 글 없음"으로 넘기지 않는다.
      if ("status" in r || !isFeed(r.text)) { summary[feedUrl] = -1; continue; }
      const host = new URL(feedUrl).host;
      const posts = parseFeed(r.text).sort((a, b) => b.publishedAt - a.publishedAt);
      // 분류마다 같은 글을 다시 싣는 피드가 있다. 먼저 한 번씩만 남겨야 다른 글이 개수 제한에 밀리지 않는다.
      const seen = new Set<string>();
      const recent = posts.filter((i) => i.publishedAt >= since && !seen.has(i.url) && seen.add(i.url)).slice(0, MAX_POSTS);
      // 한 달 넘게 쉰 블로그도 첫 글을 만들어 볼 수 있어야 한다. 가져온 글이 하나도 없을 때만 가장 최근 글 하나를 가져온다.
      const items = recent.length || collectedBefore(ctx, ownerId, posts) ? recent : posts.slice(0, 1);
      const signals: IncomingSignal[] = items.map((i) => ({ kind: "blog_post", repo: `blog:${host}`, ref: `blog:${i.url}`, title: i.title, payload: { title: i.title, url: i.url, summary: i.summary }, occurredAt: i.publishedAt }));
      let inserted = 0;
      for (const s of signals) {
        // 글마다 근거가 다르므로 하나씩 넣는다 (ingestSignals의 evidence는 신호 묶음 공통).
        const ev: Evidence = { repo: `blog:${host}`, repoUrl: shareableUrl(String(s.payload.url)), description: String(s.payload.title), readmeExcerpt: s.payload.summary ? String(s.payload.summary) : undefined, releaseNotes: s.payload.summary ? `Blog post: ${s.payload.title}\n\n${s.payload.summary}` : undefined };
        inserted += ingestSignals(ctx, ownerId, sourceId, [s], {}, ev).inserted;
      }
      summary[feedUrl] = inserted;
    }
    markPolled(ctx, sourceId, Object.values(summary).some((n) => n < 0) ? "Blog feed unreadable" : undefined);
  } catch (e) {
    markPolled(ctx, sourceId, (e as Error).message);
    throw e;
  }
  return summary;
}
