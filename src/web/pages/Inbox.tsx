import { enabledTargets } from "@core/channels";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { CandidateListItem, JobProgress, ModelAvailability, PrProgress, SettingsView, Source, WeeklyPickView } from "@shared/types";
import {
  channelLabel,
  ErrorState,
  mustHide,
  Section,
  Skeleton,
  StageChip,
  StaleNotice,
  relTime,
  stageOf,
  typeLabel,
  useShowNotice,
} from "../components/ui";
import { ApiError, patch, post, useResource } from "../lib/api";
import { collectError, collectOutcome, collectStarted, type CollectResponse } from "../lib/collect";
import { channelCatalog, channelSpec, type Channel } from "@core/channels";
import { GenerationStatus } from "../components/GenerationStatus";
import { usesOwnClaude } from "@core/own-writer";
import { OwnModelNotice } from "../components/OwnModelNotice";
import { sharedBlockReason, SharedModelNotice } from "../components/SharedModelNotice";
import { Onboarding } from "../components/Onboarding";
import { blogHost, sourceLabel } from "@shared/blog";
import { reasonLine } from "@shared/held";
import { t } from "../i18n";

const OPEN = new Set<JobProgress["status"]>(["pending", "claimed"]);
type Filter = "all" | "review" | "fresh" | "attention" | "deferred" | "archived";
const FILTERS: [Filter, string][] = [
  ["all", "전체"],
  ["review", "검토할 초안"],
  ["fresh", "새 글감"],
  ["attention", "확인 필요"],
  ["deferred", "보류"],
  ["archived", "보관"],
];
/** 판단이 아직 진행 중인 글감은 확인할 것이 아니라 기다릴 것이다. 작업이 끝났는데 결과가 없을 때만 "확인 필요"로 보낸다. */
const category = (c: CandidateListItem, running: Set<number>): Exclude<Filter, "all"> => {
  const key = stageOf(c, running.has(c.id)).key;
  if (key === "working" && running.has(c.id)) return "fresh";
  return key === "published" || key === "dropped" ? "archived" : key === "working" || key === "ask" ? "attention" : key;
};

/** 초안을 부탁했는데 쓰지 않고 끝난 글감 하나의 이유. */
function Unwritten({ story, onClose }: { story: CandidateListItem; onClose: () => void }) {
  const box = useShowNotice(String(story.id));
  return (
    <div className="inline-notice" role="status" ref={box}>
      <span>
        <b>{story.title}</b> · {t("초안을 쓰지 않았습니다.")} {story.judgment?.reasoning.split("\n")[0]}
      </span>
      <Link to={`/c/${story.id}`}>{t("글감 열기")}</Link>
      <button className="ghost sm" aria-label={t("알림 닫기")} onClick={onClose}>
        ×
      </button>
    </div>
  );
}

