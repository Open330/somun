import { useEffect, useRef, useState } from "react";
import { channelCatalog, channelSpec, LANGS, type Channel } from "@core/channels";
import { SAMPLE_WORK, VOICE_PRESETS } from "@core/voice";
import type { Example, GuideSuggestion, LearningBucket, LearningStats, SettingsView } from "@shared/types";
import {
  channelLabel,
  ErrorState,
  useFailure,
  Skeleton,
  Toast,
  relTime,
  useLateNotice,
  useToast,
  langLabel,
  REASONS,
} from "../components/ui";
import { useUnsavedGuard } from "../components/UnsavedGuard";
import { api, del, patch, post, useResource } from "../lib/api";
import { getLocale, t } from "../i18n";

/**
 * 문체. 위: 프리셋과 내 지침. 가운데: 검토 결과. 아래: 복사한 초안에서 생긴 예시 문장.
 * 문체를 예시에서 유추하게 두면 어느 문장 때문에 그렇게 나왔는지 알 수 없다. 지침이 먼저고 예시는 보조다.
 */
const CAT_LABEL: Record<string, string> = { voice: "말투", structure: "구성", facts: "사실", format: "형식" };

/**
 * 고치는 중인 지침. base는 마지막으로 맞춘 저장된 지침이다.
 * other는 고치는 사이 다른 곳에서 새로 쓴 지침이다. 저장할 때까지 보여줘 말없이 버리지 않는다.
 */
type GuideEdit = { base: string; text: string; other?: string };
/** 저장된 지침이 now로 바뀌었을 때 고치던 글을 맞춘다. 뒤에 붙은 줄(제안 승인)은 고치던 글에도 붙인다. */
function syncGuide(edit: GuideEdit, now: string): GuideEdit {
  if (now === edit.base) return edit;
  if (edit.text === edit.base || edit.text === now) return { base: now, text: now };
  const base = edit.base.trim();
  if (base && now !== base && !now.startsWith(`${base}\n`)) return { base: now, text: edit.text, other: now };
  const mine = edit.text.split("\n").map((l) => l.trim());
  const added = now
    .slice(base.length)
    .split("\n")
    .filter((l) => l.trim() && !mine.includes(l.trim()));
  // 앞서 다르게 바뀐 지침이 있었다면 줄이 더 붙어도 계속 보여준다.
  return {
    base: now,
    text: [edit.text.trimEnd(), ...added].filter(Boolean).join("\n"),
    other: edit.other === undefined ? undefined : now,
  };
}

