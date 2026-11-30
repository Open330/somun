import { useEffect, useState } from "react";
import type { RepoProfileView } from "@shared/types";
import { fmtDate } from "../../components/ui";
import { patch, post } from "../../lib/api";
import { t } from "../../i18n";

const STAGE_LABEL: Record<string, string> = { experiment: "실험", beta: "베타", stable: "안정", archived: "보관", unknown: "단계 미상" };
const FIELD_LABEL: Record<string, string> = {
  what: "무엇인가",
  audience: "누구를 위한 것인가",
  why: "왜 만들었나",
  claims: "핵심 주장",
  limitations: "한계",
  avoid: "쓰지 않음",
  unreleased: "공개하지 않은 기능",
  oneLinerKo: "승인한 한 줄 소개(한국어)",
  oneLinerEn: "승인한 한 줄 소개(영어)",
  authored: "내가 만든 제품",
  stage: "단계",
  naming: "이름",
};

/** 프로젝트 프로필: 정체성의 기준선. 여기 적힌 것은 "변경"으로 다시 알리지 않는다. 사용자가 고치면 재생성해도 유지된다. */
export default function ProfileBlock({ repo, view, showToast }: { repo: string; view?: RepoProfileView; showToast: (m: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const p = view?.profile;
  const [what, setWhat] = useState(p?.what ?? "");
  const [audience, setAudience] = useState(p?.audience ?? "");
  const [why, setWhy] = useState(p?.why ?? "");
  const [claims, setClaims] = useState((p?.claims ?? []).join("\n"));
  const [avoid, setAvoid] = useState((p?.avoid ?? []).join(", "));
  const [limitations, setLimitations] = useState((p?.limitations ?? []).join("\n"));
  const [unreleased, setUnreleased] = useState((p?.unreleased ?? []).join(", "));
  const [oneLinerKo, setOneLinerKo] = useState(p?.oneLinerKo ?? "");
  const [oneLinerEn, setOneLinerEn] = useState(p?.oneLinerEn ?? "");
  const [authored, setAuthored] = useState(p?.authored === true);
  useEffect(() => {
    setWhat(p?.what ?? "");
    setAudience(p?.audience ?? "");
    setWhy(p?.why ?? "");
    setClaims((p?.claims ?? []).join("\n"));
    setAvoid((p?.avoid ?? []).join(", "));
    setLimitations((p?.limitations ?? []).join("\n"));
    setUnreleased((p?.unreleased ?? []).join(", "));
    setOneLinerKo(p?.oneLinerKo ?? "");
    setOneLinerEn(p?.oneLinerEn ?? "");
    setAuthored(p?.authored === true);
  }, [p?.what, p?.audience, p?.why, p?.claims, p?.avoid, p?.limitations, p?.unreleased, p?.oneLinerKo, p?.oneLinerEn, p?.authored]);
  const regen = async () => {
    setBusy(true);
    try {
      const r = await post<{ queued: boolean; busy?: boolean }>(`/profiles/${repo}/regenerate`);
      showToast(
        r?.busy
          ? t("로컬 워커가 이 저장소의 프로필을 만들고 있습니다. 끝난 뒤 다시 요청해 주세요.")
          : r?.queued
            ? t("로컬 워커에 프로필 만들기를 요청했습니다. 글감 목록의 생성 상태에서 진행을 볼 수 있습니다.")
            : t("프로필을 다시 만들었습니다."),
      );
    } catch (e) {
      showToast(`${t("실패:")} ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="side-block profile">
      <div className="row between baseline profile-head">
        <h2>
          {t("프로젝트")} <span className="tiny muted">{t("기준선")}</span>
        </h2>
        {!editing && (
          <span className="row gap-6">
            {view && (
              <button className="ghost sm" onClick={() => setEditing(true)}>
                {t("고치기")}
              </button>
            )}
            <button className="ghost sm" disabled={busy} onClick={() => void regen()}>
              {busy ? t("만드는 중…") : view ? t("다시 생성") : t("프로필 만들기")}
            </button>
          </span>
        )}
      </div>
      {view && view.editedFields.length > 0 && (
        <div className="inline-notice small" role="status">
          <p>{t("직접 수정한 항목: {fields}", { fields: view.editedFields.map((field) => t(FIELD_LABEL[field] ?? field)).join(", ") })}</p>
          <p>{t("이 값은 다시 생성해도 유지되며 초안의 사실로 사용됩니다. 지원 기능과 한계가 모순되지 않는지 원자료와 비교해 주세요.")}</p>
        </div>
      )}
      {view && /^[\w.-]+\/[\w.-]+$/.test(repo) && (
        <a className="small" href={`https://github.com/${repo}#readme`} target="_blank" rel="noreferrer">
          {t("README 원자료 확인 ↗")}
        </a>
      )}
      {view && <p className="tiny muted">{t("프로필 수정은 다음 초안부터 반영됩니다. 기존 초안은 다시 검토하거나 다시 써 주세요.")}</p>}
      {!view && !editing && (
        <p className="small muted profile-empty">
          {t(
            '아직 프로필이 없습니다. 다음 수집 때 README로 만들어지며, 지금 만들 수도 있습니다. 프로필이 있어야 다이제스트가 "무엇이 원래 있던 것"과 "무엇이 바뀐 것"을 나눕니다.',
          )}
        </p>
      )}
      {view && !editing && (
        <div className="stack gap-6 mt-8">
          <p className="small profile-what">{p!.what || <span className="muted">{t("설명 없음")}</span>}</p>
          <div className="tiny muted">{p!.audience}</div>
          {p!.why && (
            <div className="tiny muted">
              {t("왜 만들었나:")} {p!.why}
            </div>
          )}
          <div className="row wrap gap-6">
            <span className="badge outline">{t(STAGE_LABEL[p!.stage] ?? p!.stage)}</span>
            {p!.naming && <span className="badge outline">{p!.naming}</span>}
            {view.editedFields.length > 0 && <span className="badge ok">{t("내가 고침")}</span>}
          </div>
          {p!.claims.length > 0 && (
            <ul className="hl small mt-4">
              {p!.claims.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          )}
          {p!.limitations.length > 0 && (
            <div className="tiny muted">
              {t("한계:")} {p!.limitations.join(" · ")}
            </div>
          )}
          {p!.avoid.length > 0 && (
            <div className="tiny muted">
              {t("쓰지 않음:")} {p!.avoid.join(", ")}
            </div>
          )}
          {(p!.unreleased?.length ?? 0) > 0 && (
            <div className="tiny muted">
              {t("공개하지 않은 기능:")} {p!.unreleased.join(", ")}
            </div>
          )}
          <div className="meta-line">
            <code>{view.model.split("@")[0].replace("gemini/", "")}</code>
            <span>{fmtDate(view.updatedAt)}</span>
          </div>
        </div>
      )}
      {editing && (
        <div className="stack gap-8 mt-8">
          <label className="field">
            <span>{t("무엇인가")}</span>
            <textarea value={what} onChange={(ev) => setWhat(ev.target.value)} className="profile-what-input" />
          </label>
          <label className="field">
            <span>{t("누구를 위한 것인가")}</span>
            <input value={audience} onChange={(ev) => setAudience(ev.target.value)} />
          </label>
          <label className="field">
            <span>{t("왜 만들었나")}</span>
            <textarea
              value={why}
              onChange={(ev) => setWhy(ev.target.value)}
              className="profile-claims-input"
              placeholder={t("직접 겪은 이유를 한두 문장으로. 비워 두면 초안은 동기를 쓰지 않습니다.")}
            />
          </label>
          <label className="field">
            <span>{t("핵심 주장 (한 줄에 하나)")}</span>
            <textarea value={claims} onChange={(ev) => setClaims(ev.target.value)} className="profile-claims-input" />
          </label>
          <label className="field">
            <span>{t("한계 (한 줄에 하나)")}</span>
            <textarea
              value={limitations}
              onChange={(ev) => setLimitations(ev.target.value)}
              className="profile-claims-input"
              placeholder={t("지원하지 않는 것, 아직 되지 않는 것. 초안은 여기 있는 한계만 씁니다.")}
            />
          </label>
          <label className="field">
            <span>{t("글에 쓰지 않을 말 (쉼표로)")}</span>
            <input value={avoid} onChange={(ev) => setAvoid(ev.target.value)} placeholder={t("회사명, 내부 호스트명…")} />
          </label>
          <label className="field">
            <span>{t("공개하지 않은 기능 (쉼표로)")}</span>
            <input
              value={unreleased}
              onChange={(ev) => setUnreleased(ev.target.value)}
              placeholder={t("운영에서 꺼 둔 기능, 아직 알리지 않을 기능. README에 있어도 초안에서 뺍니다.")}
            />
          </label>
          <label className="field">
            <span>{t("승인한 한 줄 소개(한국어)")}</span>
            <textarea
              value={oneLinerKo}
              onChange={(ev) => setOneLinerKo(ev.target.value)}
              className="profile-claims-input"
              placeholder={t("첫 소개 초안이 이 문장을 첫 문장으로 그대로 씁니다. 비워 두면 원문에서 새로 씁니다.")}
            />
          </label>
          <label className="field">
            <span>{t("승인한 한 줄 소개(영어)")}</span>
            <textarea
              value={oneLinerEn}
              onChange={(ev) => setOneLinerEn(ev.target.value)}
              className="profile-claims-input"
              placeholder={t("영어 첫 소개 초안이 이 문장을 첫 문장으로 그대로 씁니다.")}
            />
          </label>
          <label className="field">
            <span>
              <input type="checkbox" checked={authored} onChange={(ev) => setAuthored(ev.target.checked)} /> {t("내가 만든 제품")}
            </span>
            <small>
              {t(
                "켜면 Show GN 첫 소개가 승인한 한 줄 소개 뒤에 “제가 만든 도구입니다.”를 붙입니다. 저장소를 연결한 것만으로는 붙이지 않습니다.",
              )}
            </small>
          </label>
          <div className="toolbar">
            <button
              className="primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await patch(`/profiles/${repo}`, {
                    what,
                    audience,
                    why,
                    claims: claims
                      .split("\n")
                      .map((x) => x.trim())
                      .filter(Boolean),
                    limitations: limitations
                      .split("\n")
                      .map((x) => x.trim())
                      .filter(Boolean),
                    avoid: avoid
                      .split(",")
                      .map((x) => x.trim())
                      .filter(Boolean),
                    unreleased: unreleased
                      .split(",")
                      .map((x) => x.trim())
                      .filter(Boolean),
                    oneLinerKo,
                    oneLinerEn,
                    authored,
                  });
                  setEditing(false);
                  showToast(t("프로필을 저장했습니다. 다음에 쓰는 초안부터 반영됩니다."));
                } catch (err) {
                  showToast(`${t("저장하지 못했습니다.")} ${(err as Error).message}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t("저장")}
            </button>
            <button
              className="ghost"
              onClick={() => {
                setAuthored(p?.authored === true);
                setEditing(false);
              }}
            >
              {t("취소")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
