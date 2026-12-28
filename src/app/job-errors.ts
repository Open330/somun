import { AGENT_FAILED_NOTICE, classifyAgentError, isRawAgentError, looksLikeCode, type AgentFailure } from "../core/agent-errors.js";
import type { Locale } from "../shared/locale.js";
import type { SharedBlock } from "../shared/types.js";
import { say } from "./i18n.js";

/** 값이 섞이지 않는 실패 이유. DB에는 코드로 남기고 읽을 때 계정 언어의 문장으로 바꾼다. */
export type JobFailure = AgentFailure | "unknown" | "missing_key" | "rejected_key" | "unreachable" | "unreachable_address" | "refused" | "not_api" | "not_api_address" | "missing_repo" | "worker_lost" | `shared_${SharedBlock | "region" | "recheck"}`;
const TEXT: Record<JobFailure, readonly [ko: string, en: string]> = {
  unknown: ["작업을 완료하지 못했습니다. 다시 시도하고, 계속되면 설정의 모델을 확인해 주세요.", "The job could not be completed. Try again, and if it keeps happening, check the model in settings."],
  missing_key: ["모델을 호출할 API 키가 등록되어 있지 않습니다. 설정에서 키를 등록하거나 로컬 워커를 선택해 주세요.", "No API key is set for the model. Add a key in settings, or choose a local worker."],
  rejected_key: ["모델 서버가 API 키를 받아들이지 않았습니다. 설정에서 키가 맞는지, 이 모델을 쓸 권한이 있는지 확인해 주세요.", "The model server did not accept the API key. Check in settings that the key is correct and has access to this model."],
  unreachable: ["모델 서버에 연결하지 못했습니다. 잠시 뒤 다시 시도하고, 계속되면 설정에서 다른 모델을 선택해 주세요.", "Could not connect to the model server. Try again later, and if it keeps happening, choose another model in settings."],
  unreachable_address: ["모델 서버에 연결하지 못했습니다. 서버가 켜져 있는지, 설정의 모델 주소(baseUrl)가 맞는지 확인한 뒤 다시 시도해 주세요.", "Could not connect to the model server. Check that it is running and that the model address (baseUrl) in settings is correct, then try again."],
  refused: ["모델이 이 글감에 대한 답을 거절했습니다. 지침을 바꾸거나 설정에서 다른 모델을 선택해 주세요.", "The model declined to answer for this candidate. Change the instructions or choose another model in settings."],
  not_api: ["모델 서버가 읽을 수 없는 응답을 보냈습니다. 잠시 뒤 다시 시도하고, 계속되면 설정에서 다른 모델을 선택해 주세요.", "The model server sent a response that could not be read. Try again later, and if it keeps happening, choose another model in settings."],
  not_api_address: ["설정의 모델 주소(baseUrl)에서 모델 API가 아닌 응답이 왔습니다. 주소가 맞는지, /v1 같은 경로가 빠지지 않았는지 확인해 주세요.", "The model address (baseUrl) in settings did not answer like a model API. Check that the address is correct and that a path such as /v1 is not missing."],
  bad_output: ["모델의 답이 비었거나 형식이 맞지 않아 쓰지 못했습니다. 다시 시도하고, 계속되면 설정에서 다른 모델을 선택해 주세요.", "The model's answer was empty or malformed, so it could not be used. Try again, and if it keeps happening, choose another model in settings."],
  missing_repo: ["저장소 정보가 빠져 분석 결과를 반영하지 못했습니다. 저장소 분석을 다시 요청해 주세요.", "The analysis was not applied because its repository information is missing. Request the repository analysis again."],
  shared_private: ["비공개 저장소의 내용은 공유 모델로 보내지 않습니다. 설정에서 본인 AI 키를 넣거나 로컬 에이전트를 고르면 만들 수 있습니다.", "Private repository content is not sent to the shared model. Add your own AI key in settings, or choose the local agent."],
  shared_unknown_repo: ["저장소가 공개인지 확인하지 못해 공유 모델로 보내지 않았습니다. 잠시 뒤 다시 시도하거나, 설정에서 본인 AI 키를 넣거나 로컬 에이전트를 골라 주세요.", "Could not confirm that the repository is public, so nothing was sent to the shared model. Try again later, or add your own AI key or choose the local agent in settings."],
  shared_europe: ["유럽 경제 지역(EEA)·영국·스위스에서는 공유 모델을 쓸 수 없습니다. 설정에서 본인 AI 키를 넣거나 로컬 에이전트를 골라 주세요.", "The shared model is not available in the EEA, the UK, or Switzerland. Add your own AI key in settings, or choose the local agent."],
  shared_unknown_region: ["접속한 국가를 확인하지 못해 공유 모델을 쓰지 않았습니다. 다시 접속해 시도하거나, 설정에서 본인 AI 키를 넣거나 로컬 에이전트를 골라 주세요.", "Your country could not be confirmed, so the shared model was not used. Reconnect and try again, or add your own AI key or choose the local agent in settings."],
  shared_region: ["공유 모델을 쓸 수 있는 접속인지 확인되지 않아 멈췄습니다. 다시 시도하면 지금 접속으로 확인합니다. 설정에서 본인 AI 키를 넣거나 로컬 에이전트를 골라도 됩니다.", "Stopped because this account's access to the shared model was not confirmed. Try again to check with your current connection, or add your own AI key or choose the local agent in settings."],
  shared_age: ["공유 모델은 만 18세 이상만 쓸 수 있습니다. 화면에서 만 18세 이상인지 한 번 확인하거나, 설정에서 본인 AI 키를 넣거나 로컬 에이전트를 골라 주세요.", "The shared model is for people aged 18 or older. Confirm your age once in Somun, or add your own AI key or choose the local agent in settings."],
  shared_recheck: ["공유 모델로 보내도 되는 내용인지 다시 확인해야 해서 멈췄습니다. 다시 시도해 주세요.", "Stopped because the content must be checked again before it is sent to the shared model. Please try again."],
  worker_lost: ["작업이 여러 번 도중에 끊겨 중단했습니다. 로컬 워커를 쓴다면 켜져 있는지 확인한 뒤 다시 시도해 주세요.", "The job was interrupted several times, so it stopped. If you use a local worker, check that it is running, then try again."],
  agent_missing: ["워커를 실행한 컴퓨터에서 에이전트 CLI를 찾지 못했습니다. CLI를 설치하고 워커를 다시 실행한 뒤 다시 시도해 주세요.", "The agent CLI was not found on the computer running the worker. Install it, restart the worker, then try again."],
  agent_login: ["워커가 쓰는 에이전트 CLI에 로그인되어 있지 않습니다. 워커를 실행한 컴퓨터에서 CLI에 로그인한 뒤 다시 시도해 주세요.", "The agent CLI used by the worker is not signed in. Sign in to it on the computer running the worker, then try again."],
  agent_limit: ["에이전트 CLI의 사용 한도에 도달했습니다. 한도가 풀린 뒤 다시 시도하거나 설정에서 다른 모델을 선택해 주세요.", "The agent CLI reached its usage limit. Try again after the limit resets, or choose another model in settings."],
  agent_model: ["에이전트 CLI에서 지정한 모델을 쓸 수 없습니다. 워커를 실행할 때 넘긴 모델 이름이나 CLI의 모델 설정을 확인해 주세요.", "The agent CLI cannot use the selected model. Check the model name passed to the worker or the model setting in the CLI."],
  agent_timeout: ["에이전트 CLI가 제한 시간(5분) 안에 끝나지 않았거나 도중에 종료되었습니다. 다시 시도해 주세요.", "The agent CLI did not finish within 5 minutes or was stopped. Please try again."],
  agent_offline: ["로컬 워커가 네트워크에 연결하지 못했습니다. 워커를 실행한 컴퓨터의 인터넷 연결을 확인한 뒤 다시 시도해 주세요.", "The local worker could not connect to the network. Check the internet connection on the computer running it, then try again."],
  agent_failed: ["로컬 워커가 작업을 끝내지 못했습니다. 자세한 이유는 워커를 실행한 터미널에서 확인한 뒤 다시 시도해 주세요.", "The local worker could not finish the job. Check the terminal running the worker for the reason, then try again."],
};
export const failureText = (code: JobFailure, locale: Locale): string => say(locale, ...TEXT[code]);
/** 예전 버전이 저장한 내부 문구와, 코드를 모르는 예전 서버가 그대로 저장한 두 언어 안내. */
const OLD: Record<string, JobFailure> = { "invalid job result": "bad_output", "no result": "bad_output", "invalid job metadata": "missing_repo", "worker lease expired; attempt limit reached": "worker_lost", [AGENT_FAILED_NOTICE]: "agent_failed" };

/** 저장된 실패 이유를 사용자에게 보일 문장으로. 값이 섞인 문장(HTTP 상태 등)은 만들 때의 언어 그대로다. */
export function shownError(error: string | null, executor: string, locale: () => Locale): string | undefined {
  if (error === null) return undefined;
  const code = Object.hasOwn(TEXT, error) ? error as JobFailure : Object.hasOwn(OLD, error) ? OLD[error]
    : executor === "local" && isRawAgentError(error) ? classifyAgentError(error)
    // 더 새 버전이 남긴 코드(서버를 되돌린 경우 등).
    : looksLikeCode(error) ? executor === "local" ? "agent_failed" : "unknown" : undefined;
  return code ? say(locale(), ...TEXT[code]) : error;
}

