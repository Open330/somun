import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { ConnectorsView, Source } from "@shared/types";
import { blogAddress } from "@shared/blog";
import { ErrorState, mustHide, Skeleton, StaleNotice, relTime, useLateNotice, useShowNotice } from "../components/ui";
import { del, post, useResource } from "../lib/api";
import { collectError, collectOutcome, collectStarted, type CollectResponse } from "../lib/collect";
import { t } from "../i18n";
import { tr } from "../i18n/rich";
import { sourceErrors } from "@shared/source-error";
import { dateLocale } from "../i18n";

function SourceFailure({
  error,
  blog,
  canInstall,
  onInstall,
}: {
  error: string;
  blog: boolean;
  canInstall: boolean;
  onInstall: () => void;
}) {
  const issues = sourceErrors(error);
  const retryAt = issues.find((issue) => issue.retryAt)?.retryAt;
  const retry = retryAt ? new Date(retryAt) : undefined;
  return (
    <div className="small source-error" role="status">
      {issues.map((issue) => (
        <p key={issue.kind}>
          {issue.kind === "auth"
            ? t("GitHub 인증이 필요합니다. GitHub App을 연결하거나 운영자에게 서버 토큰 설정을 요청해 주세요.")
            : issue.kind === "access"
              ? t("찾을 수 없거나 접근 권한이 없습니다: {detail}. 이름과 GitHub App의 읽기 권한을 확인해 주세요.", {
                  detail: issue.detail ?? "GitHub",
                })
              : issue.kind === "permission"
                ? t(
                    "읽기 권한이 없어 일부를 읽지 못했습니다: {detail}. GitHub App 또는 토큰에 Pull requests·Contents 읽기 권한을 주세요.",
                    {
                      detail: issue.detail ?? "",
                    },
                  )
                : issue.kind === "partial"
                  ? t("수집하지 못한 저장소가 있습니다: {detail}. 잠시 후 다시 수집해 주세요.", { detail: issue.detail ?? "" })
                  : issue.kind === "skipped"
                    ? t(
                        "공개 저장소만 읽을 수 있어 비공개 저장소를 건너뛰었습니다: {detail}. 비공개 저장소는 GitHub App으로 연결해 주세요.",
                        {
                          detail: issue.detail ?? "",
                        },
                      )
                    : issue.kind === "invalid"
                      ? t("GitHub 저장소 주소 형식을 확인해 주세요. 연결을 해제한 뒤 올바른 소유자/저장소로 다시 연결할 수 있습니다.")
                      : issue.kind === "rate"
                        ? t("GitHub 요청 한도에 도달했습니다. 잠시 후 다시 수집해 주세요.")
                        : blog
                          ? t(
                              "블로그 글 목록을 읽지 못했습니다. 블로그가 열리는지 확인한 뒤 다시 가져와 주세요. 주소가 바뀌었다면 연결을 해제하고 새 주소로 연결해 주세요.",
                            )
                          : t("최근 수집에 실패했습니다. 주소와 접근 권한을 확인한 뒤 다시 수집해 주세요.")}
        </p>
      ))}
      {retry && Number.isFinite(retry.getTime()) && (
        <p>{t("{time} 이후 다시 시도할 수 있습니다.", { time: retry.toLocaleString(dateLocale()) })}</p>
      )}
      {issues.some((issue) => issue.kind === "auth") && canInstall && (
        <button className="sm" onClick={onInstall}>
          {t("GitHub 연결하기 →")}
        </button>
      )}
      <Link to="/">{t("글감 가져오러 가기 →")}</Link>
    </div>
  );
}

