/**
 * 로컬 워커(Claude Code·Codex CLI)가 실패한 이유의 분류. 워커와 서버가 같이 쓴다.
 * CLI 원문에는 명령·경로·계정 정보가 섞일 수 있어 분류한 코드만 서버로 보내고, 원문은 워커 로그에만 남긴다.
 */
export const AGENT_FAILURES = ["agent_missing", "agent_login", "agent_limit", "agent_model", "agent_timeout", "agent_offline", "bad_output", "agent_failed"] as const;
export type AgentFailure = (typeof AGENT_FAILURES)[number];

/** 코드를 모르는 예전 서버가 그대로 보여 줘도 되는 문장. 워커는 계정 언어를 모르므로 두 언어로 쓴다. */
export const AGENT_FAILED_NOTICE = "로컬 워커가 작업을 끝내지 못했습니다. 워커를 실행한 터미널에서 이유를 확인해 주세요. / The local worker could not finish the job. Check the terminal running the worker for the reason.";

/** 문장이 아니라 코드로 보이는 값(agent_login, refused 등). 다른 버전이 남긴 모르는 코드를 화면에 내지 않으려고 본다. */
export const looksLikeCode = (error: string): boolean => /^[a-z][a-z0-9_]*$/.test(error);

/** 원문을 분류한다. 이미 분류된 코드는 그대로 둔다. 모르는 원문은 agent_failed. */
export function classifyAgentError(text: string): AgentFailure {
  const known = AGENT_FAILURES.find((code) => code === text);
  if (known) return known;
  // Codex가 모르는 모델 이름에 내는 경고. 그대로 이어서 진행하므로 실패 이유가 아니다.
  const raw = text.replace(/model metadata for .{0,120}? not found/gi, "");
  if (/\bspawn \S+ (?:ENOENT|EACCES)\b/.test(raw)) return "agent_missing";
  // 숫자만으로는 보지 않는다. 출력의 토큰 수가 우연히 401·429일 수 있다.
  if (/usage limit|hit your [\w ]{0,20}limit|\brate[ _-]limit(?:ed|_error| reached| exceeded)|quota exceeded|credit balance is too low|(?:error|status)\W{0,4}429\b/i.test(raw)) return "agent_limit";
  if (/not logged in|run \/login|codex login|invalid api key|log ?out and sign in|token has expired|unauthorized|(?:error|status)\W{0,4}401\b/i.test(raw)) return "agent_login";
  // model/…, model.json은 파일 이름으로 본다.
  if (/issue with the selected model|\bmodel\b(?!\/|\.\w).{0,80}(?:does not exist|not found|not supported)/i.test(raw)) return "agent_model";
  // Codex는 연결이 끊기면 스스로 끝내지 않고 기다리므로 워커가 시간 초과로 끝낸다.
  if (/waiting for network \(/i.test(raw)) return "agent_offline";
  // 시간 초과는 워커가 강제로 끝내므로 종료 코드가 없다.
  if (/^\w+ exited null\b/.test(raw)) return "agent_timeout";
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|unable to connect to api \(|reach the api server|connect through your proxy|failed to lookup address|error sending request|stream disconnected|connection error/i.test(raw)) return "agent_offline";
  if (/^JSON not found|^Unexpected (?:token|end of JSON|non-whitespace)|\bin JSON at position\b|is not valid JSON/.test(raw)) return "bad_output";
  return "agent_failed";
}

/** 실패한 CLI의 표준 출력에서 오류 문구만 뽑는다(Claude: is_error인 result, Codex: error·turn.failed). 모델이 쓴 글은 넣지 않는다. 오류 뒤에 다른 진행이 이어졌으면 회복한 것이라 뺀다. */
export function agentErrorText(stdout: string): string {
  let said: unknown[] = [];
  for (const line of stdout.split("\n")) {
    try {
      const e = JSON.parse(line) as { type?: string; is_error?: boolean; result?: unknown; message?: unknown; error?: { message?: unknown } } | null;
      if (e?.is_error) said.push(e.result);
      else if (e?.type === "error") said.push(e.message);
      else if (e?.type === "turn.failed") said.push(e.error?.message);
      else said = [];
    } catch { /* JSON이 아닌 줄 */ }
  }
  return said.filter((text): text is string => typeof text === "string").join("\n");
}

/** 예전 서버가 원문 그대로 저장한 워커 오류인가. 서버가 만든 문장과 섞여 있어 워커가 내던 모양만 본다. */
export const isRawAgentError = (error: string): boolean =>
  /^(?:claude|codex) exited |^spawn |^unknown cli |^Pinned source |^fetch failed$|^terminated$|^HTTP \d+ \/|\bJSON\b|^Cannot (?:read|destructure)|is not (?:a function|iterable|defined)/.test(error);
