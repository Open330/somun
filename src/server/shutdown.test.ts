import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { closeServer } from "./shutdown.js";

const listen = async (handler: http.RequestListener) => {
  const server = http.createServer(handler);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { server, port: (server.address() as AddressInfo).port };
};

it("closes while a live event stream is still open", async () => {
  const { server, port } = await listen((_q, r) => { r.writeHead(200, { "content-type": "text/event-stream" }); r.write(": hi\n\n"); });
  const ended = new Promise<void>((ok) => {
    const req = http.get({ host: "127.0.0.1", port, agent: false }, (res) => { res.on("error", () => ok()); res.on("close", ok); res.resume(); opened(); });
    req.on("error", () => ok());
  });
  let opened: () => void = () => undefined;
  await new Promise<void>((ok) => { opened = ok; });
  await closeServer(server, 50);
  await ended;
  expect(server.listening).toBe(false);
}, 5_000);

it("lets a request that is already running finish", async () => {
  const { server, port } = await listen((_q, r) => { setTimeout(() => r.end("saved"), 100); });
  const got = new Promise<string>((ok, no) => {
    http.get({ host: "127.0.0.1", port, agent: false }, (res) => { let s = ""; res.on("data", (d) => { s += d; }); res.on("end", () => ok(s)); }).on("error", no);
  });
  await new Promise<void>((ok) => server.once("request", () => ok()));
  await closeServer(server, 2_000);
  expect(await got).toBe("saved");
}, 5_000);