export default function Connectors() {
  const { data: view, error, status, reload } = useResource<ConnectorsView>("/connectors", ["sources", "candidates"]);
  const { data: sources, error: sourceError, status: sourceStatus, reload: reloadSources } = useResource<Source[]>("/sources", ["sources"]);
  const { data: app } = useResource<{ configured: boolean; installUrl?: string; canConfigure?: boolean; setupBlock?: string }>(
    "/github/app",
    [],
  );
  const [params, setParams] = useSearchParams();
  // GitHub App 등록을 마치고 돌아온 자리. 새로고침해도 다시 알리지 않게 주소에서 지운다.
  const [appCreated] = useState(params.get("app") === "created");
  useEffect(() => {
    if (params.has("app")) setParams({}, { replace: true });
  }, [params, setParams]);
  // 설치는 이 계정이 발급받은 1회용 state를 단 링크로 시작한다. 콜백에서 이 계정의 설치인지 확인하는 데 쓴다.
  const startInstall = async () => {
    try {
      const { url } = await post<{ url: string }>("/github/install-link");
      // 기다리는 사이 다른 화면으로 떠났으면 끌고 가지 않는다.
      if (!late(t("GitHub 연결 페이지로 이동하지 않았습니다. 계속하려면 연결 관리에서 다시 눌러 주세요."))) window.location.assign(url);
    } catch (err) {
      setNotice({ text: `${t("연결을 변경하지 못했습니다.")} ${(err as Error).message}`, error: true });
    }
  };
  const [targets, setTargets] = useState("");
  const [feed, setFeed] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  // here: 누른 자리에서 결과가 보이는 성공. 맨 위 안내로 화면을 옮기지 않는다.
  const [notice, showNotice] = useState<{ text: string; error?: boolean; here?: boolean } | null>(null);
  const noticeBox = useShowNotice(notice?.here ? null : notice);
  const late = useLateNotice(t("연결 관리"));
  const setNotice = (next: typeof notice) => {
    if (!next || !late(next.text)) showNotice(next);
  };
  const refresh = () => {
    reload();
    reloadSources();
  };
  async function run(key: string, action: () => Promise<unknown>, message: string) {
    setBusy(key);
    setNotice(null);
    try {
      await action();
      refresh();
      setNotice({ text: message, here: true });
    } catch (err) {
      setNotice({ text: `${t("연결을 변경하지 못했습니다.")} ${(err as Error).message}`, error: true });
    } finally {
      setBusy(null);
    }
  }
  async function collect(key: string, only: { sourceId: number; repo?: string }, done: string) {
    setBusy(key);
    setNotice(null);
    try {
      const outcome = collectOutcome(await post<CollectResponse>("/collect", only));
      if (!outcome) setNotice({ text: collectStarted() });
      else if (outcome.failed)
        setNotice({ text: t("가져오지 못한 변경이 있습니다. 아래 소스의 안내를 확인한 뒤 다시 시도해 주세요."), error: true });
      else setNotice({ text: outcome.count ? done : t("확인을 마쳤습니다. 새로 가져올 변경은 없습니다.") });
      refresh();
    } catch (err) {
      setNotice({ text: collectError(err), error: true });
    } finally {
      setBusy(null);
    }
  }
  if (mustHide({ data: view, error, status }) || mustHide({ data: sources, error: sourceError, status: sourceStatus }))
    return <ErrorState title={t("연결 정보를 불러오지 못했습니다")} message={error ?? sourceError!} onRetry={refresh} />;
  if (!view || !sources) return <Skeleton rows={3} />;
  const linked = sources.filter((s) => ["github", "blog"].includes(s.kind));
  return (
    <>
      {(error || sourceError) && <StaleNotice onRetry={refresh} />}
      <header className="page-head workspace-head">
        <div>
          <h1>{t("연결 관리")}</h1>
          <p className="lede">{t("저장소나 블로그 하나부터 시작하세요. 연결한 소스에서 변경을 모읍니다.")}</p>
        </div>
        {linked.some((s) => s.enabled && s.targets.length) && (
          <Link className="btn primary" to="/">
            {t("글감 가져오러 가기 →")}
          </Link>
        )}
      </header>
      {notice && (
        <div className={`inline-notice ${notice.error ? "is-error" : ""}`} role={notice.error ? "alert" : "status"} ref={noticeBox}>
          <span>{notice.text}</span>
          {!notice.error && <Link to="/">{t("글감으로 이동")} →</Link>}
        </div>
      )}
      <div className="connection-grid">
        <section className="card connection-card">
          <div className="connection-label">
            <span className="connection-symbol" aria-hidden>
              ↗
            </span>
            <span className="badge outline">{t("릴리스 · 커밋 · PR")}</span>
          </div>
          <h2>{t("GitHub 저장소")}</h2>
          <p>{t("프로젝트에서 바뀐 내용을 게시글의 근거로 가져옵니다. 앱 연결 시 읽기 권한만 요청합니다.")}</p>
          {app?.installUrl && (
            <button className="primary" onClick={() => void startInstall()}>
              {view.github.installations.length ? t("다른 저장소 연결") : t("GitHub 연결하기 →")}
            </button>
          )}
          {appCreated && app?.installUrl && !view.github.installations.length && (
            <p className="small" role="status">
              {t("GitHub App을 만들었습니다. 이제 위 버튼으로 읽을 저장소를 허용해 주세요.")}
            </p>
          )}
          {app && !app.configured && app.setupBlock !== "not-admin" && (
            <p className="small muted">
              {t("비공개 저장소를 읽거나 변경을 바로 받으려면 이 서버의 GitHub App이 필요합니다.")}{" "}
              <Link to="/setup/github-app">{t("이 서버의 GitHub App 만들기")}</Link>
            </p>
          )}
          {view.github.installations.map((installation) => (
            <div className="installation-summary" key={installation.id}>
              <div>
                <b>{installation.account}</b>
                <span className="small muted"> · {t("{n}개 저장소 선택됨", { n: installation.watched })}</span>
              </div>
              <Link to={`/github/pick?installation_id=${installation.id}`} className="btn sm">
                {installation.watched ? t("저장소 변경") : t("저장소 선택")}
              </Link>
            </div>
          ))}
          <details className="manual-connect" open={!app?.configured}>
            <summary>{t("저장소 직접 지정")}</summary>
            <p className="small muted">
              {tr("공개 저장소는 주소 대신 {repo}를 입력해도 됩니다. 비공개 저장소는 서버에 읽기 권한이 필요합니다.", {
                repo: <code>{t("소유자/저장소")}</code>,
              })}
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(
                  "github",
                  async () => {
                    await post("/sources", {
                      kind: "github",
                      targets: targets
                        .split(",")
                        .map((t) => t.trim())
                        .filter(Boolean),
                      enabled: true,
                    });
                    setTargets("");
                  },
                  t("저장소를 연결했습니다. 글감 화면에서 첫 변경을 가져와 보세요."),
                );
              }}
            >
              <label className="field">
                <span>{t("GitHub 소유자 또는 소유자/저장소")}</span>
                <input placeholder={t("예: Open330/somun")} required value={targets} onChange={(event) => setTargets(event.target.value)} />
              </label>
              <button type="submit" disabled={busy !== null || !targets.trim()}>
                {busy === "github" ? t("연결 중…") : t("저장소 연결")}
              </button>
            </form>
          </details>
        </section>
        <section className="card connection-card">
          <div className="connection-label">
            <span className="connection-symbol" aria-hidden>
              ≋
            </span>
            <span className="badge outline">RSS · Atom</span>
          </div>
          <h2>{t("블로그")}</h2>
          <p>
            {t(
              "이미 쓴 긴 글을 짧은 소셜 게시글로 이어가세요. 피드에서 최근 30일의 글을 가져옵니다. 없으면 가장 최근 글 하나를 가져옵니다.",
            )}
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run(
                "blog",
                async () => {
                  await post("/sources", { kind: "blog", targets: [blogAddress(feed)], enabled: true });
                  setFeed("");
                },
                t("블로그를 연결했습니다. 글감 화면에서 첫 글을 가져와 보세요."),
              );
            }}
          >
            <label className="field">
              <span>{t("블로그 주소 또는 RSS 주소")}</span>
              <input
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                placeholder="https://blog.example.com"
                value={feed}
                onChange={(event) => setFeed(event.target.value)}
              />
            </label>
            <button type="submit" disabled={busy !== null || !feed.trim()}>
              {busy === "blog" ? t("연결 중…") : t("블로그 연결")}
            </button>
          </form>
        </section>
      </div>
      {linked.length > 0 && (
        <section className="connected-sources">
          <h2>
            {t("연결한 소스")} <span className="badge">{linked.length}</span>
          </h2>
          <div className="story-list">
            {linked.map((source) => (
              <article className="source-row" key={source.id}>
                <div>
                  <div className="row wrap">
                    <b>{source.targets.join(", ") || t("저장소 선택이 필요해요")}</b>
                    <span className={`badge ${source.enabled ? "ok" : "outline"}`}>{source.enabled ? t("수집 켜짐") : t("수집 꺼짐")}</span>
                  </div>
                  <p className="tiny muted">
                    {source.kind === "blog" ? t("블로그") : "GitHub"} ·{" "}
                    {source.lastPolledAt ? t("마지막 수집 {when}", { when: relTime(source.lastPolledAt) }) : t("아직 수집하지 않았어요")}
                  </p>
                  {source.lastError && (
                    <SourceFailure
                      error={source.lastError}
                      blog={source.kind === "blog"}
                      canInstall={Boolean(app?.installUrl)}
                      onInstall={() => void startInstall()}
                    />
                  )}
                </div>
                <div className="toolbar">
                  {source.enabled && (
                    <button
                      className="sm"
                      disabled={busy !== null}
                      onClick={() => void collect(`collect-${source.id}`, { sourceId: source.id }, t("이 소스의 새 변경을 가져왔습니다."))}
                    >
                      {t("이 소스만 가져오기")}
                    </button>
                  )}
                  {source.enabled &&
                    source.kind === "github" &&
                    source.targets.length > 1 &&
                    source.targets.length <= 10 &&
                    source.targets
                      .filter((target) => target.includes("/"))
                      .map((target) => (
                        <button
                          key={target}
                          className="ghost sm"
                          disabled={busy !== null}
                          onClick={() =>
                            void collect(
                              `collect-${source.id}-${target}`,
                              { sourceId: source.id, repo: target },
                              t("{repo}의 새 변경을 가져왔습니다.", { repo: target }),
                            )
                          }
                        >
                          {t("{repo}만", { repo: target.split("/").at(-1) ?? target })}
                        </button>
                      ))}
                  <button
                    className="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(
                        `toggle-${source.id}`,
                        () =>
                          post("/sources", {
                            id: source.id,
                            kind: source.kind,
                            targets: source.targets,
                            options: source.options,
                            enabled: !source.enabled,
                          }),
                        source.enabled ? t("수집을 일시 중지했습니다.") : t("수집을 다시 켰습니다."),
                      )
                    }
                  >
                    {source.enabled ? t("일시 중지") : t("수집 켜기")}
                  </button>
                  <button
                    className="ghost sm danger"
                    disabled={busy !== null}
                    onClick={() => {
                      if (window.confirm(t("이 소스의 연결을 해제할까요? 다시 연결하려면 소스를 추가해야 합니다.")))
                        void run(`delete-${source.id}`, () => del(`/sources/${source.id}`), t("소스 연결을 해제했습니다."));
                    }}
                  >
                    {t("연결 해제")}
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
      <details className="advanced-connection">
        <summary>{t("코딩 에이전트 세션도 글감으로 활용하기")}</summary>
        <p className="small muted">{t("로컬에서 요약한 세션을 업로드할 수 있습니다. 프롬프트 원문 대신 요약을 전송합니다.")}</p>
        <pre className="evidence">{`# ${t("소문 프로젝트 폴더에서 실행")}\nSOMUN_URL=${window.location.origin} SOMUN_TOKEN=<${t("접근-토큰")}> npm run push -- --days 14\n# ${t("전송 전 확인:")} npm run push -- --dry-run`}</pre>
        <p className="tiny muted">
          {t("최근 14일 세션 {n}개", { n: view.sessions.sessionCount14d })}
          {view.sessions.lastUploadAt ? ` · ${t("마지막 업로드 {when}", { when: relTime(view.sessions.lastUploadAt) })}` : ""}
        </p>
      </details>
    </>
  );
}
