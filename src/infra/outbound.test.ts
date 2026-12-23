import { spawn } from "node:child_process";
import dns from "node:dns";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchReactions } from "../app/reactions.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../server/config.js";
import { openDb, schema } from "./db/index.js";
import { assertPublicUrl, guardedFetch, publicFetch } from "./net.js";
import { blockOutbound, isLoopbackHost } from "./outbound.js";

// 막지 못해도 실제 서비스에 닿지 않도록, 존재할 수 없는 이름(.invalid)과 문서용 주소(192.0.2.0/24)만 쓴다.
const blocked: string[] = [];
let server: Server, local: string, port: number;
beforeAll(async () => {
  server = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
  local = `http://127.0.0.1:${port}`;
});
afterAll(() => new Promise((done) => server.close(done)));
// 모든 테스트에 켜져 있는 차단을 잠시 풀고, 막은 주소를 적는 것으로 바꾼다.
beforeEach(() => { blockOutbound()(); blocked.length = 0; blockOutbound((host) => blocked.push(host)); });
afterEach(() => { blockOutbound()(); blockOutbound(); });

const codeOf = async (work: Promise<unknown>) => {
  const e = await work.then(() => undefined, (error: unknown) => error) as { code?: string; cause?: { code?: string } } | undefined;
  return e?.cause?.code ?? e?.code;
};

describe("blockOutbound", () => {
  it.each([
    ["the global fetch", "api.invalid", () => fetch("https://api.invalid/x")],
    ["a numeric address", "192.0.2.1", () => fetch("http://192.0.2.1/")],
    ["publicFetch", "feed.invalid", () => publicFetch("https://feed.invalid/")],
    ["guardedFetch", "model.invalid", () => guardedFetch("https://model.invalid/v1")],
    ["node:https", "sdk.invalid", () => new Promise((done, fail) => https.get("https://sdk.invalid/", done).on("error", fail))],
    ["a raw socket", "raw.invalid", () => new Promise((done, fail) => net.connect(80, "raw.invalid", () => done(0)).on("error", fail))],
  ])("stops %s before it leaves", async (_name, host, request) => {
    expect(await codeOf(request())).toBe("EOUTBOUNDBLOCKED");
    expect(blocked).toEqual([host]);
  });

  it("stops the name lookup that checks a user's address", async () => {
    await expect(assertPublicUrl("https://name.invalid/")).rejects.toThrow("host does not resolve");
    expect(blocked).toEqual(["name.invalid"]);
  });

  it("stops the reaction lookup for a post link", async () => {
    expect(await codeOf(fetchReactions("x", "https://x.com/example/status/1"))).toBe("EOUTBOUNDBLOCKED");
    expect(await codeOf(fetchReactions("show_hn", "https://news.ycombinator.com/item?id=1"))).toBe("EOUTBOUNDBLOCKED");
    expect(blocked).toEqual(["api.fxtwitter.com", "hacker-news.firebaseio.com"]);
  });

  it("leaves this machine reachable", async () => {
    for (const url of [local, `http://localhost:${port}`]) expect(await (await fetch(url)).text()).toBe("ok");
    expect(blocked).toEqual([]);
  });

  it("puts everything back when turned off", () => {
    blockOutbound()();
    const connect = net.Socket.prototype.connect, lookup = dns.lookup, lookupAsync = dns.promises.lookup;
    const off = blockOutbound();
    expect(net.Socket.prototype.connect).not.toBe(connect);
    off();
    expect(net.Socket.prototype.connect).toBe(connect);
    expect(dns.lookup).toBe(lookup);
    expect(dns.promises.lookup).toBe(lookupAsync);
  });
});

