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

function unescape(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, " ").trim();
}
function tag(block: string, name: string): string | undefined {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i").exec(block);
  return m ? unescape(m[1]) : undefined;
}

export function parseFeed(xml: string): FeedItem[] {
  const out: FeedItem[] = [];
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const blocks = isAtom ? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [] : xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? [];
  for (const b of blocks) {
    const title = tag(b, "title") ?? "";
    let url = "";
    if (isAtom) {
      const link = /<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i.exec(b) ?? /<link[^>]*href=["']([^"']+)["']/i.exec(b);
      url = link?.[1] ?? "";
    } else url = tag(b, "link") ?? tag(b, "guid") ?? "";
    const dateRaw = tag(b, isAtom ? "published" : "pubDate") ?? tag(b, isAtom ? "updated" : "dc:date") ?? "";
    const publishedAt = Date.parse(dateRaw);
    const summary = (tag(b, isAtom ? "summary" : "description") ?? tag(b, "content") ?? tag(b, "content:encoded") ?? "").slice(0, 1200);
    if (title && url && !Number.isNaN(publishedAt)) out.push({ title, url, publishedAt, summary: summary || undefined });
  }
  return out;
}

const MAX_FEED_BYTES = 5_000_000;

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

/** 주석을 뺀 본문. 주석 처리된 옛 태그를 읽지 않는다. (정규식은 닫히지 않은 주석이 많으면 느려진다.) */
const uncommented = (text: string): string => text.split("-->").map((part) => part.split("<!--", 1)[0]).join("");

/** 응답이 피드인가. 웹 페이지(html)가 먼저 나오면 아니다. */
const isFeed = (text: string): boolean => /^(rss|feed|rdf)$/i.test(/<(?:[\w-]+:)?(rss|feed|rdf|html)[\s>]/i.exec(uncommented(text))?.[1] ?? "");

/** 웹 페이지가 <link rel="alternate">로 알려 주는 피드 주소들(앞의 3개). 글 피드가 보통 댓글 피드보다 앞에 온다. */
function advertisedFeeds(html: string, base: string): string[] {
  const found = new Set<string>();
  // 따옴표 안의 <와 >는 태그의 끝이 아니다. 조각 수를 묶고 닫는 >를 요구하지 않아, 깨진 태그가 많아도 되짚어 읽지 않는다.
  for (const [tag] of uncommented(html).matchAll(/<link(?=\s)(?:=\s*(?:"[^"]*"|'[^']*')|[^<>=]+|=){1,200}/gi)) {
    if (found.size === 3) break;
    const attrs: Record<string, string> = {};
    for (const m of tag.matchAll(/\s([a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) attrs[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4];
    const { href, rel = "", type = "" } = attrs;
    if (!href || !/\balternate\b/i.test(rel) || !/^application\/(rss|atom)\+xml/i.test(type)) continue;
    try { found.add(new URL(unescape(href), base).href); } catch { /* 잘못된 주소는 건너뛴다 */ }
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

/**
 * 블로그를 연결할 때 넣은 주소에서 수집할 피드 주소를 찾는다. 피드면 그대로, 웹 페이지면 페이지가 알려 주는 피드를 쓴다.
 * 사이트 첫 화면을 넣었을 때만 흔한 주소(티스토리 등)도 열어 본다. 하위 주소에서 짐작하거나, 없는 블로그라 첫 화면으로
 * 넘어간 곳의 피드를 쓰면 남의 글을 가져올 수 있다.
 */
export async function resolveFeed(ctx: AppContext, ownerId: string, address: string, signal: AbortSignal): Promise<string> {
  const locale = localeOf(ctx, ownerId);
  const page = await read(ctx, ownerId, address, signal);
  if ("status" in page) {
    const why = page.status ? ` (HTTP ${page.status})` : "";
    throw new InvalidInputError(say(locale, `블로그 주소를 열지 못했습니다${why}. 주소를 확인해 주세요.`, `Couldn't open that blog address${why}. Check it and try again.`));
  }
  if (isFeed(page.text)) return address;
  const front = new URL(address).pathname === "/", sentToFront = !front && new URL(page.url).pathname === "/";
  const candidates = sentToFront ? [] : advertisedFeeds(page.text, page.url);
  if (front) candidates.push(...["/rss", "/feed"].map((path) => new URL(path, page.url).href));
  for (const url of candidates) {
    const found = await read(ctx, ownerId, url, signal);
    if ("text" in found && isFeed(found.text)) return url;
  }
  throw new InvalidInputError(say(locale, "이 주소에서 블로그 글 목록(RSS)을 찾지 못했습니다. 블로그 첫 화면 주소나 RSS 주소를 넣어 주세요. 블로그 설정에서 RSS가 꺼져 있을 수도 있습니다.", "Couldn't find a post feed (RSS) at that address. Enter your blog's home page or its RSS address. RSS may also be turned off in your blog settings."));
}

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
      const items = parseFeed(r.text).filter((i) => i.publishedAt >= since);
      const host = new URL(feedUrl).host;
      const signals: IncomingSignal[] = items.map((i) => ({ kind: "blog_post", repo: `blog:${host}`, ref: `blog:${i.url}`, title: i.title, payload: { title: i.title, url: i.url, summary: i.summary }, occurredAt: i.publishedAt }));
      let inserted = 0;
      for (const s of signals) {
        // 글마다 근거가 다르므로 하나씩 넣는다 (ingestSignals의 evidence는 신호 묶음 공통).
        const ev: Evidence = { repo: `blog:${host}`, repoUrl: String(s.payload.url), description: String(s.payload.title), readmeExcerpt: s.payload.summary ? String(s.payload.summary) : undefined, releaseNotes: s.payload.summary ? `Blog post: ${s.payload.title}\n\n${s.payload.summary}` : undefined };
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
