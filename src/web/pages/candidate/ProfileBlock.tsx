import { useLayoutEffect, useState } from "react";
import type { RepoProfile, RepoProfileView } from "@shared/types";
import { fmtDate, useFailure } from "../../components/ui";
import { FIELD_LABEL, STAGE_LABEL } from "./profile-labels";
import ProfileReverts from "./ProfileReverts";
import { patch, post } from "../../lib/api";
import { t } from "../../i18n";

const rows = (text: string) =>
  text
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
const words = (text: string) =>
  text
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const formOf = (p?: RepoProfile) => ({
  what: p?.what ?? "",
  audience: p?.audience ?? "",
  why: p?.why ?? "",
  claims: (p?.claims ?? []).join("\n"),
  avoid: (p?.avoid ?? []).join(", "),
  limitations: (p?.limitations ?? []).join("\n"),
  unreleased: (p?.unreleased ?? []).join(", "),
  oneLinerKo: p?.oneLinerKo ?? "",
  oneLinerEn: p?.oneLinerEn ?? "",
  authored: p?.authored === true,
});
type Form = ReturnType<typeof formOf>;
/** 바뀐 칸만 보낸다. 손대지 않은 칸까지 보내면 모두 "직접 수정한 항목"이 되어 README가 바뀌어도 새로 만들어지지 않는다. */
function changesOf(base: Form, form: Form): Partial<RepoProfile> {
  const all: Partial<RepoProfile> = {
    ...form,
    claims: rows(form.claims),
    limitations: rows(form.limitations),
    avoid: words(form.avoid),
    unreleased: words(form.unreleased),
  };
  return Object.fromEntries(Object.entries(all).filter(([key]) => form[key as keyof Form] !== base[key as keyof Form]));
}

