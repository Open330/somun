import { useState } from "react";
import type { RepoProfile, RepoProfileView } from "@shared/types";
import { api, patch } from "../../lib/api";
import { t } from "../../i18n";
import { FIELD_LABEL, STAGE_LABEL } from "./profile-labels";

type Field = keyof RepoProfile;
/** 모델이 채우지 않아 되돌리면 비워지는 칸. 켜고 끄는 authored는 두 값만으로 뜻이 보여 뺀다. */
const OWN_ONLY: Field[] = ["unreleased", "oneLinerKo", "oneLinerEn"];

function shown(field: Field, value: unknown): string {
  if (typeof value === "boolean") return value ? t("켜짐") : t("꺼짐");
  const text = Array.isArray(value) ? value.join(" · ") : String(value ?? "");
  if (!text) return t("비어 있음");
  return field === "stage" ? t(STAGE_LABEL[text] ?? text) : text;
}

/**
 * 직접 수정한 칸을 하나씩 자동 값으로 되돌린다. 직접 수정한 칸은 다시 생성해도 바뀌지 않는데, 예전에는 한 칸만 고쳐도 모든 칸이 그렇게 저장됐다.
 * 누르기 전에 두 값을 함께 보이고, 누른 뒤에는 이 화면에 있는 동안 취소할 수 있다.
 */
export default function ProfileReverts({ repo, view }: { repo: string; view: RepoProfileView }) {
  // 이 화면에서 누른 칸: 되돌리기 전의 두 값과 지금 상태. 다시 받은 목록에서 빠져도 줄을 남겨 취소할 수 있게 한다.
  const [touched, setTouched] = useState<Partial<Record<Field, { mine: unknown; auto: unknown; reverted: boolean }>>>({});
  const [busy, setBusy] = useState<Field | null>(null);
  const [failed, setFailed] = useState<{ field: Field; message: string } | null>(null);
  const fields = (Object.keys(FIELD_LABEL) as Field[]).filter((field) => view.editedFields.includes(field) || touched[field]);
  if (!fields.length) return null;
  const toggle = async (field: Field, mine: unknown, auto: unknown, reverted: boolean) => {
    if (busy) return;
    setBusy(field);
    setFailed(null);
    try {
      if (reverted) await patch(`/profiles/${repo}`, { [field]: mine });
      else await api(`/profiles/${repo}/edits/${field}`, { method: "DELETE" });
      setTouched((now) => ({ ...now, [field]: { mine, auto, reverted: !reverted } }));
    } catch (err) {
      setFailed({ field, message: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };
  return (
    <details className="profile-reverts small">
      <summary>{t("직접 수정한 항목을 자동으로 되돌리기")}</summary>
      <p className="tiny muted">{t("되돌린 칸은 자동 값을 쓰고, 프로필을 다시 만들 때 새로 채워집니다. 나머지 칸은 그대로입니다.")}</p>
      <ul>
        {fields.map((field) => {
          const { mine, auto, reverted } = touched[field] ?? { mine: view.profile[field], auto: view.auto[field], reverted: false };
          const label = t(FIELD_LABEL[field]);
          const same = shown(field, mine) === shown(field, auto);
          return (
            <li key={field}>
              <div className="min-w-0">
                <b>{label}</b>
                {same ? (
                  <div className="tiny muted">{t("자동 값과 같습니다: {value}", { value: shown(field, auto) })}</div>
                ) : (
                  <>
                    <div className="tiny muted">{t("내가 적은 값: {value}", { value: shown(field, mine) })}</div>
                    <div className="tiny muted">{t("자동 값: {value}", { value: shown(field, auto) })}</div>
                  </>
                )}
                {!same && !reverted && OWN_ONLY.includes(field) && (
                  <div className="tiny">{t("자동으로 채우지 않는 칸이라 되돌리면 비워집니다.")}</div>
                )}
                <div className="tiny" role="status">
                  {reverted ? t("자동 값으로 되돌렸습니다.") : ""}
                </div>
                {failed?.field === field && (
                  <div className="tiny profile-revert-error" role="alert">
                    {t("바꾸지 못했습니다.")} {failed.message}
                  </div>
                )}
              </div>
              <button
                className="sm"
                disabled={busy !== null}
                aria-label={`${label}: ${reverted ? t("되돌리기 취소") : t("자동으로 되돌리기")}`}
                onClick={() => void toggle(field, mine, auto, reverted)}
              >
                {busy === field ? t("바꾸는 중…") : reverted ? t("되돌리기 취소") : t("자동으로 되돌리기")}
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
