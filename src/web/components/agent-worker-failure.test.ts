// @vitest-environment jsdom
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { serve } from "@hono/node-server";
import { cleanup, render } from "@testing-library/react";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import type { JobProgress } from "@shared/types";
import type { AppContext } from "../../app/context.js";
import { enqueueJob } from "../../app/pipeline.js";
import { DEFAULT_SETTINGS } from "../../app/settings.js";
import { openDb, schema } from "../../infra/db/index.js";
import { createApp } from "../../server/app.js";
import { loadConfig } from "../../server/config.js";
import { GenerationStatus } from "./GenerationStatus";
import { WorkStatusPanel } from "./WorkspaceStatus";

// 진짜 워커 스크립트를 가짜 CLI로 돌려, 실패가 서버를 거쳐 두 화면에 어떻게 보이는지 본다.
const { jobs } = vi.hoisted(() => ({ jobs: { data: [] as unknown[], error: null, reload: () => {} } }));
vi.mock("../lib/api", () => ({
  useResource: (path: string) => (path.startsWith("/jobs/status") ? jobs : { data: undefined, error: null, reload: () => {} }),
  post: vi.fn(),
}));
afterEach(cleanup);

async function runWorker(cli: "claude" | "codex", script: string | null, oldServer = false) {
  const bin = mkdtempSync(join(tmpdir(), "somun-fake-cli-"));
  const db = openDb(":memory:");
  const ctx: AppContext = {
    db,
    log: pino({ level: "silent" }),
    env: {},
    bus: new EventEmitter(),
    usage: { record: vi.fn() } as unknown as AppContext["usage"],
  };
  const app = createApp(ctx, loadConfig({ SOMUN_TOKEN: "t" }));
  let received: { error?: string; errorCode?: string } = {};
  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      // 예전 서버: errorCode를 모르고, 받은 error를 그대로 저장한다.
      if (oldServer && request.url.endsWith("/complete")) {
        received = (await request.json()) as typeof received;
        return Response.json({ applied: false });
      }
      return app.fetch(request);
    },
    overrideGlobalObjects: false,
  });
  try {
    if (script !== null) {
      writeFileSync(join(bin, cli), `#!/bin/sh\ncat >/dev/null\n${script}\n`);
      chmodSync(join(bin, cli), 0o700);
    }
    if (!server.listening) await new Promise<void>((done) => server.once("listening", done));
    db.insert(schema.settings)
      .values({ ownerId: "local", data: { ...DEFAULT_SETTINGS, llm: { provider: "local-agent", model: "" } }, updatedAt: 1 })
      .run();
    const { id } = db
      .insert(schema.candidates)
      .values({
        ownerId: "local",
        repo: "a/b",
        title: "Fix",
        type: "release",
        key: "k",
        evidence: { repo: "a/b", repoUrl: "https://github.com/a/b" },
        createdAt: 1,
        updatedAt: 1,
      })
      .returning()
      .get();
    enqueueJob(ctx, "local", "digest", id, undefined, undefined, {
      system: "s",
      user: "u",
      schema: { type: "object" },
      schemaName: "digest",
    });
    // PATH에는 가짜 CLI와 node만 둔다. 이 컴퓨터의 진짜 CLI나 로그인은 쓰지 않는다.
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/agent-worker.ts", "--cli", cli, "--once"], {
      env: {
        PATH: [bin, "/usr/bin", "/bin"].join(delimiter),
        HOME: bin,
        SOMUN_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        SOMUN_TOKEN: "t",
      },
    });
    let log = "";
    child.stdout.on("data", (d) => (log += d));
    child.stderr.on("data", (d) => (log += d));
    await new Promise((done) => child.on("close", done));
    const headers = { Authorization: "Bearer t", "Content-Type": "application/json" };
    const read = async (locale: "ko" | "en") => {
      await app.request("/api/settings", { method: "PATCH", headers, body: JSON.stringify({ ui: { locale } }) });
      return ((await (await app.request("/api/jobs/status", { headers })).json()) as JobProgress[])[0];
    };
    return { log, received, shown: { ko: await read("ko"), en: await read("en") }, stored: db.select().from(schema.llmJobs).get()!.error };
  } finally {
    await new Promise((done) => server.close(done));
    db.$client.close();
    rmSync(bin, { recursive: true, force: true });
  }
}
function screens(job: JobProgress): string[] {
  jobs.data = [job];
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  const read = (node: ReturnType<typeof createElement>) => {
    const view = render(createElement(MemoryRouter, null, node));
    const text = document.body.textContent ?? "";
    view.unmount();
    return text;
  };
  return [
    read(createElement(GenerationStatus, { onChange: () => {} })),
    read(
      createElement(WorkStatusPanel, {
        state: { open: true, setOpen: () => {}, jobs, availability: { data: undefined, error: null, reload: () => {} } },
        candidates: [],
      } as never),
    ),
  ];
}