it("knows this machine's addresses", () => {
  for (const host of ["localhost", "LOCALHOST", "127.0.0.1", "127.9.9.9", "::1", "[::1]", "::ffff:127.0.0.1", new URL("http://[::ffff:127.0.0.1]/").hostname]) expect(isLoopbackHost(host)).toBe(true);
  for (const host of ["127.0.0.1.example.com", "localhost.example.com", "10.0.0.1", "0.0.0.0", "x.com", "::ffff:10.0.0.1", new URL("http://[::ffff:10.0.0.1]/").hostname, "::ffff:7f0:1"]) expect(isLoopbackHost(host)).toBe(false);
});

it("is off unless asked for, and rejects a mistyped value", () => {
  expect(loadConfig({ SOMUN_TOKEN: "t" }).SOMUN_BLOCK_OUTBOUND).toBe("false");
  expect(loadConfig({ SOMUN_TOKEN: "t", SOMUN_BLOCK_OUTBOUND: "" }).SOMUN_BLOCK_OUTBOUND).toBe("false"); // .env에 빈 값으로 둔 경우
  expect(() => loadConfig({ SOMUN_TOKEN: "t", SOMUN_BLOCK_OUTBOUND: "yes" })).toThrow();
});

/** 진짜 서버(main.ts)에 가짜 게시 링크를 등록한다. 먼저 불러온 감시 코드가 밖으로 나가려는 이름 조회를 적고 실패시켜, 끈 상태에서도 요청은 나가지 않는다. */
async function publishOnRealServer(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "somun-outbound-"));
  const db = openDb(join(dir, "somun.db"));
  const { id } = db.insert(schema.candidates).values({ ownerId: "local", repo: "a/b", title: "t", type: "release", key: "k", evidence: { repo: "a/b", repoUrl: "https://github.com/a/b" }, status: "drafted", createdAt: Date.now(), updatedAt: Date.now() }).returning().get();
  db.$client.close();
  writeFileSync(join(dir, "watch.mjs"), `import dns from "node:dns"; import { syncBuiltinESMExports } from "node:module";
const real = dns.lookup;
dns.lookup = (host, options, cb) => { if (host === "localhost" || /^[\\d.:]+$/.test(host)) return real(host, options, cb); console.log("LOOKUP " + host); process.nextTick(cb ?? options, Object.assign(new Error("offline"), { code: "ENOTFOUND" })); };
syncBuiltinESMExports();`);
  const probe = net.createServer(); await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const free = (probe.address() as AddressInfo).port; await new Promise((done) => probe.close(done));
  const child = spawn(process.execPath, ["--import", join(dir, "watch.mjs"), "--import", "tsx", "src/server/main.ts"], { env: { PATH: process.env.PATH, HOME: dir, PORT: String(free), DATA_DIR: dir, SOMUN_TOKEN: "t", CRON: "0 0 1 1 *", ...env } });
  let log = "";
  child.stdout.on("data", (d) => (log += d)); child.stderr.on("data", (d) => (log += d));
  const until = async (text: string) => { for (let i = 0; i < 400 && !log.includes(text); i++) await new Promise((done) => setTimeout(done, 50)); expect(log).toContain(text); };
  try {
    await until("somun up");
    const res = await fetch(`http://127.0.0.1:${free}/api/publications`, { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: JSON.stringify({ candidateId: id, channel: "x", url: "https://x.com/example/status/1" }) });
    expect(res.status).toBe(200);
    await until("reactions fetch failed");
    return log;
  } finally { const closed = new Promise((done) => child.on("close", done)); child.kill("SIGKILL"); await closed; rmSync(dir, { recursive: true, force: true }); }
}

it("keeps the running server from looking up a post link only when the setting is on", async () => {
  const [off, on] = await Promise.all([publishOnRealServer({}), publishOnRealServer({ SOMUN_BLOCK_OUTBOUND: "true" })]);
  expect(off).toContain("LOOKUP api.fxtwitter.com");
  expect(off).not.toContain("SOMUN_BLOCK_OUTBOUND");
  expect(on).toContain("SOMUN_BLOCK_OUTBOUND is on");
  expect(on).toContain('"host":"api.fxtwitter.com"');
  expect(on).not.toContain("LOOKUP");
}, 40_000);
