import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { InstallationRepo, ModelAvailability, SettingsView } from "@shared/types";
import { ErrorState, Skeleton, Toast, relTime, useToast } from "../components/ui";
import { api, patch, post, useResource } from "../lib/api";
import { t } from "../i18n";
import { tr } from "../i18n/rich";

const DAY = 86400e3;
type Recent = 7 | 30 | 90 | 0;

/** 처음 보여줄 거르기. 방금 허용한 저장소가 오래됐거나 포크뿐이어도 첫 화면이 비지 않게, 하나라도 보이는 가장 좁은 조건을 쓴다. */
export function firstFilters(repos: InstallationRepo[], now = Date.now()): { recent: Recent; hideForks: boolean; hideArchived: boolean } {
  for (const [hideForks, hideArchived] of [
    [true, true],
    [false, true],
    [false, false],
  ])
    for (const recent of [30, 90, 0] as Recent[])
      if (
        repos.some((r) => (!recent || (r.pushedAt ?? 0) >= now - recent * DAY) && (!hideForks || !r.fork) && (!hideArchived || !r.archived))
      )
        return { recent, hideForks, hideArchived };
  return { recent: 30, hideForks: true, hideArchived: true };
}

/**
 * 연결 직후 "무엇을 만들어볼까요?". 설치가 볼 수 있는 저장소를 보여주고 지켜볼 것을 고른다.
 * 여기서 고른 것만 수집하고, 자동 모드를 켜지 않으면 글감은 쌓이기만 하고 판단은 사용자가 시킨다.
 */
