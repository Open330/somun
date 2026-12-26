import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ErrorState, Skeleton } from "../components/ui";
import { post, useResource } from "../lib/api";
import { t } from "../i18n";
import { tr } from "../i18n/rich";

/** GitHub에서 돌아왔지만 등록하지 못한 이유(server/routes/github-app). */
const RETURNED: Record<string, string> = {
  expired: "등록 요청이 만료되었거나 이미 사용되었습니다. 아래에서 다시 시작해 주세요.",
  github: "GitHub에서 앱 정보를 받지 못했습니다. GitHub에 앱이 이미 만들어졌다면 그 앱을 지운 뒤 다시 시작해 주세요.",
  exists: "이 서버에는 이미 GitHub App이 등록되어 있습니다.",
};
type AppStatus = { configured: boolean; slug?: string; canConfigure: boolean; setupBlock?: "anonymous" | "no-admin" | "not-admin" };

/** 등록할 수 없는 이유와 다음에 할 일. */
function Blocked({ reason }: { reason: AppStatus["setupBlock"] }) {
  const { data: me } = useResource<{ ownerId: string }>("/me", []);
  if (reason === "anonymous")
    return (
      <p>
        {tr(
          "로그인 없이 쓰는 서버에서는 GitHub App을 등록할 수 없습니다. 서버 설정에서 {anonymous}를 지우고 {token}과 {admin}를 넣은 뒤 다시 시작해 주세요. 지금까지 모은 글감은 그대로 남습니다.",
          {
            anonymous: <code>SOMUN_ALLOW_ANONYMOUS=true</code>,
            token: <code>SOMUN_TOKEN</code>,
            admin: <code>SOMUN_ADMIN_OWNER_ID=local</code>,
          },
        )}
      </p>
    );
  if (reason === "no-admin")
    return (
      <p>
        {tr("이 서버에 아직 운영자가 정해지지 않았습니다. 직접 설치한 서버라면 {admin}를 설정하고 다시 시작해 주세요.", {
          admin: <code>SOMUN_ADMIN_OWNER_ID={me?.ownerId ?? "…"}</code>,
        })}
      </p>
    );
  return <p>{t("서버 운영자로 지정된 계정으로 로그인해 주세요.")}</p>;
}

/** 서버 운영자만 시작할 수 있는 일회용 매니페스트 등록 흐름. */
export default function SetupGithubApp() {
  const { data: app, error: loadError, reload } = useResource<AppStatus>("/github/app", []);
  const [params] = useSearchParams();
  const returned = RETURNED[params.get("error") ?? ""];
  const [organization, setOrganization] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!app) return loadError ? <ErrorState message={loadError} onRetry={reload} /> : <Skeleton rows={2} />;
  if (app.configured)
    return (
      <div className="card setup-card">
        <h3>{t("GitHub App 준비됨")}</h3>
        <p className="small muted">
          slug <code>{app.slug}</code>. {t('연결 관리에서 "GitHub 연결하기"를 눌러 읽을 저장소를 허용하세요.')}
        </p>
        <Link to="/connectors">{t("연결 관리로 가기")}</Link>
      </div>
    );
  if (!app.canConfigure)
    return (
      <div className="card">
        <h3>{t("운영자 권한이 필요합니다")}</h3>
        <Blocked reason={app.setupBlock} />
        <Link to="/connectors">{t("연결 관리로 돌아가기")}</Link>
      </div>
    );
  return (
    <div className="card stack setup-card">
      <h3>{t("이 서버의 GitHub App 만들기")}</h3>
      <p className="small muted">{t("GitHub에서 앱을 만들면 이 서버에 연결됩니다. 조직 소유로 만들려면 조직 이름을 입력하세요.")}</p>
      <p className="small muted">
        {t("앱 이름은 GitHub 전체에서 하나뿐이어야 합니다. 이미 쓰인 이름이라고 나오면 GitHub 화면에서 바꿔 주세요.")}
      </p>
      {returned && !error && <p role="alert">{t(returned)}</p>}
      <form
        method="post"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          setBusy(true);
          setError(null);
          try {
            const setup = await post<{ manifest: Record<string, unknown>; createUrl: string }>("/github/app/setup");
            const url = new URL(setup.createUrl);
            if (organization.trim()) url.pathname = `/organizations/${encodeURIComponent(organization.trim())}/settings/apps/new`;
            form.action = url.toString();
            (form.elements.namedItem("manifest") as HTMLInputElement).value = JSON.stringify(setup.manifest);
            form.submit();
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <input type="hidden" name="manifest" />
        <div className="row">
          <input
            placeholder={t("조직 이름 (개인 계정이면 비움)")}
            value={organization}
            onChange={(event) => setOrganization(event.target.value)}
            pattern="[A-Za-z0-9-]+"
          />
          <button className="primary" type="submit" disabled={busy}>
            {busy ? t("준비 중…") : t("GitHub에서 만들기")}
          </button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
