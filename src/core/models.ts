import type { LlmProvider } from "../shared/types.js";

/** 프로바이더별 기본 모델. 서버(모델 선택)와 화면(설정 안내·대체 모델 표시)이 같이 쓴다. */
export const DEFAULT_MODEL: Record<Exclude<LlmProvider, "local-agent">, string> = {
  gemini: "gemini-3.5-flash-lite",
  openai: "gpt-5",
  anthropic: "claude-opus-5",
};
/** Gemini uses the same fixed model for analysis and writing. */
export const DEFAULT_DRAFT_MODEL: Partial<Record<LlmProvider, string>> = { gemini: DEFAULT_MODEL.gemini };

export const OPENAI_BASE = "https://api.openai.com/v1";
type KeyTarget = { provider: LlmProvider; baseUrl?: string };
const keyAddress = (llm: KeyTarget) => (llm.provider === "openai" ? llm.baseUrl?.trim().replace(/\/+$/, "") || OPENAI_BASE : "");
/** 저장된 키를 그대로 써도 되는가. 키는 받은 곳의 것이라 공급자나 주소가 바뀌면 보내지 않는다. */
export const sameKeyTarget = (a: KeyTarget, b: KeyTarget): boolean => a.provider === b.provider && keyAddress(a) === keyAddress(b);
