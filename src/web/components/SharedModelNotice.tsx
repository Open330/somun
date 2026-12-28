import { Link } from "react-router-dom";
import type { SharedBlock } from "@shared/types";
import { t } from "../i18n";

/** 화면이 미리 알 수 있는 이유. 공개 여부를 확인하지 못한 경우는 요청할 때 서버가 문장으로 알린다. */
export type ShownBlock = Exclude<SharedBlock, "unknown_repo">;

/** 공유 모델을 쓸 수 없는 이유 한 문장. 막힌 버튼의 설명(title)으로도 쓴다. */
export const sharedBlockReason = (block: ShownBlock): string =>
  ({
    private: t("비공개 저장소의 글감은 공유 모델로 분석하거나 초안을 쓸 수 없습니다."),
    europe: t("지금 접속한 지역(EEA·영국·스위스)에서는 공유 모델을 쓸 수 없습니다."),
    unknown_region: t("접속한 국가를 확인하지 못해 공유 모델을 쓸 수 없습니다."),
  })[block];

/** 공유 모델이 막힌 이유와 대신 쓸 방법. 본인 키와 로컬 에이전트는 같은 설정 칸에서 고른다. */
export function SharedModelNotice({ block, onLeave }: { block?: ShownBlock; onLeave?: () => void }) {
  if (!block) return null;
  return (
    <div className="inline-notice" role="status">
      <span>
        {sharedBlockReason(block)} {t("본인 AI 키를 넣거나 로컬 에이전트를 고르면 쓸 수 있습니다.")}
      </span>
      <Link to="/settings?tab=model" onClick={onLeave}>
        {t("본인 AI 키 넣기")}
      </Link>
    </div>
  );
}
