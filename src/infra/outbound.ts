import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

/**
 * 시험 환경용 차단: 이 프로세스가 이 컴퓨터 밖으로 여는 연결과 이름 조회를 막는다(SOMUN_BLOCK_OUTBOUND=true).
 *
 * 외부 요청은 전역 fetch, undici, 모델 SDK, 로그인 키 조회 등 여러 곳에서 나간다. 호출하는 곳마다 막으면 새로 생긴 곳이 빠지므로,
 * 모두가 지나는 TCP 연결 한 곳에서 막는다. 루프백과 유닉스 소켓은 그대로 두어 가짜 모델 서버와 로컬 워커는 동작한다.
 * 부르지 않으면 아무것도 바뀌지 않는다. 자식 프로세스에는 적용되지 않는다.
 */
export class OutboundBlockedError extends Error {
  readonly code = "EOUTBOUNDBLOCKED";
  constructor(host: string) { super(`outbound request to ${host} blocked (SOMUN_BLOCK_OUTBOUND)`); }
}

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1") return true;
  if (/^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(h)) return true; // URL이 ::ffff:127.0.0.1을 바꿔 적은 형태
  const v4 = h.startsWith("::ffff:") ? h.slice(7) : h;
  return net.isIPv4(v4) && v4.startsWith("127.");
}

/** Socket.connect의 호출 형태: (options), (port, host), (path), 그리고 net.connect가 미리 정리해 넘기는 [options, callback]. */
function targetHost(args: unknown[]): string | undefined {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (first && typeof first === "object") {
    const o = first as { path?: string | null; host?: string | null };
    return o.path ? undefined : o.host || "localhost";
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return undefined;
  return typeof args[1] === "string" ? args[1] : "localhost";
}

let restore: (() => void) | undefined;

/** 차단을 켠다. 돌려준 함수를 부르면 원래대로 돌아간다. 이미 켜져 있으면 그대로 둔다. */
export function blockOutbound(onBlocked?: (host: string) => void): () => void {
  if (restore) return restore;
  const connect = net.Socket.prototype.connect, lookup = dns.lookup, lookupAsync = dns.promises.lookup;
  const refuse = (host: string) => { onBlocked?.(host); return new OutboundBlockedError(host); };
  const allowed = (host: string) => !host || isLoopbackHost(host) || net.isIP(host) !== 0; // 숫자 주소는 조회해도 밖으로 나가지 않는다

  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const host = targetHost(args);
    if (host === undefined || isLoopbackHost(host)) return Reflect.apply(connect, this, args) as net.Socket;
    const error = refuse(host);
    process.nextTick(() => this.destroy(error));
    return this;
  } as typeof connect;
  dns.lookup = Object.assign((host: string, ...rest: unknown[]) => {
    if (allowed(host)) return Reflect.apply(lookup, dns, [host, ...rest]) as void;
    const callback = rest.at(-1) as (err: Error) => void, error = refuse(host);
    process.nextTick(() => callback(error));
  }, lookup) as typeof lookup;
  dns.promises.lookup = (async (host: string, ...rest: unknown[]) => {
    if (allowed(host)) return Reflect.apply(lookupAsync, dns.promises, [host, ...rest]) as unknown;
    throw refuse(host);
  }) as typeof lookupAsync;
  syncBuiltinESMExports();

  restore = () => {
    net.Socket.prototype.connect = connect;
    dns.lookup = lookup;
    dns.promises.lookup = lookupAsync;
    syncBuiltinESMExports();
    restore = undefined;
  };
  return restore;
}