export default function Pick() {
  const nav = useNavigate();
  const instId = Number(new URLSearchParams(window.location.search).get("installation_id") ?? 0);
  const [repos, setRepos] = useState<InstallationRepo[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { data: settings } = useResource<SettingsView>("/settings", ["settings"]);
  const { data: availability } = useResource<ModelAvailability>("/model-availability", ["keys", "settings"]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [recent, setRecent] = useState<Recent>(30);
  const [minStars, setMinStars] = useState(0);
  const [hideForks, setHideForks] = useState(true);
  const [hideArchived, setHideArchived] = useState(true);
  const [q, setQ] = useState("");
  const [auto, setAuto] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, showToast] = useToast();
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 저장 뒤 스스로 다른 화면으로 갔으면 첫 화면으로 끌고 오지 않는다.
  useEffect(() => () => clearTimeout(leaving.current), []);
  // iOS Safari는 키보드가 닫힌 뒤 아래에 붙인 저장 줄을 제자리에 그리면서도, 누르면 그 뒤의 목록이 눌린 것으로 본다.
  // 스크롤이 조금이라도 움직이면 누르는 자리도 맞춰지므로 1px 움직였다 되돌린다.
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    let keyboard = false;
    const onResize = () => {
      const share = (view.height * view.scale) / window.innerHeight;
      if (share < 0.75) keyboard = true;
      else if (keyboard && share > 0.9) {
        keyboard = false;
        const step = window.scrollY > 0 ? -1 : 1;
        window.scrollBy({ top: step, behavior: "instant" });
        setTimeout(() => window.scrollBy({ top: -step, behavior: "instant" }), 60);
      }
    };
    view.addEventListener("resize", onResize);
    return () => view.removeEventListener("resize", onResize);
  }, []);

  const load = useCallback(() => {
    if (!instId) return;
    setErr(null);
    setRepos(null);
    api<InstallationRepo[]>(`/github/installations/${instId}/repos`)
      .then((r) => {
        setRepos(r);
        const watched = r.filter((x) => x.watched);
        // 하나만 허용했으면 고를 것이 없다. 바로 시작할 수 있게 골라 둔다.
        setSel(new Set((watched.length || r.length !== 1 ? watched : r).map((x) => x.fullName)));
        const first = firstFilters(r);
        setRecent(first.recent);
        setHideForks(first.hideForks);
        setHideArchived(first.hideArchived);
      })
      .catch((e: Error) => setErr(e.message));
  }, [instId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (settings && auto === null) setAuto(settings.watch.mode === "auto");
  }, [settings, auto]);

  const [wide] = useState(() => window.matchMedia?.("(min-width: 641px)").matches ?? true);

  const visible = useMemo(() => {
    if (!repos) return [];
    const since = recent ? Date.now() - recent * DAY : 0;
    const needle = q.trim().toLowerCase();
    return repos.filter(
      (r) =>
        // 이미 지켜보는 저장소는 조건에 가려지면 뺄 수가 없다. 검색할 때만 거른다.
        (r.watched ||
          ((!since || (r.pushedAt ?? 0) >= since) && r.stars >= minStars && (!hideForks || !r.fork) && (!hideArchived || !r.archived))) &&
        (!needle || r.fullName.toLowerCase().includes(needle) || (r.description ?? "").toLowerCase().includes(needle)),
    );
  }, [repos, recent, minStars, hideForks, hideArchived, q]);

  const toggle = (name: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });
  const privateNeedsKey = availability?.mode === "shared" && Boolean(repos?.some((r) => r.isPrivate && sel.has(r.fullName)));
  const canSave = sel.size > 0 || Boolean(repos?.some((r) => r.watched));
  const conditions = [
    recent ? t("최근 {n}일 갱신", { n: recent }) : t("전체"),
    minStars > 0 && `${t("스타 ≥")} ${minStars}`,
    hideForks && t("포크 제외"),
    hideArchived && t("아카이브 제외"),
  ]
    .filter(Boolean)
    .join(" · ");
  const allVisible = visible.length > 0 && visible.every((r) => sel.has(r.fullName));

  async function save() {
    setBusy(true);
    setSaveError(null);
    try {
      if (settings && auto !== null && (settings.watch.mode === "auto") !== auto)
        await patch("/settings", { watch: { mode: auto ? "auto" : "manual", recentDays: settings.watch.recentDays } });
      const r = await post<{ count: number }>(`/github/installations/${instId}/watch`, { repos: [...sel] });
      showToast(
        r.count
          ? t("{n}개를 지켜봅니다. 첫 확인을 시작했습니다.", { n: r.count })
          : t("지켜보던 저장소를 모두 뺐습니다. 새 글감을 모으지 않습니다."),
      );
      // 옮겨 가기 전에 한 번 더 누르지 못하게 저장 중 상태로 둔다.
      leaving.current = setTimeout(() => nav("/", { replace: true }), 900);
    } catch (e) {
      setSaveError(`${t("저장 실패:")} ${(e as Error).message}`);
      setBusy(false);
    }
  }

  if (!instId || err)
    return (
      <>
        {instId ? (
          <ErrorState title={t("저장소 목록을 불러오지 못했습니다")} message={err!} onRetry={load} />
        ) : (
          <div className="empty">{t("어느 GitHub 연결의 저장소인지 알 수 없습니다. 연결 관리에서 다시 들어와 주세요.")}</div>
        )}
        <p>
          <Link to="/connectors">{t("연결 관리로 돌아가기")}</Link>
        </p>
      </>
    );
  if (repos?.length === 0)
    return (
      <div className="state-panel">
        <h2>{t("아직 허용한 저장소가 없습니다")}</h2>
        <p>{t('GitHub 연결은 됐지만 읽을 수 있는 저장소가 없습니다. 연결 관리의 "다른 저장소 연결"에서 저장소를 허용해 주세요.')}</p>
        <div className="toolbar">
          <Link to="/connectors" className="btn primary">
            {t("연결 관리로 돌아가기")}
          </Link>
          <button onClick={load}>{t("다시 확인")}</button>
        </div>
      </div>
    );

  return (
    <>
      <header className="page-head workspace-head">
        <div>
          <h1>{t("무엇을 만들어볼까요?")}</h1>
          <p className="lede">
            {t("처음에는 프로젝트 하나로 첫 게시글을 완성해 보세요.")}{" "}
            {tr("지켜볼 저장소를 고르세요. 고른 것만 읽고, 아래 방식대로 글감을 만듭니다. 나중에 {link}에서 바꿀 수 있습니다.", {
              link: <a href="/connectors">{t("연결")}</a>,
            })}
          </p>
        </div>
      </header>

      {!repos && <Skeleton rows={6} />}
      {repos && (
        <>
          <div className="card mb-14">
            <div className="row wrap gap-10">
              <b className="small">{t("글감 처리")}</b>
              <label className="row small gap-6">
                <input type="radio" name="mode" checked={auto === false} onChange={() => setAuto(false)} />{" "}
                {t("모아두고 내가 고른 것만 판단")}
              </label>
              <label className="row small gap-6">
                <input type="radio" name="mode" checked={auto === true} onChange={() => setAuto(true)} />{" "}
                {t("자동: 최근 {n}일 안에 생긴 글감은 바로 판단·초안", { n: settings?.watch.recentDays ?? 30 })}
              </label>
            </div>
            <p className="tiny muted mt-6">
              {t("자동은 모델 호출이 많아집니다. 처음엔 수동으로 두고 어떤 글감이 오는지 본 뒤 켜는 편이 낫습니다.")}
            </p>
          </div>

          {/* 휴대폰에서는 접어 둔다. 펼쳐 두면 처음 열었을 때 검색칸이 아래 저장 줄 뒤로 밀린다. 접어도 지금 조건은 보인다. */}
          <details className="pick-filters" open={wide}>
            <summary className="small">
              <b>{t("필터")}</b> <span className="muted">{conditions}</span>
              <div className="tiny muted">
                {t("{shown}/{total}개 표시 · {selected}개 선택", { shown: visible.length, total: repos.length, selected: sel.size })}
              </div>
            </summary>
            <div className="row wrap gap-8">
              <div className="tabs m-0">
                {([7, 30, 90, 0] as Recent[]).map((d) => (
                  <button key={d} className={`sm ${recent === d ? "active" : ""}`} onClick={() => setRecent(d)}>
                    {d ? t("최근 {n}일 갱신", { n: d }) : t("전체")}
                  </button>
                ))}
              </div>
              <label className="row small gap-6">
                {t("스타 ≥")}{" "}
                <input
                  type="number"
                  min={0}
                  value={minStars}
                  onChange={(ev) => setMinStars(Number(ev.target.value) || 0)}
                  className="num-input"
                />
              </label>
              <label className="row small gap-6">
                <input type="checkbox" checked={hideForks} onChange={(ev) => setHideForks(ev.target.checked)} /> {t("포크 제외")}
              </label>
              <label className="row small gap-6">
                <input type="checkbox" checked={hideArchived} onChange={(ev) => setHideArchived(ev.target.checked)} /> {t("아카이브 제외")}
              </label>
              <button
                className="ghost sm"
                onClick={() =>
                  setSel((s) => {
                    const n = new Set(s);
                    for (const r of visible) {
                      if (allVisible) n.delete(r.fullName);
                      else n.add(r.fullName);
                    }
                    return n;
                  })
                }
              >
                {allVisible ? t("표시된 것 모두 해제") : t("표시된 것 모두 선택")}
              </button>
            </div>
          </details>

          {/* 휴대폰은 키보드가 화면 절반을 가린다. 찾은 저장소가 바로 아래 보이도록 검색칸을 목록에 붙이고, Enter로 키보드를 닫는다. */}
          <input
            type="search"
            enterKeyHint="search"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label={t("검색")}
            placeholder={t("검색")}
            value={q}
            onChange={(ev) => setQ(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" && !ev.nativeEvent.isComposing) ev.currentTarget.blur();
            }}
            className="pick-search"
          />
          <div className={q.trim() ? "pick-found" : undefined}>
            <div className="rows">
              {visible.length === 0 && (
                <div className="empty small">{t("조건에 맞는 저장소가 없습니다. 기간을 넓히거나 필터를 풀어보세요.")}</div>
              )}
              {visible.map((r) => (
                <label key={r.fullName} className="pick-row">
                  <input
                    type="checkbox"
                    checked={sel.has(r.fullName)}
                    onChange={() => toggle(r.fullName)}
                    // Tab으로 옮긴 줄이 저장 줄 뒤에 숨지 않게 한다. Safari는 포커스를 옮길 때 scroll-margin을 늘 지키지는 않는다.
                    onFocus={(ev) => ev.currentTarget.matches(":focus-visible") && ev.currentTarget.scrollIntoView({ block: "nearest" })}
                  />
                  <div className="min-w-0">
                    <div className="row baseline gap-8">
                      <b className="ellipsis">{r.fullName}</b>
                      {r.isPrivate && <span className="badge outline">{t("비공개")}</span>}
                      {r.fork && <span className="badge outline">{t("포크")}</span>}
                      {r.archived && <span className="badge outline">{t("아카이브")}</span>}
                    </div>
                    {r.description && <div className="small muted ellipsis">{r.description}</div>}
                  </div>
                  <div className="tiny muted pick-meta">
                    <div>
                      ★ {r.stars}
                      {r.language ? ` · ${r.language}` : ""}
                    </div>
                    <div>{r.pushedAt ? t("갱신 {when}", { when: relTime(r.pushedAt) }) : t("갱신 기록 없음")}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>
          {/* 저장소가 많으면 고른 자리에서 화면 맨 위 버튼이 보이지 않았다. 목록 어디서든 누를 수 있게 아래에 붙인다. */}
          <div className={`pick-save ${canSave || busy ? "" : "is-idle"}`}>
            {/* 목록 어디서 골라도 보이게 저장 줄에 둔다. 옮겨 가면 고른 것이 사라지므로 링크는 두지 않는다. */}
            <p className="pick-private small" role="status">
              {privateNeedsKey && t("비공개 저장소는 설정에서 본인 AI 키를 넣거나 로컬 에이전트를 골라야 분석됩니다.")}
            </p>
            <div className="min-w-0 small">
              {saveError ? (
                <span role="alert" className="pick-save-error">
                  {saveError}
                </span>
              ) : (
                <span className="muted">{sel.size ? t("{n}개 선택", { n: sel.size }) : t("지켜볼 저장소를 골라 주세요.")}</span>
              )}
            </div>
            <button className="primary" disabled={busy || !canSave} onClick={() => void save()}>
              {busy ? t("저장 중…") : t("{n}개 지켜보기", { n: sel.size })}
            </button>
          </div>
        </>
      )}
      <Toast msg={toast} />
    </>
  );
}
