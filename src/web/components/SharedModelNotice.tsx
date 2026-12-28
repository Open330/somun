import { useState } from "react";
import { Link } from "react-router-dom";
import type { SettingsView, SharedBlock } from "@shared/types";
import { t } from "../i18n";
import { post, refreshResources } from "../lib/api";

/** 화면이 미리 알 수 있는 이유. 공개 여부를 확인하지 못한 경우는 요청할 때 서버가 문장으로 알린다. */
export type ShownBlock = Exclude<SharedBlock, "unknown_repo">;

/** 공유 모델을 쓸 수 없는 이유 한 문장. 막힌 버튼의 설명(title)으로도 쓴다. */
export const sharedBlockReason = (block: ShownBlock): string =>
  ({
    private: t("비공개 저장소의 글감은 공유 모델로 분석하거나 초안을 쓸 수 없습니다."),
    europe: t("지금 접속한 지역(EEA·영국·스위스)에서는 공유 모델을 쓸 수 없습니다."),
    unknown_region: t("접속한 국가를 확인하지 못해 공유 모델을 쓸 수 없습니다."),
    age: t("기본으로 제공하는 공유 모델은 만 18세 이상만 쓸 수 있습니다."),
  })[block];

/** 만 18세 이상인지 한 번 확인받는다. 저장되면 화면이 바로 다시 읽어 이 안내가 사라진다. */
function ConfirmAdult() {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const confirm = async () => {
    setState("busy");
    try {
      await post<SettingsView>("/shared-model/adult", { confirmed: true });
      refreshResources();
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <>
      {state === "failed" && <span role="alert">{t("저장하지 못했습니다. 다시 시도해 주세요.")}</span>}
      <button className="sm" disabled={state === "busy"} onClick={() => void confirm()}>
        {t("만 18세 이상입니다")}
      </button>
    </>
  );
}

/** 공유 모델이 막힌 이유와 대신 쓸 방법. 본인 키와 로컬 에이전트는 같은 설정 칸에서 고른다. */
export function SharedModelNotice({ block, onLeave }: { block?: ShownBlock; onLeave?: () => void }) {
  if (!block) return null;
  return (
    <div className="inline-notice" role="status">
      <span>
        {sharedBlockReason(block)}{" "}
        {block === "age"
          ? t(
              "한 번만 확인하며 생년월일은 받지 않습니다. 본인 AI 키나 로컬 에이전트는 확인 없이 쓸 수 있고, 각 회사 약관의 나이 기준을 따릅니다.",
            )
          : t("본인 AI 키를 넣거나 로컬 에이전트를 고르면 쓸 수 있습니다.")}
      </span>
      {block === "age" && <ConfirmAdult />}
      <Link to="/settings?tab=model" onClick={onLeave}>
        {t("본인 AI 키 넣기")}
      </Link>
    </div>
  );
}
