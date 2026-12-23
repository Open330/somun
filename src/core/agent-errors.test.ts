import { expect, it } from "vitest";
import { AGENT_FAILED_NOTICE, classifyAgentError, looksLikeCode } from "./agent-errors.js";

it.each([
  ["claude exited 1: \nThere is an issue with the selected model (nope). It may not exist or you may not have access to it.", "agent_model"],
  ["codex exited 1: \nThe 'nope' model is not supported when using Codex with a ChatGPT account.", "agent_model"],
  ["codex exited 1: \nThe model `nope` does not exist or you do not have access to it.", "agent_model"],
  ["claude exited 1: \nAPI Error: Connection error.", "agent_offline"],
  ["codex exited 1: \nstream disconnected before completion: error sending request", "agent_offline"],
  ["claude exited 1: getaddrinfo ENOTFOUND api.example.com", "agent_offline"],
  ["claude exited 1: connect ECONNREFUSED 127.0.0.1:443", "agent_offline"],
  ["fetch failed", "agent_offline"],
  ["claude exited 1: \nAPI Error: Unable to connect to API (ConnectionRefused)", "agent_offline"],
  ["claude exited 1: \nAPI Error: Unable to connect to API (FailedToOpenSocket)", "agent_offline"],
  ["claude exited 1: getaddrinfo EAI_AGAIN api.example.com", "agent_offline"],
  ["claude exited 1: connect ENETUNREACH 192.0.2.1:443", "agent_offline"],
  ["claude exited 1: connect EHOSTUNREACH 192.0.2.1:443", "agent_offline"],
  ["codex exited 1: \nfailed to lookup address information: nodename nor servname provided", "agent_offline"],
  ["codex exited 1: \nerror sending request for url (https://api.example.com/)", "agent_offline"],
  ["codex exited 1: Model metadata for `nope` not found. Defaulting to fallback metadata\nstream disconnected before completion", "agent_offline"],
  // 비슷하지만 다른 원인. 모델이나 네트워크 탓으로 돌리지 않는다.
  ["claude exited 1: Error: Cannot find module '/opt/model/index.js'", "agent_failed"],
  ["claude exited 1: model/config.toml not found", "agent_failed"],
  ["claude exited 1: config file not found", "agent_failed"],
  ["codex exited 1: \nYou have hit your usage limit for this model.", "agent_limit"],
])("classifies %j", (raw, code) => { expect(classifyAgentError(raw)).toBe(code); });

it("tells codes from sentences", () => {
  for (const code of ["agent_login", "refused", "overloaded", "http2_error"]) expect(looksLikeCode(code)).toBe(true);
  for (const text of [AGENT_FAILED_NOTICE, "Request failed", "실패", "Timeout", "request failed"]) expect(looksLikeCode(text)).toBe(false);
});