export default function Inbox() {
  const { data: rows, error, status, reload } = useResource<CandidateListItem[]>("/candidates", ["candidates", "drafts", "publications"]);
  const { data: sources, error: sourceError, status: sourceStatus, reload: reloadSources } = useResource<Source[]>("/sources", ["sources"]);
  const { data: availability, reload: reloadAvailability } = useResource<ModelAvailability>("/model-availability", [
    "keys",
    "settings",
    "jobs",
  ]);
  // 곁들이는 안내라 불러오지 못하면 보이지 않을 뿐, 화면을 막지 않는다.
  const { data: progress } = useResource<PrProgress[]>("/pr-progress", ["candidates", "sources"]);
  const usage = availability?.sharedUsage;
  const blocked = availability?.blocked;
  const quotaFull = Boolean(usage && usage.limit !== null && usage.used >= usage.limit && Date.now() < usage.resetAt);
  // 한도가 초기화되는 시각에 다시 받아 "초안 준비"를 켠다(그 사이 다른 이벤트가 없어도).
  useEffect(() => {
    if (!quotaFull || !usage) return;
    const timer = window.setTimeout(reloadAvailability, Math.max(0, usage.resetAt - Date.now()) + 1000);
    return () => window.clearTimeout(timer);
  }, [quotaFull, usage, reloadAvailability]);
  const { data: settings, error: settingsError, reload: reloadSettings } = useResource<SettingsView>("/settings", ["settings"]);
  const { data: jobs, error: jobsError, reload: reloadJobs } = useResource<JobProgress[]>("/jobs/status", ["jobs"]);
  // 초안 준비를 누른 글감과 그때까지 끝나 있던 마지막 작업, 요청으로 생긴 작업. 여러 개를 잇달아 눌러도 각각의 결과를 알린다.
  const [asked, setAsked] = useState<Record<number, { job: number; queued?: number; judgment?: number | null }>>({});
  const running = useMemo(() => {
    const ids = new Set((jobs ?? []).filter((j) => OPEN.has(j.status)).map((j) => j.candidateId));
    // 요청은 접수됐지만 작업 목록이 아직 예전 것이다. 그 사이 버튼이 "초안 준비"로 돌아가면 눌리지 않은 것처럼 보인다.
    // 목록을 받지 못했으면 기다리지 않는다(버튼이 영영 돌아오지 않게 된다).
    if (!jobsError)
      for (const [key, { queued }] of Object.entries(asked)) {
        const id = Number(key);
        if (queued !== undefined && !jobs?.some((j) => j.candidateId === id && j.id >= queued)) ids.add(id);
      }
    return ids;
  }, [jobs, jobsError, asked]);
  // 한 번 목록에 나왔으면 그 뒤로는 목록만 믿는다. 끝난 작업은 나중에 목록에서 빠질 수 있다.
  useEffect(() => {
    const seen = (id: number, queued?: number) => queued !== undefined && jobs?.some((j) => j.candidateId === id && j.id >= queued);
    if (Object.entries(asked).some(([id, { queued }]) => seen(Number(id), queued)))
      setAsked((before) =>
        Object.fromEntries(
          Object.entries(before).map(([id, from]) => [id, seen(Number(id), from.queued) ? { ...from, queued: undefined } : from]),
        ),
      );
  }, [jobs, asked]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    text: string;
    error?: boolean;
    model?: boolean;
    channels?: boolean;
    collected?: number;
    awaits?: number;
  } | null>(null);
  // 요청한 준비가 끝나면 "요청했습니다" 안내를 지운다. 목록에 뜨는 실패나 완성된 초안과 어긋난다.
  const awaits = message?.awaits;
  const started = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (awaits === undefined) return;
    if (running.has(awaits)) started.current = awaits;
    else if (started.current === awaits) setMessage(null);
  }, [awaits, running]);
  // 재료가 없으면 초안 없이 끝난다. 글감이 말없이 다른 칸으로 옮겨 가면 눌러도 아무 일이 없던 것처럼 보인다.
  // 초안 작업은 판단이 끝나는 순간 함께 생기므로, 요청 뒤 마지막 작업이 끝난 판단이면 초안은 없다.
  const unwritten = (rows ?? []).filter((c) => {
    const from = asked[c.id];
    // 목록이 아직 예전 판단이면 새 이유가 올 때까지 기다린다.
    if (!from || !c.judgment || c.unpublishedDraftCount || c.latestJudgmentId === from.judgment) return false;
    const since = (jobs ?? []).filter((j) => j.candidateId === c.id && j.id > from.job).sort((a, b) => b.id - a.id);
    return since[0]?.kind === "judge" && since[0].status === "done";
  });
  // 준비 요청이 되면 그 글감에 상태가 보이니 화면을 옮기지 않는다.
  const notice = useShowNotice(awaits === undefined ? message : null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [requested, setRequested] = useState<number[]>([]);
  const { data: pick, reload: reloadPick } = useResource<WeeklyPickView | null>("/weekly-pick", [
    "settings",
    "candidates",
    "drafts",
    "jobs",
  ]);
  const [picking, setPicking] = useState(false);
  // 같은 저장소의 이전 주 '진행 중' 글감을 펼친 저장소.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const collectable = (sources ?? []).filter((s) => s.enabled && s.targets.length && ["github", "blog"].includes(s.kind));
  const onlyBlogs = collectable.length > 0 && collectable.every((s) => s.kind === "blog");
  const unread = collectable.some((s) => s.lastError);
  const latestPoll = Math.max(0, ...collectable.map((s) => s.lastPolledAt ?? 0));
  const counts = useMemo(() => {
    const result = { all: 0, review: 0, fresh: 0, attention: 0, deferred: 0, archived: 0 };
    for (const c of rows ?? []) {
      const key = category(c, running);
      result[key]++;
      if (key !== "archived") result.all++;
    }
    return result;
  }, [rows, running]);
  const visible = useMemo(
    () =>
      (rows ?? [])
        .filter(
          (c) =>
            (filter === "all" ? category(c, running) !== "archived" : category(c, running) === filter) &&
            `${c.title} ${c.repo}`.toLowerCase().includes(query.trim().toLowerCase()),
        )
        .sort(
          (a, b) =>
            Number(category(b, running) === "review") - Number(category(a, running) === "review") ||
            (b.judgment?.total ?? -1) - (a.judgment?.total ?? -1) ||
            b.updatedAt - a.updatedAt,
        ),
    [rows, filter, query, running],
  );

  async function collect() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await post<CollectResponse>("/collect");
      const outcome = collectOutcome(result);
      if (!outcome) {
        // 저장소가 많아 뒤에서 계속 확인한다. 끝나면 글감 목록과 소스 상태가 자동으로 바뀐다.
        setMessage({ text: collectStarted(), error: false });
        return;
      }
      const { failed, count } = outcome;
      setMessage({
        text: failed
          ? t("일부 소스를 확인하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.")
          : count
            ? t("새 변경 {n}건을 가져왔습니다. 아래에서 글감을 골라보세요.", { n: count })
            : t("확인을 마쳤습니다. 새로 가져올 변경은 없습니다."),
        error: failed,
        collected: failed ? 0 : count,
      });
      reload();
      reloadSources();
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        // The POST may have been accepted. Read back state without repeating it.
        reload();
        reloadSources();
        reloadPick();
      }
      setMessage({
        text: collectError(err),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }
  async function judge(id: number) {
    if (settingsError || !settings) {
      setMessage({ text: t("모델 설정을 확인할 수 없습니다. 설정을 다시 불러온 뒤 시도해 주세요."), error: true, model: true });
      return;
    }
    if (!enabledTargets(settings.channelLangs, settings.customChannels).length) {
      setMessage({ text: t("초안을 만들 채널과 언어를 먼저 선택해 주세요."), error: true, channels: true });
      return;
    }
    if (settings.llm.credentialsConfigured === false) {
      setMessage({
        text: t("초안을 만들기 전에 모델 설정에서 API 키를 등록하거나 로컬 에이전트를 선택해 주세요."),
        error: true,
        model: true,
      });
      return;
    }
    const from = {
      job: Math.max(0, ...(jobs ?? []).filter((j) => j.candidateId === id && !OPEN.has(j.status)).map((j) => j.id)),
      judgment: (rows ?? []).find((c) => c.id === id)?.latestJudgmentId,
    };
    setRequested((ids) => [...ids, id]);
    setMessage(null);
    started.current = undefined;
    try {
      // 누른 사람은 초안을 기다린다. 점수가 기준보다 낮아도 하나는 쓰게 한다.
      const { jobs: queued } = await post<{ jobs?: number[] }>("/candidates/judge", { ids: [id], draft: true });
      setAsked((before) => ({ ...before, [id]: { ...from, queued: queued?.[0] } }));
      setMessage({
        text: t("초안 준비를 요청했습니다. 결과가 도착하면 목록이 갱신됩니다. 오래 기다리면 글감을 열어 상태를 확인해 주세요."),
        awaits: id,
      });
      reload();
      reloadJobs();
    } catch (err) {
      // 공유 모델 한도(429)나 비공개 저장소라 거절된 요청(409)은 연결 문제가 아니다. 모델 설정(개인 키·로컬 워커)으로 안내한다.
      setMessage({
        text: `${t("요청하지 못했습니다.")} ${(err as Error).message}`,
        error: true,
        model: err instanceof ApiError && [409, 429].includes(err.status),
      });
    } finally {
      setRequested((ids) => ids.filter((value) => value !== id));
    }
  }

  async function choosePick(again: boolean) {
    setPicking(true);
    setMessage(null);
    try {
      const next = await post<WeeklyPickView | null>("/weekly-pick", again ? { again: true } : {});
      if (!next) setMessage({ text: t("고를 글감이 없습니다. 새 변경을 가져온 뒤 다시 시도해 주세요.") });
      else if (again && next.candidateId === pick?.candidateId) setMessage({ text: t("다른 후보가 없어 지금 글감을 유지합니다.") });
      reloadPick();
    } catch (err) {
      setMessage({
        text: `${t("이번 주 한 편을 고르지 못했습니다.")} ${(err as Error).message}`,
        error: true,
        model: err instanceof ApiError && err.status === 429,
      });
    } finally {
      setPicking(false);
    }
  }

  const reloadList = () => {
    reload();
    reloadSources();
  };
  if (mustHide({ data: rows, error, status }) || mustHide({ data: sources, error: sourceError, status: sourceStatus }))
    return <ErrorState title={t("글감을 불러오지 못했습니다")} message={error ?? sourceError!} onRetry={reloadList} />;
  if (!rows || !sources) return <Skeleton rows={4} />;
  const recommended = visible.find((c) => !running.has(c.id) && ["review", "fresh"].includes(category(c, running)));
  const firstDraft = visible.find((c) => category(c, running) === "review");
  const firstPreparation = !rows.some((c) => c.status === "published" || c.status === "drafted" || c.unpublishedDraftCount);
  const firstUse = rows.length === 0;
  // 복사만 하고 게시 기록이 없는 글감. 게시했다면 링크를 남겨야 성과를 볼 수 있다.
  const awaiting = rows.filter((c) => c.awaitingPublication && c.status !== "dropped");
  const notifyTip = settings && !settings.ui?.notifyTipDismissedAt && !(settings.notify?.weekly && settings.notify.discordWebhookSet);
  // 같은 저장소·같은 상태의 주간 '진행 중' 글감은 가장 최근 것만 보인다. 검토할 초안이 있는 글감은 접지 않는다.
  const foldKey = (c: CandidateListItem) =>
    c.type === "in-progress" && category(c, running) !== "review" ? `${c.repo}\u0000${category(c, running)}` : null;
  const newestInGroup = new Map<string, CandidateListItem>();
  for (const c of visible) {
    const key = foldKey(c);
    if (key && (newestInGroup.get(key)?.updatedAt ?? -1) < c.updatedAt) newestInGroup.set(key, c);
  }
  const olderOf = (c: CandidateListItem) => {
    const key = foldKey(c);
    return key && newestInGroup.get(key)?.id === c.id ? visible.filter((o) => o.id !== c.id && foldKey(o) === key).length : 0;
  };
  const hiddenOlder = (c: CandidateListItem) => {
    const key = foldKey(c);
    return key !== null && newestInGroup.get(key)?.id !== c.id && !expanded.has(key) && !query;
  };
  // 판단이 '추가 근거 필요'로 본 낮은 점수 글감은 접어 둔다.
  const lowScore = (c: CandidateListItem) => stageOf(c).key === "ask" && (c.judgment?.total ?? 0) < (settings?.deferThreshold ?? 4);
  const row = (c: CandidateListItem) => (
    <article className="story-row" key={c.id}>
      <div className="story-content">
        <div className="story-meta">
          <span>{sourceLabel(c.repo)}</span>
          <span>·</span>
          <span>{typeLabel(c.type)}</span>
          <span>· {relTime(c.updatedAt)}</span>
          {olderOf(c) > 0 && !query && (
            <button
              className="ghost sm"
              aria-expanded={expanded.has(foldKey(c)!)}
              onClick={() =>
                setExpanded((prev) => {
                  const key = foldKey(c)!;
                  const next = new Set(prev);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                })
              }
            >
              {expanded.has(foldKey(c)!) ? t("이전 주 접기") : t("이전 주 {n}개", { n: olderOf(c) })}
            </button>
          )}
        </div>
        <Link className="story-title" to={`/c/${c.id}`}>
          {c.title}
        </Link>
        <p>
          {(category(c, running) === "review" &&
            c.draftPreview &&
            `${channelLabel(c.draftPreview.channel, settings?.customChannels)}: ${c.draftPreview.text}`) ||
            reasonLine(c.judgment?.reasoning, Boolean(c.unpublishedDraftCount) || ["drafted", "published"].includes(c.status)) ||
            c.evidence.highlights?.[0] ||
            (c.unpublishedDraftCount || ["drafted", "published"].includes(c.status) ? t("이 글감으로 글을 쓴 적이 있습니다.") : "") ||
            (blogHost(c.repo) !== undefined
              ? t("이 글의 요점을 찾아 소개 글 초안으로 정리할 수 있어요.")
              : t("이 변화에서 알릴 만한 내용을 찾아 초안으로 정리할 수 있어요."))}
        </p>
      </div>
      <div className="story-actions">
        <StageChip stage={stageOf(c, running.has(c.id))} />
        {c.judgment && (
          <span className="story-score" title={t("설정한 판단 기준의 가중 합계")}>
            {t("추천점수 {n}", { n: c.judgment.total })}
          </span>
        )}
        <div className="toolbar">
          {stageOf(c, running.has(c.id)).key === "fresh" && (
            <button
              className="sm"
              // 작업 목록이 오기 전에는 이미 준비 중인지 모른다. 새로고침 직후 켜져 보이면 같은 글감을 또 누르게 된다.
              disabled={requested.includes(c.id) || Boolean(blocked) || quotaFull || (!jobs && !jobsError)}
              title={
                blocked
                  ? sharedBlockReason(blocked)
                  : quotaFull
                    ? t("오늘 공유 모델 실행 한도에 도달했습니다. 모델 설정에서 개인 키나 로컬 워커를 쓸 수 있습니다.")
                    : undefined
              }
              onClick={() => void judge(c.id)}
            >
              {requested.includes(c.id) ? t("요청 중…") : t("초안 준비")}
            </button>
          )}
          <Link className="btn sm" to={`/c/${c.id}`}>
            {category(c, running) === "review" ? t("초안 검토") : t("자세히 보기")}
            <span aria-hidden> →</span>
          </Link>
        </div>
      </div>
    </article>
  );
  const prHint = progress?.length ? (
    <ul className="pr-progress">
      {progress.slice(0, 3).map((p) => (
        <li key={p.repo}>
          {t("{repo}: 최근 7일에 병합된 PR {n}개. 7일 안에 {m}개가 더 쌓이면 글감이 생깁니다.", { repo: p.repo, n: p.merged, m: p.needed })}
        </li>
      ))}
    </ul>
  ) : null;
  return (
    <>
      {(error || sourceError) && <StaleNotice onRetry={reloadList} />}
      <header className="page-head workspace-head">
        <div>
          <h1>{t("글감")}</h1>
          <p className="lede">
            {firstUse
              ? t("작은 변화도, 전할 이야기가 됩니다.")
              : counts.review
                ? t("검토할 초안 {n}개가 준비되어 있어요.", { n: counts.review })
                : counts.fresh
                  ? t("새 글감 {n}개 중 알리고 싶은 변화를 골라보세요.", { n: counts.fresh })
                  : t("모아둔 이야기를 살펴보고 다음 게시글을 준비하세요.")}
          </p>
        </div>
        {!firstUse && (
          <div className="toolbar">
            {collectable.length > 0 && (
              <button disabled={busy} onClick={() => void collect()}>
                {busy ? t("변경 가져오는 중…") : t("새 변경 가져오기")}
              </button>
            )}
            {firstDraft && (
              <Link className="btn primary" to={`/c/${firstDraft.id}`}>
                {t("초안 검토하기")} <span aria-hidden>→</span>
              </Link>
            )}
          </div>
        )}
      </header>
      {unwritten.map((c) => (
        <Unwritten
          key={c.id}
          story={c}
          onClose={() => setAsked((before) => Object.fromEntries(Object.entries(before).filter(([id]) => Number(id) !== c.id)))}
        />
      ))}
      {message && (
        <div className={`inline-notice ${message.error ? "is-error" : ""}`} role={message.error ? "alert" : "status"} ref={notice}>
          {/* 가져온 변경이 아직 글감이 되지 않았으면 고르라고 하지 않는다. */}
          <span>{message.collected && firstUse ? t("새 변경 {n}건을 가져왔습니다.", { n: message.collected }) : message.text}</span>
          {message.error &&
            (message.model ? (
              <>
                <Link to="/settings?tab=model">{t("모델 설정")}</Link>
                {(settingsError || !settings) && <button onClick={reloadSettings}>{t("설정 다시 불러오기")}</button>}
              </>
            ) : message.channels ? (
              <Link to="/settings?tab=channels">{t("채널 선택하기")}</Link>
            ) : (
              <Link to="/connectors">{t("연결 확인")}</Link>
            ))}
          <button className="ghost sm" aria-label={t("알림 닫기")} onClick={() => setMessage(null)}>
            ×
          </button>
        </div>
      )}
      <GenerationStatus onChange={reload} candidateTitles={Object.fromEntries((rows ?? []).map((c) => [c.id, c.title]))} compact />
      <SharedModelNotice block={blocked} />
      {settings && usesOwnClaude(settings.llm) && (
        <OwnModelNotice compact provider={settings.llm.provider === "anthropic" ? "anthropic" : "local-agent"} />
      )}
      {firstPreparation && settings && (
        <div className="card mb-14">
          <label className="field">
            <span>{t("첫 게시 채널 · 하나부터 시작하세요")}</span>
            <select
              aria-label={t("첫 게시 채널")}
              value={
                enabledTargets(settings.channelLangs, settings.customChannels).length === 1
                  ? enabledTargets(settings.channelLangs, settings.customChannels)[0].channel
                  : ""
              }
              disabled={busy}
              onChange={async (ev) => {
                const channel = ev.target.value as Channel;
                if (!channel) return;
                setBusy(true);
                try {
                  await patch("/settings", {
                    channelLangs: { [channel]: [channelSpec(channel, settings.customChannels).fixedLang ?? settings.ui?.locale ?? "ko"] },
                  });
                  reloadSettings();
                } catch (err) {
                  setMessage({ text: (err as Error).message, error: true, channels: true });
                } finally {
                  setBusy(false);
                }
              }}
            >
              <option value="" disabled>
                {t("채널 선택")}
              </option>
              {channelCatalog(settings.customChannels).map((spec) => (
                <option key={spec.id} value={spec.id}>
                  {channelLabel(spec.id, settings.customChannels)}
                </option>
              ))}
            </select>
          </label>
          {enabledTargets(settings.channelLangs, settings.customChannels).length === 1 &&
            !channelSpec(enabledTargets(settings.channelLangs, settings.customChannels)[0].channel, settings.customChannels).fixedLang && (
              <label className="field">
                <span>{t("첫 게시 언어")}</span>
                <select
                  aria-label={t("첫 게시 언어")}
                  value={enabledTargets(settings.channelLangs, settings.customChannels)[0].lang}
                  disabled={busy}
                  onChange={async (ev) => {
                    const lang = ev.target.value,
                      channel = enabledTargets(settings.channelLangs, settings.customChannels)[0].channel;
                    setBusy(true);
                    try {
                      await patch("/settings", { channelLangs: { [channel]: [lang] } });
                      reloadSettings();
                    } catch (err) {
                      setMessage({ text: (err as Error).message, error: true, channels: true });
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {[...new Set([enabledTargets(settings.channelLangs, settings.customChannels)[0].lang, "ko", "en"])].map((lang) => (
                    <option key={lang} value={lang}>
                      {lang.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
            )}
          <p className="tiny muted">{t("프로젝트 하나와 초안 하나를 먼저 완성한 뒤, 설정에서 다른 채널을 추가할 수 있습니다.")}</p>
        </div>
      )}
      {!firstUse && !query && filter === "all" && pick && (
        <div className="next-action weekly-pick">
          <div>
            <h2>{t("이번 주 한 편")}</h2>
            <b>{pick.title}</b>
            <p className="small muted">
              {pick.reason || t("이번 주에 알리기 좋은 글감으로 골랐습니다.")}
              {pick.total !== undefined && ` · ${t("추천점수 {n}", { n: pick.total })}`}
            </p>
            <p className="tiny muted">
              {pick.posted
                ? t("이번 주 한 편을 게시했어요. 다음 주 월요일에 새로 고릅니다.")
                : pick.draft?.status === "copied"
                  ? t("복사했어요. 게시했다면 글감에서 링크를 남겨 주세요.")
                  : pick.draft
                    ? t("{channel} 초안이 준비되어 있어요. 확인하고 복사해 게시하세요.", {
                        channel: channelLabel(pick.draft.channel, settings?.customChannels),
                      })
                    : pick.preparing
                      ? t("초안을 준비하고 있어요. 잠시 뒤 이 자리에서 열 수 있습니다.")
                      : t("초안이 아직 없습니다. 글감을 열어 초안을 쓰세요.")}
            </p>
          </div>
          <div className="toolbar">
            <button className="ghost sm" disabled={picking} onClick={() => void choosePick(true)}>
              {picking ? t("고르는 중…") : t("다른 글감으로")}
            </button>
            <Link className="btn primary" to={pick.draft ? `/c/${pick.candidateId}?draft=${pick.draft.id}` : `/c/${pick.candidateId}`}>
              {pick.draft && !pick.posted && pick.draft.status !== "copied" ? t("초안 검토하기") : t("글감 열기")}{" "}
              <span aria-hidden>→</span>
            </Link>
          </div>
        </div>
      )}
      {!firstUse && !query && filter === "all" && !pick && (recommended || rows.length > 0) && (
        <div className="next-action">
          <div>
            <h2>{t("이번 주 한 편")}</h2>
            {recommended && <b>{recommended.title}</b>}
            <p className="small muted">
              {t("쌓인 글감 중 이번 주에 올릴 하나를 고르고 초안 하나를 준비합니다. 매주 월요일 아침에도 자동으로 고릅니다.")}
            </p>
          </div>
          <div className="toolbar">
            {recommended && (
              <Link className="btn" to={`/c/${recommended.id}`}>
                {t("추천 글감 열기")}
              </Link>
            )}
            <button className="primary" disabled={picking} onClick={() => void choosePick(false)}>
              {picking ? t("고르는 중…") : t("이번 주 한 편 고르기")}
            </button>
          </div>
        </div>
      )}
      {!firstUse && awaiting.length > 0 && (
        <div className="inline-notice" role="status">
          <span>
            {t("복사한 글 {n}개를 게시했나요? 게시했다면 링크를 남겨야 반응과 성과를 볼 수 있어요.", { n: awaiting.length })}{" "}
            {awaiting.slice(0, 3).map((c, i) => (
              <span key={c.id}>
                {i > 0 && " · "}
                <Link to={`/c/${c.id}`}>{c.title}</Link>
              </span>
            ))}
          </span>
        </div>
      )}
      {!firstUse && notifyTip && (
        <div className="inline-notice" role="status">
          <span>{t("매주 월요일 '이번 주 한 편'과 게시 확인을 Discord로 받아볼 수 있어요.")}</span>
          <Link to="/settings?tab=notify">{t("알림 설정")}</Link>
          <button
            className="ghost sm"
            aria-label={t("알림 닫기")}
            onClick={async () => {
              try {
                await patch("/settings", { ui: { notifyTipDismissedAt: Date.now() } });
                reloadSettings();
              } catch (err) {
                setMessage({ text: (err as Error).message, error: true });
              }
            }}
          >
            ×
          </button>
        </div>
      )}
      {firstUse ? (
        <>
          <Onboarding rows={rows} sources={sources} settings={settings} />
          {collectable.length > 0 && (
            <div className="next-action">
              <div>
                {!latestPoll ? (
                  <>
                    <h2>{t("연결 준비가 끝났어요")}</h2>
                    <p>{t("최근 변경을 가져와 첫 글감을 찾아보세요.")}</p>
                  </>
                ) : (
                  <>
                    <h2>
                      {unread
                        ? t("연결한 소스를 읽지 못했어요")
                        : onlyBlogs
                          ? t("아직 가져올 블로그 글이 없어요")
                          : t("아직 글감이 될 변경이 없어요")}
                    </h2>
                    <p>
                      {unread
                        ? t("연결 관리에서 이유를 확인한 뒤 다시 시도해 주세요.")
                        : onlyBlogs
                          ? t(
                              "연결한 블로그의 피드에 글이 없습니다. 글을 올린 뒤 다시 확인해 주세요. 이미 올린 글이 있다면 블로그 설정에서 RSS 공개 여부를 확인해 주세요.",
                            )
                          : t(
                              "최근 14일의 릴리스, 최근 7일에 병합된 PR 3개 이상, PR 없이 올린 커밋 5개 이상, 최근 30일의 블로그 글이 글감이 됩니다. 오래 쉰 저장소라면 README를 새로 쓰거나 고쳐 올려 보세요. 소개 글감이 생깁니다.",
                            )}
                    </p>
                    {prHint}
                    <Link to="/connectors">{unread ? t("연결 확인") : t("다른 저장소나 블로그 연결")}</Link>
                  </>
                )}
              </div>
              <button className="primary" disabled={busy} onClick={() => void collect()}>
                {busy ? t("변경 가져오는 중…") : latestPoll ? t("다시 확인하기") : t("첫 글감 가져오기 →")}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="inbox-controls">
            <div className="filter-strip" role="group" aria-label={t("글감 상태 필터")}>
              {FILTERS.map(([key, label]) => (
                <button key={key} aria-pressed={filter === key} className={filter === key ? "active" : ""} onClick={() => setFilter(key)}>
                  {t(label)}
                  <span>{counts[key]}</span>
                </button>
              ))}
            </div>
            <label className="search-field">
              <span className="sr-only">{t("글감 제목 또는 저장소 검색")}</span>
              <input
                type="search"
                placeholder={t("제목 또는 저장소 검색")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>
          <div className="list-meta">
            <span>{t("{n}개 글감", { n: visible.length })}</span>
            <span>
              {settings?.watch.mode === "auto" ? t("자동 준비 켜짐") : t("선택한 글감만 초안 준비")}
              {latestPoll ? ` · ${t("마지막 수집 {when}", { when: relTime(latestPoll) })}` : ""}
            </span>
          </div>
          {filter === "all" && !query && prHint}
          {visible.length === 0 ? (
            <div className="state-panel">
              <span className="state-symbol" aria-hidden>
                ⌕
              </span>
              <h2>{query ? t("검색 결과가 없어요") : t("이 상태의 글감은 아직 없어요")}</h2>
              <p>{query ? t("다른 검색어를 입력하거나 필터를 초기화해 보세요.") : t("다른 글감을 살펴보거나 새 변경을 가져와 보세요.")}</p>
              <button
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                {t("전체 글감 보기")}
              </button>
            </div>
          ) : (
            (filter === "all"
              ? FILTERS.filter(([key]) => !["all", "archived"].includes(key))
              : FILTERS.filter(([key]) => key === filter)
            ).map(([key, label]) => {
              const items = visible.filter((c) => category(c, running) === key);
              if (!items.length) return null;
              return (
                <Section key={key} title={t(label)} count={items.filter((c) => !hiddenOlder(c)).length}>
                  <div className="story-list">{items.filter((c) => !hiddenOlder(c) && !(key === "attention" && lowScore(c))).map(row)}</div>
                  {key === "attention" && items.some(lowScore) && (
                    <details className="low-score">
                      <summary>
                        {t("점수가 낮은 글감 {n}개 · 추가 근거가 생기면 다시 판단합니다", {
                          n: items.filter((c) => lowScore(c) && !hiddenOlder(c)).length,
                        })}
                      </summary>
                      <div className="story-list">{items.filter((c) => lowScore(c) && !hiddenOlder(c)).map(row)}</div>
                    </details>
                  )}
                </Section>
              );
            })
          )}
        </>
      )}
    </>
  );
}
