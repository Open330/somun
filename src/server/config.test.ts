import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { expect, it } from "vitest";
import { loadConfig } from "./config.js";

const example = () => parseEnv(readFileSync(new URL("../../.env.example", import.meta.url), "utf8")) as NodeJS.ProcessEnv;

it("starts from an unedited copy of .env.example, without pretending a model key is set", () => {
  const config = loadConfig(example());
  expect(config.anonymous).toBe(true);
  expect(config.GEMINI_API_KEYS).toBeUndefined();
  expect(config.SOMUN_SECRET_KEY).toBeUndefined();
});

it("reads the key format the guide shows, quoted for the .env file", () => {
  const { GEMINI_API_KEYS } = parseEnv(`GEMINI_API_KEYS='{"free-1":"my key"}'`);
  expect(JSON.parse(loadConfig({ ...example(), GEMINI_API_KEYS }).GEMINI_API_KEYS!)).toEqual({ "free-1": "my key" });
});

it("treats a blank value as unset and still refuses a wrong one", () => {
  expect(loadConfig({ SOMUN_TOKEN: "t", PORT: "", CRON: " ", AUTH_JWKS_URL: "" })).toMatchObject({ PORT: 8790, CRON: "0 0 * * *" });
  expect(() => loadConfig({ SOMUN_TOKEN: "", SOMUN_ALLOW_ANONYMOUS: "" })).toThrow("인증 방식");
  expect(() => loadConfig({ SOMUN_TOKEN: "t", SOMUN_SECRET_KEY: "short" })).toThrow();
  expect(() => loadConfig({ SOMUN_TOKEN: "t", SOMUN_VIDEO_URL: "nope" })).toThrow();
});