const RAW = "/Users/alice/.secret/app.js";
const claudeError = (result: string) =>
  `echo '${JSON.stringify({ type: "result", is_error: true, result, usage: { input_tokens: 429 }, padding: "x".repeat(700) })}'; exit 1`;
const TEXT = {
  missing: [
    "워커를 실행한 컴퓨터에서 에이전트 CLI를 찾지 못했습니다. CLI를 설치하고 워커를 다시 실행한 뒤 다시 시도해 주세요.",
    "The agent CLI was not found on the computer running the worker. Install it, restart the worker, then try again.",
  ],
  login: [
    "워커가 쓰는 에이전트 CLI에 로그인되어 있지 않습니다. 워커를 실행한 컴퓨터에서 CLI에 로그인한 뒤 다시 시도해 주세요.",
    "The agent CLI used by the worker is not signed in. Sign in to it on the computer running the worker, then try again.",
  ],
  limit: [
    "에이전트 CLI의 사용 한도에 도달했습니다. 한도가 풀린 뒤 다시 시도하거나 설정에서 다른 모델을 선택해 주세요.",
    "The agent CLI reached its usage limit. Try again after the limit resets, or choose another model in settings.",
  ],
  output: [
    "모델의 답이 비었거나 형식이 맞지 않아 쓰지 못했습니다. 다시 시도하고, 계속되면 설정에서 다른 모델을 선택해 주세요.",
    "The model's answer was empty or malformed, so it could not be used. Try again, and if it keeps happening, choose another model in settings.",
  ],
  model: [
    "에이전트 CLI에서 지정한 모델을 쓸 수 없습니다. 워커를 실행할 때 넘긴 모델 이름이나 CLI의 모델 설정을 확인해 주세요.",
    "The agent CLI cannot use the selected model. Check the model name passed to the worker or the model setting in the CLI.",
  ],
  offline: [
    "로컬 워커가 네트워크에 연결하지 못했습니다. 워커를 실행한 컴퓨터의 인터넷 연결을 확인한 뒤 다시 시도해 주세요.",
    "The local worker could not connect to the network. Check the internet connection on the computer running it, then try again.",
  ],
  other: [
    "로컬 워커가 작업을 끝내지 못했습니다. 자세한 이유는 워커를 실행한 터미널에서 확인한 뒤 다시 시도해 주세요.",
    "The local worker could not finish the job. Check the terminal running the worker for the reason, then try again.",
  ],
} as const;
const LEAK = /\/Users\/|\.secret|ENOENT|exited|spawn|JSON not found|is_error/;

it.each([
  ["a CLI that is not installed", "claude", null, "spawn claude ENOENT", TEXT.missing],
  ["a signed-out CLI", "claude", claudeError("Not logged in · Please run /login"), "claude exited 1", TEXT.login],
  ["a crash that prints a path", "claude", `echo "Error: Cannot find module '${RAW}'" >&2; exit 1`, RAW, TEXT.other],
  ["prose instead of JSON", "claude", `echo '{"result":"Sorry, no."}'`, "JSON not found", TEXT.output],
  [
    "a usage limit hidden behind other output",
    "codex",
    `echo '{"type":"turn.failed","error":{"message":"You have hit your usage limit."}}'; echo "noise ${RAW}" >&2; exit 1`,
    RAW,
    TEXT.limit,
  ],
  [
    "a model Claude Code cannot use",
    "claude",
    claudeError("There is an issue with the selected model (nope). It may not exist or you may not have access to it."),
    "claude exited 1",
    TEXT.model,
  ],
  [
    "a dropped Codex connection",
    "codex",
    `echo '{"type":"error","message":"stream disconnected before completion"}'; exit 1`,
    "stream disconnected",
    TEXT.offline,
  ],
] as const)(
  "explains %s on both screens and keeps the CLI output in the worker log",
  async (_name, cli, script, raw, [ko, en]) => {
    const { log, stored, shown } = await runWorker(cli, script);
    expect(shown.ko.error).toBe(ko);
    expect(shown.en.error).toBe(en);
    expect(stored).not.toMatch(LEAK);
    for (const [text, job] of [
      [ko, shown.ko],
      [en, shown.en],
    ] as const)
      for (const screen of screens(job)) {
        expect(screen).toContain(text);
        expect(screen).not.toMatch(LEAK);
      }
    expect(log).toContain(raw);
  },
  20_000,
);

it("sends a readable sentence that a server without error codes can show as is", async () => {
  const { received } = await runWorker("claude", claudeError("Not logged in · Please run /login"), true);
  expect(received.errorCode).toBe("agent_login");
  expect(received.error).toMatch(/^로컬 워커가 작업을 끝내지 못했습니다\..+ \/ The local worker could not finish the job\./);
  expect(received.error).not.toMatch(/agent_|claude|exited/);
}, 20_000);
