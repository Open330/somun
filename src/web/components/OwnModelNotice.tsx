import { OWN_WRITER_CALLS } from "@core/own-writer";
import { t } from "../i18n";

/** 본인 Claude로 글을 쓴다는 것과 사용량이 본인 몫임을 알린다. 호출 상한은 서버가 지키는 수와 같은 값을 보여 준다. */
export function OwnModelNotice({ provider }: { provider: "anthropic" | "local-agent" }) {
  return (
    <p className="small muted" data-own-model>
      {provider === "anthropic"
        ? t(
            "초안은 연결한 본인 Claude 모델로 씁니다. 한국어 X·Threads·Show GN 글은 쓴 뒤 저장소 자료와 대조해 고치므로 글을 한 번 쓸 때 최대 {n}번 호출합니다. 사용량과 요금은 본인 Anthropic 계정에 붙습니다.",
            { n: OWN_WRITER_CALLS.server },
          )
        : t("초안은 내 컴퓨터의 Claude Code로 씁니다. 글을 한 번 쓸 때 최대 {n}번 실행하고, 사용량은 본인 Claude 계정에 붙습니다.", {
            n: OWN_WRITER_CALLS.local,
          })}
    </p>
  );
}
