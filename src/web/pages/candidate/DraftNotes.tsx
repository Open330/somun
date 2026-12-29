import type { Draft, DraftNotes as Notes } from "@shared/types";
import { normalizeForMatch } from "@core/text-match";
import { t } from "../../i18n";

const flat = (text: string) => normalizeForMatch(text.replace(/`/g, "")).trim();

/** X와 Threads는 백틱을 글자 그대로 보여 준다. */
const plain = (text: string) => text.replace(/`([^`\n]+)`/g, "$1");

/** 문장을 조금 고쳐도 같은 이야기면 남은 것으로 본다. 낱말의 앞 두 글자로 비교해 조사와 말끝이 달라져도 찾는다. */
const stems = (text: string) => new Set((flat(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []).map((word) => word.slice(0, 2)));
const stillSays = (body: string, sentence: string) => {
  const words = [...stems(sentence)];
  return (
    words.length > 0 &&
    body.split(/(?<=[.!?。])\s+|\n+/).some((line) => {
      const have = stems(line);
      return words.filter((word) => have.has(word)).length / words.length >= 0.6;
    })
  );
};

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
export default function DraftNotes({ draft, pending = "", onAdd }: { draft: Draft; pending?: string; onAdd?: (change: string) => void }) {
  const notes = notesOf(draft);
  if (!notes) return null;
  const body = flat(`${draft.title ?? ""}\n${draft.body}`);
  // 고친 뒤 없어진 문장의 출처는 보이지 않는다. 넣은 변경은 그 문장을 지웠으면 뺀 것으로, 직접 붙인 변경은 넣은 것으로 본다.
  const sources = notes.sources.filter((s) => body.includes(flat(s.sentence)));
  const typed = flat(pending);
  const changes = notes.changes.map((c) => {
    const change = plain(c.change);
    const kept = c.used && (!c.sentence || body.includes(flat(c.sentence)) || stillSays(draft.body, c.sentence));
    return {
      change,
      why: c.why,
      asWritten: c.used ? kept : !body.includes(flat(change)),
      used: kept || body.includes(flat(change)),
      waiting: typed.includes(flat(change)),
    };
  });
  if (!sources.length && !changes.length) return null;
  return (
    <section className="draft-notes" aria-label={t("글의 근거")}>
      {changes.length > 0 && (
        <details className="raw">
          <summary>
            {t("이번 변경 {count}개 가운데 {used}개를 넣었습니다", { count: changes.length, used: changes.filter((c) => c.used).length })}
          </summary>
          <ul>
            {changes.map((c) => (
              <li key={c.change}>
                <b className={c.used ? "in" : "out"}>{c.used ? t("넣음") : t("뺌")}</b>
                <div>
                  <span>{c.change}</span>
                  {/* 넣은 변경은 글에 있으니 설명을 덧붙이지 않는다. */}
                  {c.why && !c.used && c.asWritten && <small>{c.why}</small>}
                </div>
                {!c.used && onAdd && (
                  <button
                    className="ghost sm"
                    disabled={c.waiting}
                    onClick={() => onAdd(/[.!?。]$/.test(c.change) ? c.change : `${c.change}.`)}
                    aria-label={`${c.waiting ? t("한마디 칸에 넣음") : t("글 끝에 넣기")}: ${c.change}`}
                  >
                    {c.waiting ? t("한마디 칸에 넣음") : t("글 끝에 넣기")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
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