export default function Voice() {
  const { data: examples, error: examplesError, reload: reloadExamples } = useResource<Example[]>("/examples", ["examples"]);
  const { data: settings, error, reload } = useResource<SettingsView>("/settings", ["settings"]);
  const { data: suggestions } = useResource<GuideSuggestion[]>("/suggestions", ["settings"]);
  const [edit, setEdit] = useState<GuideEdit | null>(null);
  const [busy, setBusy] = useState<"guide" | "example" | null>(null);
  const busyRef = useRef<typeof busy>(null);
  const [sampleLang, setSampleLang] = useState<"ko" | "en">(getLocale());
  const [openSample, setOpenSample] = useState<string | null>(null);
  const [ch, setCh] = useState<Channel | "all">("all");
  const [openId, setOpenId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<{ channel: Channel; lang: string; title: string; body: string }>({
    channel: "x",
    lang: "en",
    title: "",
    body: "",
  });
  const [toast, showPageToast] = useToast();
  const late = useLateNotice(t("문체"));
  const showToast = (message: string) => void (late(message) || showPageToast(message));
  const { clear, fail, noteAt } = useFailure(t("문체"));
  const savedGuide = settings?.voice.guide;
  useEffect(() => {
    // 지침을 저장하는 동안에는 응답 뒤에 최신 지침을 직접 받아 맞춘다.
    if (savedGuide !== undefined && busyRef.current !== "guide") setEdit((e) => e && syncGuide(e, savedGuide));
  }, [savedGuide]);
  const guideDirty = Boolean(edit && edit.text !== edit.base);
  const leaveNotice = useUnsavedGuard(guideDirty || Boolean(draft.body.trim() || draft.title.trim()));
  const loadError = error ?? examplesError;
  const failed = loadError && (
    <ErrorState
      message={loadError}
      onRetry={() => {
        reload();
        reloadExamples();
      }}
    />
  );
  // 이미 받은 화면은 다시 불러오기에 실패해도 치우지 않는다. 적던 글이 사라진 것처럼 보인다.
  if (failed && (!examples || !settings)) return failed;
  if (!examples) return <Skeleton rows={4} />;
  const list = examples.filter((e) => ch === "all" || e.channel === ch);
  const own = examples.filter((e) => e.source !== "seed" && e.active).length;
  const seed = examples.filter((e) => e.source === "seed" && e.active).length;
  const voice = settings?.voice;
  /** 요청 하나. 실패하면 이유를 누른 자리(at) 옆에 남긴다. 성공 여부를 돌려준다. */
  const act = async (at: string, fn: () => Promise<unknown>, done?: string) => {
    clear();
    try {
      await fn();
      if (done) showToast(done);
      return true;
    } catch (err) {
      fail(at, `${t("저장하지 못했습니다.")} ${(err as Error).message}`);
      return false;
    }
  };
  const saveVoice = async (at: string, next: Partial<NonNullable<typeof voice>>) => {
    if (!voice) return false;
    // 바뀐 항목만 보낸다. 화면이 아직 받지 못한 지침(방금 승인한 제안)을 예전 값으로 덮지 않는다.
    return act(
      at,
      () => patch("/settings", { voice: { ...next, chosenAt: voice.chosenAt ?? Date.now() } }),
      t("문체를 저장했습니다. 다음 초안부터 적용됩니다."),
    );
  };
  /** 입력을 저장하는 동안 같은 요청과 새 입력을 막는다. */
  const saving = async (what: "guide" | "example", run: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = what;
    setBusy(what);
    try {
      await run();
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };
  const saveGuide = () =>
    saving("guide", async () => {
      if (!voice || !edit) return;
      const { base, text } = edit;
      const done = await act(
        "guide",
        () => patch("/settings", { voice: { guide: text, chosenAt: voice.chosenAt ?? Date.now() }, guideBase: base }),
        t("문체를 저장했습니다. 다음 초안부터 적용됩니다."),
      );
      // 거절됐거나, 응답이 늦는 사이 지침이 또 바뀌었을 수 있다. 응답 뒤의 지침을 받아 맞춘다.
      const mine = done ? { base: text, text } : edit;
      const now = await api<SettingsView>("/settings").catch(() => null);
      setEdit(now ? syncGuide(mine, now.voice.guide) : mine);
      reload();
    });

  return (
    <>
      <header className="page-head workspace-head">
        <div>
          <h1>{t("문체")}</h1>
          <p className="lede">
            {t("초안이 어떤 말투로 쓰일지 정합니다. 프리셋 하나를 고르고, 필요하면 내 지침을 덧붙입니다. 예시 문장은 선택입니다.")}
          </p>
        </div>
      </header>
      {failed}
      {leaveNotice}

      {voice && (
        <div className="card stack gap-14 mb-20">
          <div>
            <div className="row between wrap gap-8 mb-8">
              <h3 className="m-0">{t("프리셋")}</h3>
              <div className="row gap-8">
                <span className="tiny muted">{t("샘플 언어")}</span>
                <div className="lang-seg">
                  {(["ko", "en"] as const).map((l) => (
                    <button key={l} className={sampleLang === l ? "on" : ""} onClick={() => setSampleLang(l)}>
                      {l.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="sample-work">
              <b>{t("같은 작업물, 다른 문체")}</b>
              <span className="muted">
                {SAMPLE_WORK.name}: {t(SAMPLE_WORK.what)}
              </span>
              <div className="facts">
                {SAMPLE_WORK.facts.map((f) => (
                  <span key={f} className="badge">
                    {t(f)}
                  </span>
                ))}
              </div>
            </div>
            <div className="presets">
              {VOICE_PRESETS.map((p) => (
                <div key={p.id} className={`preset ${voice.preset === p.id ? "on" : ""}`}>
                  <button className="preset-pick" onClick={() => void saveVoice(p.id, { preset: p.id })}>
                    <b>{t(p.name)}</b>
                    <span>{t(p.description)}</span>
                  </button>
                  {noteAt(p.id)}
                  <div className="preset-sample">{p.sample[sampleLang]}</div>
                  <button className="ghost sm" onClick={() => setOpenSample(openSample === p.id ? null : p.id)}>
                    {openSample === p.id ? t("지침 닫기") : t("지침 보기")}
                  </button>
                  {openSample === p.id && <div className="sample">{sampleLang === "ko" ? p.ko : p.en}</div>}
                </div>
              ))}
            </div>
          </div>
          <div>
            <h3 className="mb-4">
              {t("내 지침")} <span className="tiny muted">{t("선택 · 프리셋보다 우선")}</span>
            </h3>
            <p className="small muted mb-8">
              {t(
                '글마다 반복해서 고치던 것을 여기 적어 두세요. 예: "링크는 항상 마지막 줄에", "회사 이름은 쓰지 않기", "영어 글에서는 I 대신 we".',
              )}
            </p>
            <textarea
              value={edit?.text ?? voice.guide}
              readOnly={busy === "guide"}
              onChange={(ev) => setEdit({ ...(edit ?? { base: voice.guide }), text: ev.target.value })}
              placeholder={t("비워 두면 프리셋 지침만 씁니다.")}
              className="guide-input"
            />
            {guideDirty && edit?.other !== undefined && (
              <div className="small mt-8" role="status">
                <p className="m-0">{t("다른 곳에서 지침이 바뀌었습니다. 저장하면 위에 적은 내용으로 바뀝니다. 지금 저장된 지침:")}</p>
                <pre className="evidence">{edit.other || t("비어 있음")}</pre>
              </div>
            )}
            <div className="row between wrap gap-8 mt-8">
              <label className="row small gap-6 use-examples-toggle">
                <input
                  type="checkbox"
                  checked={voice.useExamples}
                  onChange={(ev) => void saveVoice("guide", { useExamples: ev.target.checked })}
                />{" "}
                {t("내가 복사한 글을 문체 예시로 프롬프트에 붙이기")}
              </label>
              <button className="primary" disabled={!guideDirty || busy === "guide"} onClick={() => void saveGuide()}>
                {t("지침 저장")}
              </button>
            </div>
            {noteAt("guide")}
          </div>
        </div>
      )}

      {suggestions && suggestions.length > 0 && (
        <div className="card stack gap-10 mb-20 suggestions-card">
          <div>
            <h3 className="m-0">
              {t("지침 제안")} <span className="tiny muted">{t("수정과 버림에서 배운 것 · 승인하면 내 지침에 붙습니다")}</span>
            </h3>
          </div>
          <div className="stack gap-6">
            {suggestions.map((g) => (
              <div key={g.id} className="sugg">
                <div className="min-w-0">
                  <div className="small sugg-rule">{g.rule}</div>
                  <div className="tiny muted">
                    {t(CAT_LABEL[g.category] ?? g.category)} · {t("{n}번 관찰 · 마지막 {when}", { n: g.count, when: relTime(g.updatedAt) })}
                  </div>
                  {noteAt(`s${g.id}`)}
                </div>
                <span className="toolbar">
                  <button
                    className="sm primary"
                    onClick={() => void act(`s${g.id}`, () => post(`/suggestions/${g.id}/accept`), t("지침에 추가했습니다."))}
                  >
                    {t("지침에 추가")}
                  </button>
                  <button className="ghost sm" onClick={() => void act(`s${g.id}`, () => post(`/suggestions/${g.id}/dismiss`))}>
                    {t("무시")}
                  </button>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <LearningPanel />

      <div className="page-head mt-8">
        <div>
          <h2 className="examples-title">
            {t("예시 문장")}{" "}
            <span className="tiny muted">{voice?.useExamples ? t("프롬프트에 참고로 들어감") : t("지금은 프롬프트에 들어가지 않음")}</span>
          </h2>
          <p className="lede small">
            {t(
              "내 예시 {own}개 · 참고 예시 {seed}개. 복사한 초안이 내 예시가 됩니다(금지 표현·이모지 글머리·빈칸 표시·원자료에 없는 수치나 주장·저장소 이름·용어 섞임 같은 점검 경고가 남은 글은 제외). 채널마다 내 예시가 2개 이상이면 그것만 쓰고, 최근 8개까지 남깁니다.",
              { own, seed },
            )}
          </p>
        </div>
        <div className="toolbar">
          <button onClick={() => setAdding((a) => !a)}>{adding ? t("닫기") : t("예시 직접 추가")}</button>
        </div>
      </div>
      {adding && (
        <div className="card stack mb-16">
          <div className="row wrap example-target">
            <select
              value={draft.channel}
              onChange={(ev) => {
                const c = ev.target.value as Channel;
                setDraft({ ...draft, channel: c, lang: channelSpec(c, settings?.customChannels).fixedLang ?? draft.lang });
              }}
            >
              {channelCatalog(settings?.customChannels)
                .map((s) => s.id)
                .map((c) => (
                  <option key={c} value={c}>
                    {channelLabel(c, settings?.customChannels)}
                  </option>
                ))}
            </select>
            <select
              value={draft.lang}
              disabled={Boolean(channelSpec(draft.channel, settings?.customChannels).fixedLang)}
              onChange={(ev) => setDraft({ ...draft, lang: ev.target.value })}
            >
              {Object.keys(LANGS).map((l) => (
                <option key={l} value={l}>
                  {langLabel(l)}
                </option>
              ))}
            </select>
            {channelSpec(draft.channel, settings?.customChannels).hasTitle && (
              <input
                placeholder={t("제목")}
                value={draft.title}
                readOnly={busy === "example"}
                onChange={(ev) => setDraft({ ...draft, title: ev.target.value })}
              />
            )}
          </div>
          <textarea
            placeholder={t("내가 실제로 올렸거나 올리고 싶은 문장")}
            value={draft.body}
            readOnly={busy === "example"}
            onChange={(ev) => setDraft({ ...draft, body: ev.target.value })}
            className="example-input"
          />
          <div>
            <button
              className="primary"
              disabled={!draft.body.trim() || busy === "example"}
              onClick={() =>
                void saving("example", async () => {
                  if (
                    await act(
                      "add",
                      () =>
                        post("/examples", { channel: draft.channel, lang: draft.lang, title: draft.title || undefined, body: draft.body }),
                      t("추가했습니다"),
                    )
                  ) {
                    setDraft({ ...draft, body: "", title: "" });
                    setAdding(false);
                  }
                })
              }
            >
              {t("추가")}
            </button>
            {noteAt("add")}
          </div>
        </div>
      )}
      <div className="chtabs">
        <button className={ch === "all" ? "active" : ""} onClick={() => setCh("all")}>
          {t("전체")}
          <span className="st">{examples.length}</span>
        </button>
        {channelCatalog(settings?.customChannels)
          .map((s) => s.id)
          .map((c) => (
            <button key={c} className={ch === c ? "active" : ""} onClick={() => setCh(c)}>
              {channelLabel(c, settings?.customChannels)}
              <span className="st">{examples.filter((e) => e.channel === c).length || ""}</span>
            </button>
          ))}
      </div>
      {list.length === 0 ? (
        <div className="empty small">{t("이 채널의 예시가 없습니다.")}</div>
      ) : (
        <div className="rows">
          {list.map((e) => (
            <div key={e.id} className="rowi example-row">
              <div className="min-w-0">
                <div className="row wrap gap-6 mb-2">
                  <span className="badge outline">
                    {channelLabel(e.channel, settings?.customChannels)} · {e.lang.toUpperCase()}
                  </span>
                  <span className={`badge ${e.source === "seed" ? "" : "ok"}`}>
                    {e.source === "seed" ? t("참고") : e.source === "edited" ? t("내가 고침") : t("내가 승인")}
                  </span>
                  {!e.active && <span className="badge bad">{t("비활성")}</span>}
                  <span className="tiny muted">
                    {relTime(e.createdAt)}
                    {e.note ? ` · ${e.note}` : ""}
                  </span>
                </div>
                <div className={openId === e.id ? "draft-body mt-6" : "r"} onClick={() => setOpenId(openId === e.id ? null : e.id)}>
                  {e.title ? `${e.title} — ` : ""}
                  {e.body}
                </div>
                {noteAt(`e${e.id}`)}
              </div>
              <div className="toolbar">
                <button
                  className="ghost sm"
                  onClick={() => void act(`e${e.id}`, () => post(`/examples/${e.id}/active`, { active: !e.active }))}
                >
                  {e.active ? t("끄기") : t("켜기")}
                </button>
                <button className="ghost sm danger" onClick={() => void act(`e${e.id}`, () => del(`/examples/${e.id}`))}>
                  {t("삭제")}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Toast msg={toast} />
    </>
  );
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const BucketLine = ({ b }: { b: LearningBucket }) => (
  <span className="mono">
    {t("그대로 {unchanged} · 고친 글 평균 수정량 {edited} · {n}건", {
      unchanged: pct(b.unchangedRate),
      edited: b.avgEditRatio === undefined ? "—" : pct(b.avgEditRatio),
      n: b.copied,
    })}
  </span>
);

/**
 * 검토·복사·게시 확인과 수정량을 함께 보여준다. 수정량 감소만으로 학습 효과를 판단하지 않는다.
 */
function LearningPanel() {
  const { data } = useResource<LearningStats>("/learning/stats", ["drafts", "settings", "examples", "publications", "reviews"]);
  if (!data || (data.copied === 0 && !data.outcomes?.reviewed)) return null;
  const weeks = data.byWeek.slice(-8);
  return (
    <div className="card stack gap-10 mb-20">
      <div>
        <h3 className="m-0">
          {t("검토 결과")} <span className="tiny muted">{t("복사한 초안 {n}건 기준", { n: data.copied })}</span>
        </h3>
        <p className="small muted learning-intro">
          {t("수정량은 실제 복사한 초안만 집계합니다. 링크만 등록한 글과 외부에서의 수정은 포함하지 않습니다.")}{" "}
          {t("수정량은 문체 참고 지표입니다. 수정이 적다고 사실이 정확하거나 시간이 절약됐다는 뜻은 아닙니다.")}
        </p>
      </div>
      {data.outcomes && (
        <div className="stack gap-6">
          <div className="perf-row">
            <b>{t("검토 시작")}</b>
            <span>
              {data.outcomes.reviewed} / {data.outcomes.generated}
            </span>
          </div>
          <div className="perf-row">
            <b>{t("검토한 초안 · 복사 · 게시 확인")}</b>
            <span>
              {data.outcomes.reviewed} · {data.outcomes.prepared} · {data.outcomes.published}
            </span>
          </div>
          <div className="perf-row">
            <b>{t("미완료 · 버림 · 재작성")}</b>
            <span>
              {data.outcomes.unfinished} · {data.outcomes.dropped} · {data.outcomes.regenerations}
            </span>
          </div>
          {data.outcomes.medianReviewSeconds !== undefined && (
            <div className="perf-row">
              <b>{t("복사까지 활성 검토 시간 · 중앙값")}</b>
              <span>{t("{n}초", { n: data.outcomes.medianReviewSeconds })}</span>
            </div>
          )}
          <div className="perf-row">
            <b>{t("사실 오류로 보고한 초안")}</b>
            <span>{data.outcomes.factReports}</span>
          </div>
          {data.outcomes.dropReasons.map((r) => (
            <div className="perf-row small" key={r.reason}>
              <span>{t(REASONS.find(([reason]) => reason === r.reason)?.[1] ?? r.reason)}</span>
              <span>{r.count}</span>
            </div>
          ))}
          <p className="tiny muted">
            {t(
              "검토 기록은 이 기능 적용 이후부터 수집합니다. 시간이 0초인 표본은 시간 중앙값에서 제외합니다. 창이 비활성화된 시간과 외부 편집·게시 시간은 포함하지 않습니다. 직접 작성한 시간과 비교해야 절약 효과를 판단할 수 있습니다.",
            )}
          </p>
        </div>
      )}
      <div className="perf-row">
        <b>{t("전체")}</b>
        <BucketLine b={data} />
      </div>
      {weeks.length > 1 && (
        <div className="stack gap-4">
          <span className="tiny muted">{t("주별")}</span>
          {weeks.map((w) => (
            <div key={w.week} className="perf-row small">
              <span>{w.week}</span>
              <BucketLine b={w} />
            </div>
          ))}
        </div>
      )}
      {data.byStyle.length > 1 && (
        <div className="stack gap-4">
          <span className="tiny muted">{t("문체 설정 버전별 (처음 쓴 순서)")}</span>
          {data.byStyle.map((g, i) => (
            <div key={g.styleKey} className="perf-row small">
              <span>
                {g.styleKey === "unknown" ? t("기록 전") : t("설정 {n}", { n: i + 1 })}
                {g.current ? ` · ${t("지금")}` : ""} <span className="muted">{t("{when}부터", { when: relTime(g.firstAt) })}</span>
              </span>
              <BucketLine b={g} />
            </div>
          ))}
        </div>
      )}
      <span className="tiny muted">
        {t("지침 {lines}줄 · 활성 내 예시 {examples}개", { lines: data.guideLines, examples: data.activeOwnExamples })}
      </span>
    </div>
  );
}
