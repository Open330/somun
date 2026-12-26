import { useState } from "react";
import { Lockup } from "../components/Mark";
import { t } from "../i18n";
import { startSession, type SessionStart } from "../lib/api";

const FAILED: Record<Exclude<SessionStart, "ok">, string> = {
  "wrong-token": "토큰이 맞지 않습니다.",
  "wrong-origin":
    "서버가 이 주소를 자기 주소로 알지 못해 로그인을 막았습니다. 리버스 프록시가 원래 Host를 넘기게 하거나, SOMUN_PUBLIC_URL에 공개 주소를 적고 서버를 다시 시작해 주세요.",
  refused: "서버 앞의 방화벽이나 프록시가 로그인 요청을 막았습니다. 접근 제한 설정을 확인해 주세요.",
  "no-cookie":
    "토큰은 맞지만 브라우저가 로그인 쿠키를 저장하지 않았습니다. https 주소로 접속했는지, 쿠키를 막아 두지 않았는지 확인해 주세요.",
  unavailable: "서버가 제대로 응답하지 않아 로그인을 마치지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
};

/** SOMUN_TOKEN 모드 로그인. 토큰은 한 번만 보내고, 서버가 준 HttpOnly 세션 쿠키로 인증한다(브라우저 저장소에 토큰을 두지 않는다). */
export default function TokenLogin({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="main">
      <div className="mb-12">
        <Lockup size={36} />
      </div>
      <p className="muted">{t("소문낼 줄 모르는 개발자를 위한 PR 도우미. 접근 토큰을 넣으면 시작합니다.")}</p>
      <form
        className="row"
        onSubmit={async (ev) => {
          ev.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(null);
          const result = await startSession(token);
          setBusy(false);
          if (result === "ok") onDone();
          else setError(t(FAILED[result]));
        }}
      >
        <input
          type="password"
          placeholder="SOMUN_TOKEN"
          aria-label={t("접근 토큰")}
          value={token}
          onChange={(ev) => setToken(ev.target.value)}
          autoFocus
        />
        <button className="primary" disabled={!token.trim() || busy}>
          {busy ? t("확인 중…") : t("들어가기")}
        </button>
      </form>
      {error && (
        <p className="small error-text" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