/** 프로젝트 프로필: 정체성의 기준선. 여기 적힌 것은 "변경"으로 다시 알리지 않는다. 사용자가 고치면 재생성해도 유지된다. */
export default function ProfileBlock({
  repo,
  view,
  blocked,
  showToast,
  onDirty,
}: {
  repo: string;
  view?: RepoProfileView;
  /** 공유 모델을 쓸 수 없는 이유. 직접 고치기는 그대로 된다. */
  blocked?: string;
  showToast: (m: string) => void;
  onDirty?: (dirty: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const { clear, fail, noteAt } = useFailure(repo);
  const p = view?.profile;
  // 고치기를 누른 순간의 값(base)과 적는 중인 값. 초안 생성 등으로 화면을 다시 받아도 적던 내용을 덮지 않는다.
  const [edit, setEdit] = useState<{ base: Form; form: Form } | null>(null);
  const editing = edit !== null;
  const unsaved = edit !== null && Object.keys(changesOf(edit.base, edit.form)).length > 0;
  useLayoutEffect(() => {
    onDirty?.(unsaved);
    return () => onDirty?.(false);
  }, [unsaved, onDirty]);
  const set = (next: Partial<Form>) => setEdit((e) => e && { ...e, form: { ...e.form, ...next } });
  const regen = async () => {
    clear();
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
      fail("make", `${t("프로필을 만들지 못했습니다.")} ${(e as Error).message}`);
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
              <button
                className="ghost sm"
                onClick={() => {
                  clear();
                  setEdit({ base: formOf(p), form: formOf(p) });
                }}
              >
                {t("고치기")}
              </button>
            )}
            <button className="ghost sm" disabled={busy || Boolean(blocked)} title={blocked} onClick={() => void regen()}>
              {busy ? t("만드는 중…") : view ? t("다시 생성") : t("프로필 만들기")}
            </button>
          </span>
        )}
      </div>
      {!editing && noteAt("make")}
      {view && view.editedFields.length > 0 && (
        <div className="inline-notice small" role="status">
          <p>{t("직접 수정한 항목: {fields}", { fields: view.editedFields.map((field) => t(FIELD_LABEL[field] ?? field)).join(", ") })}</p>
          <p>{t("이 값은 다시 생성해도 유지되며 초안의 사실로 사용됩니다. 지원 기능과 한계가 모순되지 않는지 원자료와 비교해 주세요.")}</p>
        </div>
      )}
      {view && !editing && <ProfileReverts repo={repo} view={view} />}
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
      {edit && (
        <div className="stack gap-8 mt-8">
          <label className="field">
            <span>{t("무엇인가")}</span>
            <textarea value={edit.form.what} onChange={(ev) => set({ what: ev.target.value })} className="profile-what-input" />
          </label>
          <label className="field">
            <span>{t("누구를 위한 것인가")}</span>
            <input value={edit.form.audience} onChange={(ev) => set({ audience: ev.target.value })} />
          </label>
          <label className="field">
            <span>{t("왜 만들었나")}</span>
            <textarea
              value={edit.form.why}
              onChange={(ev) => set({ why: ev.target.value })}
              className="profile-claims-input"
              placeholder={t("직접 겪은 이유를 한두 문장으로. 비워 두면 초안은 동기를 쓰지 않습니다.")}
            />
          </label>
          <label className="field">
            <span>{t("핵심 주장 (한 줄에 하나)")}</span>
            <textarea value={edit.form.claims} onChange={(ev) => set({ claims: ev.target.value })} className="profile-claims-input" />
          </label>
          <label className="field">
            <span>{t("한계 (한 줄에 하나)")}</span>
            <textarea
              value={edit.form.limitations}
              onChange={(ev) => set({ limitations: ev.target.value })}
              className="profile-claims-input"
              placeholder={t("지원하지 않는 것, 아직 되지 않는 것. 초안은 여기 있는 한계만 씁니다.")}
            />
          </label>
          <label className="field">
            <span>{t("글에 쓰지 않을 말 (쉼표로)")}</span>
            <input value={edit.form.avoid} onChange={(ev) => set({ avoid: ev.target.value })} placeholder={t("회사명, 내부 호스트명…")} />
          </label>
          <label className="field">
            <span>{t("공개하지 않은 기능 (쉼표로)")}</span>
            <input
              value={edit.form.unreleased}
              onChange={(ev) => set({ unreleased: ev.target.value })}
              placeholder={t("운영에서 꺼 둔 기능, 아직 알리지 않을 기능. README에 있어도 초안에서 뺍니다.")}
            />
          </label>
          <label className="field">
            <span>{t("승인한 한 줄 소개(한국어)")}</span>
            <textarea
              value={edit.form.oneLinerKo}
              onChange={(ev) => set({ oneLinerKo: ev.target.value })}
              className="profile-claims-input"
              placeholder={t("첫 소개 초안이 이 문장을 첫 문장으로 그대로 씁니다. 비워 두면 원문에서 새로 씁니다.")}
            />
          </label>
          <label className="field">
            <span>{t("승인한 한 줄 소개(영어)")}</span>
            <textarea
              value={edit.form.oneLinerEn}
              onChange={(ev) => set({ oneLinerEn: ev.target.value })}
              className="profile-claims-input"
              placeholder={t("영어 첫 소개 초안이 이 문장을 첫 문장으로 그대로 씁니다.")}
            />
          </label>
          <label className="field">
            <span>
              <input type="checkbox" checked={edit.form.authored} onChange={(ev) => set({ authored: ev.target.checked })} />{" "}
              {t("내가 만든 제품")}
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
                const changes = changesOf(edit.base, edit.form);
                if (!Object.keys(changes).length) return setEdit(null);
                clear();
                setBusy(true);
                try {
                  await patch(`/profiles/${repo}`, changes);
                  setEdit(null);
                  showToast(t("프로필을 저장했습니다. 다음에 쓰는 초안부터 반영됩니다."));
                } catch (err) {
                  fail("save", `${t("저장하지 못했습니다.")} ${(err as Error).message}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t("저장")}
            </button>
            <button
              className="ghost"
              disabled={busy}
              onClick={() => {
                clear();
                setEdit(null);
              }}
            >
              {t("취소")}
            </button>
          </div>
          {noteAt("save")}
        </div>
      )}
    </section>
  );
}
