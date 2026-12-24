import { t } from "../i18n";
import { ApiError } from "./api";

/** POST /collect 응답. 읽지 못한 저장소·피드는 오류 응답이 아니라 -1이나 error로 온다. */
export type CollectResponse = Record<string, Record<string, number> | { error: string }> | { pending: true };

/** 뒤에서 계속 도는 중이면 null, 아니면 실패가 있었는지와 새 변경 수. */
export function collectOutcome(result: CollectResponse): { failed: boolean; count: number } | null {
  if ("pending" in result) return null;
  const values = Object.values(result).flatMap((r) => Object.values(r) as (number | string)[]);
  return {
    failed: values.some((v) => typeof v === "string" || v < 0),
    count: values.reduce<number>((n, v) => n + (typeof v === "number" && v > 0 ? v : 0), 0),
  };
}

export const collectStarted = () =>
  t("확인을 시작했습니다. 저장소가 많아 몇 분 걸릴 수 있습니다. 끝나면 새 글감이 목록에 자동으로 나타납니다.");

export const collectError = (err: unknown) =>
  err instanceof ApiError && err.status === 0
    ? t("수집 서버의 응답을 받지 못했습니다. 요청이 이미 접수됐을 수 있으니 잠시 후 글감 목록과 연결 상태를 확인해 주세요.")
    : `${t("변경을 가져오지 못했습니다.")} ${(err as Error).message}`;
