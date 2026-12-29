import type { Draft, DraftNotes as Notes } from "@shared/types";
import { normalizeForMatch } from "@core/text-match";
import { t } from "../../i18n";

const flat = (text: string) => normalizeForMatch(text.replace(/`/g, "")).trim();

const placeName = (place: Notes["sources"][number]["place"]) =>
  ({
    release: t("릴리스 노트"),
    pr: "PR",
    commit: t("커밋"),
    readme: "README",
    why: t("프로필의 만든 이유"),
    limits: t("적어 둔 한계"),
    homepage: t("홈페이지"),
    description: t("저장소 설명"),
  })[place];

const notesOf = (draft: Draft): Notes | undefined =>
  (draft.lint.find((l) => l.rule === "own_writer") as { args?: { notes?: Notes } } | undefined)?.args?.notes;

/** 이번 변경 가운데 글에 넣은 것과 뺀 것, 문장마다 나온 곳. 본인 Claude로 쓴 글에만 있다. */
export default function DraftNotes({ draft, onAdd }: { draft: Draft; onAdd?: (change: string) => void }) {
  const notes = notesOf(draft);
  if (!notes) return null;
  const body = flat(`${draft.title ?? ""}\n${draft.body}`);
  // 고친 뒤 없어진 문장의 출처는 보이지 않고, 직접 붙인 변경은 넣은 것으로 본다.
  const sources = notes.sources.filter((s) => body.includes(flat(s.sentence)));
  const changes = notes.changes.map((c) => ({ ...c, added: !c.used && body.includes(flat(c.change)) }));
  if (!sources.length && !changes.length) return null;
  return (
    <section className="draft-notes" aria-label={t("글의 근거")}>
      {changes.length > 0 && (
        <>
          <h3>{t("이번 변경 {count}개", { count: changes.length })}</h3>
          <ul>
            {changes.map((c) => (
              <li key={c.change}>
                <b className={c.used || c.added ? "in" : "out"}>{c.used || c.added ? t("넣음") : t("뺌")}</b>
                <div>
                  <span>{c.change}</span>
                  {c.why && !c.added && <small>{c.why}</small>}
                </div>
                {!c.used && !c.added && onAdd && (
                  <button
                    className="ghost sm"
                    onClick={() => onAdd(/[.!?。]$/.test(c.change) ? c.change : `${c.change}.`)}
                    aria-label={`${t("글 끝에 넣기")}: ${c.change}`}
                  >
                    {t("글 끝에 넣기")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {sources.length > 0 && (
        <details className="raw">
          <summary>{t("문장마다 나온 곳")}</summary>
          <dl>
            {sources.map((s, i) => (
              <div key={i}>
                <dt>{s.sentence}</dt>
                <dd>
                  {placeName(s.place)}: “{s.quote}”
                </dd>
              </div>
            ))}
          </dl>
          <p className="tiny muted">{t("따온 말은 저장소 자료에 글자 그대로 있는 것만 보여 줍니다.")}</p>
        </details>
      )}
    </section>
  );
}
