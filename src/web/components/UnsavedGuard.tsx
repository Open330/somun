import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useBlocker } from "react-router-dom";
import { t } from "../i18n";
import { setUnsaved } from "../lib/unsaved";

/**
 * 저장하지 않은 입력이 있으면 다른 화면·새로고침·언어 바꾸기 전에 묻는다. 돌려준 알림을 화면에 넣어 쓴다.
 * 같은 화면 안의 이동(탭)은 입력이 남으므로 막지 않는다. 주소의 ?만 바뀌어도 입력이 사라지는 화면은 anyMove를 켠다.
 * 라우터는 이동을 막는 곳을 하나만 쓰므로, 한 화면에 입력이 여럿이면 화면에서 모아 한 번만 부른다.
 */
export function useUnsavedGuard(dirty: boolean, anyMove = false): ReactNode {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => dirty && (anyMove || currentLocation.pathname !== nextLocation.pathname),
  );
  // 이탈 보호를 화면의 미저장 상태와 같은 커밋에서 갱신한다. 저장 직후 남은 리스너가 이동을 막지 않게 한다.
  useLayoutEffect(() => {
    setUnsaved(dirty);
    const beforeLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    if (dirty) window.addEventListener("beforeunload", beforeLeave);
    return () => {
      setUnsaved(false);
      window.removeEventListener("beforeunload", beforeLeave);
    };
  }, [dirty]);
  // 막을 때마다 초점을 옮긴다. 뒤로 가기를 막으면 브라우저가 스크롤을 되돌리므로, 물음은 스크롤과 상관없이 위에 붙어 보인다(.leave-notice).
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => stay.current?.focus(), [blocker.location]);
  // 묻는 사이 저장이 끝났으면 물음을 거둔다.
  useEffect(() => {
    if (!dirty && blocker.state === "blocked") blocker.reset();
  }, [dirty, blocker]);
  if (!dirty || blocker.state !== "blocked") return null;
  return (
    <div className="inline-notice leave-notice" role="alert">
      <p>{t("저장하지 않은 수정 내용이 있습니다. 내용을 버리고 이동할까요?")}</p>
      <button ref={stay} onClick={() => blocker.reset()}>
        {t("계속 수정")}
      </button>
      <button onClick={() => blocker.proceed()}>{t("수정 내용 버리고 이동")}</button>
    </div>
  );
}
