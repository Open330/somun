import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { enabledTargets, channelSpec, targetKey, type Channel } from "@core/channels";
import { DEFAULT_DRAFT_MODEL } from "@core/models";
import { voicePreset } from "@core/voice";
import type { CandidateDetail, Draft, JobProgress, Judgment, KeyStatus, ModelAvailability, SettingsView } from "@shared/types";
import {
  channelLabel,
  typeLabel,
  ChannelIcon,
  ErrorState,
  mustHide,
  StaleNotice,
  Menu,
  Meter,
  Skeleton,
  StageChip,
  activeOverride,
  Toast,
  fmtDate,
  stageOf,
  useAppToast,
  useToast,
  useShowNotice,
} from "../components/ui";
import { GenerationStatus } from "../components/GenerationStatus";
import { usesOwnClaude } from "@core/own-writer";
import { OwnModelNotice } from "../components/OwnModelNotice";
import { sharedBlockReason, SharedModelNotice } from "../components/SharedModelNotice";
import { useUnsavedGuard } from "../components/UnsavedGuard";
import { post, useResource } from "../lib/api";
import DraftPanel from "./candidate/DraftPanel";
import ProfileBlock from "./candidate/ProfileBlock";
import VideoBlock from "./candidate/VideoBlock";
import LaunchCheckBlock from "./candidate/LaunchCheckBlock";
import NotFound from "./NotFound";
import { blogHost, sourceLabel } from "@shared/blog";
import { t } from "../i18n";

const decisionLabel = (decision: Judgment["decision"] | NonNullable<Judgment["overriddenDecision"]>) =>
  decision === "drop" ? t("보관") : decision === "draft" ? t("초안") : decision === "defer" ? t("보류") : t("추가 근거 필요");

/**
 * 글감 하나.
 * 머리: 제목, 단계, 각도(한 문장), 판단 미터, 동작.
 * 초안 검토·수정과 직접 게시·링크 기록을 먼저 배치하고, 근거는 보조 영역에서 확인한다.
 * 다시 쓰기는 지침을 붙일 수 있고 이전 판을 남긴다.
 */
export default function Candidate() {
  const { id } = useParams<{ id: string }>();
  const cid = Number(id);
  const [searchParams] = useSearchParams();
  const requestedDraftId = Number(searchParams.get("draft")) || undefined;
  const validId = Number.isInteger(cid) && cid > 0;
  const { data, error, status, reload } = useResource<CandidateDetail>(validId ? `/candidates/${cid}` : null, [
    "candidates",
    "drafts",
    "publications",
    // 본인 키를 넣으면 비공개 저장소라 막혔던 버튼이 풀린다.
    "settings",
  ]);
  const { data: availability } = useResource<ModelAvailability>("/model-availability", ["keys", "settings"]);
  const { data: settings, error: settingsError, reload: reloadSettings } = useResource<SettingsView>("/settings", ["settings"]);
  const { data: keys } = useResource<KeyStatus[]>("/keys", ["keys"]);
  const [jobs, setJobs] = useState<JobProgress[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const [profileUnsaved, setProfileUnsaved] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  // 초안은 주소의 ?draft만 바뀌어도 사라지고, 프로필 칸은 글감을 옮길 때 사라진다.
  const leaveNotice = useUnsavedGuard(unsaved || profileUnsaved, unsaved);
  const [generationNotice, showGenerationNotice] = useState<{ text: string; error?: boolean; channels?: boolean; plain?: boolean } | null>(
    null,
  );
  const generationBox = useShowNotice(generationNotice?.error ? generationNotice : null);
  const preparing = jobs.some((job) => job.candidateId === cid && (job.status === "pending" || job.status === "claimed"));
  // 요청한 준비가 끝나면 "요청했습니다" 안내를 지운다. 바로 아래에 뜨는 실패나 완성된 초안과 어긋난다.
  const wasPreparing = useRef(false);
  useEffect(() => {
    if (wasPreparing.current && !preparing) showGenerationNotice((notice) => (notice?.error ? notice : null));
    wasPreparing.current = preparing;
  }, [preparing]);
  const switchDraft = (change: () => void) => {
    if (!unsaved || window.confirm(t("저장하지 않은 수정 내용이 있습니다. 내용을 버리고 이동할까요?"))) change();
  };
  const [tab, setTab] = useState<string | null>(null); // channel
  const [langByCh, setLangByCh] = useState<Record<string, string>>({});
  const [toast, showToast] = useToast();
  const showAppToast = useAppToast();
  // 지금 보이는 글감. 글감을 옮겨도 이 화면과 알림은 그대로 남고, 목록이나 설정으로 떠나면 null이다.
  const shownCid = useRef<number | null>(cid);
  useEffect(() => {
    shownCid.current = cid;
    showGenerationNotice(null);
    return () => {
      shownCid.current = null;
    };
  }, [cid]);

  const draftsByTarget = useMemo(() => {
    const m = new Map<string, Draft[]>();
    for (const d of data?.drafts ?? []) {
      const k = targetKey(d.channel, d.lang);
      m.set(k, [...(m.get(k) ?? []), d]);
    }
    return m;
  }, [data?.drafts]);
  const targets = useMemo(() => {
    const enabled = enabledTargets(settings?.channelLangs ?? {}, settings?.customChannels);
    const fromDrafts = [...draftsByTarget.keys()].map((k) => {
      const [channel, lang] = k.split(":");
      return { channel: channel as Channel, lang };
    });
    const seen = new Set<string>();
    return [...enabled, ...fromDrafts].filter((x) => {
      const k = targetKey(x.channel, x.lang);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [draftsByTarget, settings?.channelLangs, settings?.customChannels]);
  // 채널 단위 탭. 언어는 채널 안에서 고른다 (활성 언어가 둘 이상일 때만 토글이 보인다).
  const channels = useMemo(() => [...new Set(targets.map((x) => x.channel))], [targets]);
  const langsOf = (ch: Channel) => targets.filter((x) => x.channel === ch).map((x) => x.lang);
  const initializedCandidate = useRef<string | null>(null);
  useEffect(() => {
    if (!data || data.candidate.id !== cid || (!settings && !settingsError) || !channels.length) return;
    if (initializedCandidate.current === `${cid}:${requestedDraftId ?? ""}` && tab && channels.includes(tab as Channel)) return;
    const latest = targets.map((target) => ({
      ...target,
      draft: [...(draftsByTarget.get(targetKey(target.channel, target.lang)) ?? [])]
        .sort((a, b) => b.version - a.version)
        .find((d) => d.status !== "dropped"),
    }));
    const requested = data.drafts.find((d) => d.id === requestedDraftId);
    const first =
      (requested && targets.find((target) => target.channel === requested.channel && target.lang === requested.lang)) ??
      latest.find((target) => target.draft && !data.publications.some((p) => p.draftId === target.draft!.id)) ??
      latest.find((target) => target.draft) ??
      targets[0];
    setTab(first.channel);
    setLangByCh({ [first.channel]: first.lang });
    initializedCandidate.current = `${cid}:${requestedDraftId ?? ""}`;
  }, [cid, requestedDraftId, data, settings, settingsError, channels, tab, targets, draftsByTarget]);

  if (!validId || status === 404) return <NotFound what="candidate" />;
  if (error && mustHide({ data, error, status }))
    return <ErrorState title={t("글감을 열지 못했습니다")} message={error} onRetry={reload} />;
  if (!data) return <Skeleton rows={6} />;
  const { candidate: c, judgments, publications, profile, told, consistency } = data;
  const j = judgments[0];
  const e = c.evidence;
  // 비공개 저장소는 어디서 접속해도 막히므로 먼저 알린다.
  const block = data.sharedBlocked ?? availability?.blocked;
  const blocked = block && sharedBlockReason(block);
  const stage = stageOf({ ...c, judgment: j, unpublishedDraftCount: data.unpublishedDraftCount }, preparing);
  // 블로그 글에는 README·데모·제품 프로필이 없다. 저장소용 안내를 보이지 않는다.
  const isBlog = blogHost(c.repo) !== undefined;
  const reasoning = j?.reasoning,
    angle = j?.angle;
  const override = activeOverride(c.status, j);
  const decision = override ?? j?.decision;
  // 점수가 기준보다 낮아도 직접 시킨 초안은 이미 있다. 그 옆에 "그래도 초안 쓰기"를 두면 초안이 아직 없는 것처럼 보인다.
  const lowScoreDraft = Boolean(
    j && !override && ["ask", "defer"].includes(j.decision) && data.drafts.some((draft) => draft.status !== "dropped"),
  );
  // 서버가 거절할 초안 버튼은 보이지 않는다. 소개 글은 변경이 없어도 쓸 수 있다.
  const nothingNew = Boolean(data.nothingToAnnounce);
  const rewritable = (key: string | null) => !data.nothingToAnnounce || (key !== null && data.nothingToAnnounce.rewritable.includes(key));
  // 찾은 변경이 모두 원자료에 없는 수치라 빠졌다. 새 변경을 기다릴 일이 아니라 원자료를 고칠 일이다.
  const allUnverified = nothingNew && Boolean(e.unverifiedHighlights?.length);
  const curLangs = tab ? langsOf(tab as Channel) : [];
  const curLang = tab ? (langByCh[tab] && curLangs.includes(langByCh[tab]) ? langByCh[tab] : curLangs[0]) : undefined;
  const current = tab && curLang ? { channel: tab as Channel, lang: curLang } : null;
  const curKey = current ? targetKey(current.channel, current.lang) : null;

  // 응답을 기다리는 사이 이 글감을 떠났으면, 결과에 글감 제목을 붙여 지금 보이는 화면에 알린다.
  const tell = (message: string) => {
    if (shownCid.current === cid) showToast(message);
    else (shownCid.current === null ? showAppToast : showToast)(`${c.title} — ${message}`);
  };
  // 초안 요청 안내는 그 글감에만 보인다. 떠난 뒤의 안내는 제목을 붙여 알린다.
  const setGenerationNotice = (notice: typeof generationNotice) => {
    if (shownCid.current === cid) showGenerationNotice(notice);
    else if (notice) tell(notice.text);
  };
  // 메뉴는 실패를 메뉴 옆에 보인다. 이 글감을 떠난 뒤의 실패만 알림으로 보낸다.
  const decide = async (path: string, body: unknown, done: string) => {
    try {
      await post(`/candidates/${cid}/${path}`, body);
    } catch (err) {
      if (shownCid.current === cid) throw err;
      tell(`${t("작업을 완료하지 못했습니다.")} ${(err as Error).message}`);
      return;
    }
    tell(done);
  };
  const canGenerate = () => {
    if (settingsError || !settings) {
      setGenerationNotice({ text: t("모델 설정을 확인할 수 없습니다. 설정을 다시 불러온 뒤 시도해 주세요."), error: true });
      return false;
    }
    if (settings.llm.credentialsConfigured === false) {
      setGenerationNotice({ text: t("초안을 만들기 전에 모델 설정에서 API 키를 등록하거나 로컬 에이전트를 선택해 주세요."), error: true });
      return false;
    }
    return true;
  };
  const redraft = async (ts: { channel: Channel; lang: string }[], instruction?: string, key = "draft", introduction?: boolean) => {
    if (!canGenerate()) return false;
    setBusy(key);
    setGenerationNotice(null);
    try {
      const r = await post<{ started?: string; [key: string]: unknown }>(`/candidates/${cid}/redraft`, {
        targets: ts,
        instruction,
        introduction,
      });
      const results = Object.values(r).filter(
        (value): value is { error?: string; queued?: boolean } => typeof value === "object" && value !== null,
      );
      const failure = results.find((value) => value.error);
      if (failure) throw new Error(failure.error);
      if (r?.started || results.some((value) => value.queued)) {
        const requested = t("초안 준비를 요청했습니다. 진행 상태에서 대기·완료·실패를 확인할 수 있습니다.");
        if (shownCid.current !== cid) tell(requested);
        else
          setGenerationNotice({
            text:
              settings?.llm.provider === "local-agent"
                ? t("로컬 워커에 요청했습니다. 워커를 실행해 두면 완성된 초안이 여기에 도착합니다.")
                : requested,
          });
      } else tell(t("새 초안을 준비했습니다. 내용을 확인해 주세요."));
      reload();
      return true;
    } catch (err) {
      const text = `${t("초안을 만들지 못했습니다.")} ${(err as Error).message}`;
      setGenerationNotice({ text, error: true });
      return false;
    } finally {
      setBusy(null);
    }
  };
  // 제목 다시 짓기 요청은 블로그 제목 후보만 다시 만든다(서버도 다른 채널을 거절한다).
  const retitleLang = (e as { retitle?: unknown }).retitle ? (data.drafts.find((d) => d.purpose === "retitle")?.lang ?? "ko") : undefined;
  const enabledNow = retitleLang
    ? [{ channel: "blog" as Channel, lang: retitleLang }]
    : enabledTargets(settings?.channelLangs ?? {}, settings?.customChannels);
  const redraftable = enabledNow.filter((x) => rewritable(targetKey(x.channel, x.lang)));
  // 보관한 글감은 복원해야 쓸 수 있다. 켜 둔 채널이 없을 때는 눌러서 채널을 고르라는 안내를 볼 수 있게 둔다.
  const canRedraftAll =
    c.status !== "dropped" && (redraftable.length > 0 || (!enabledNow.length && data.nothingToAnnounce?.rewritable.length !== 0));
  const redraftAll = () => {
    // 설정을 못 읽었으면 채널을 고르라고 하지 않고 그 이유를 알린다.
    if (!canGenerate()) return Promise.resolve(false);
    if (!redraftable.length) {
      setGenerationNotice({ text: t("초안을 만들 채널과 언어를 먼저 선택해 주세요."), error: true, channels: true });
      return Promise.resolve(false);
    }
    return redraft(redraftable);
  };

  // 초안이 있으면 글과 복사가 먼저 보이게, 점수는 옆의 판단 이유와 함께 둔다.
  const hasDraft = data.drafts.some((d) => d.status !== "dropped");
  const judgeDetails = j && (
    <div className="judge-details" role="group" aria-label={t("평가 기준")}>
      <div className="cand-judge">
        <Meter scores={j.scores} />
        <span className="small muted">
          {t("합 {total} · {decision} · 기준 초안 {draft} / 보류 {defer}", {
            total: j.total,
            decision: decisionLabel(override ?? j.decision),
            draft: settings?.draftThreshold ?? 6,
            defer: settings?.deferThreshold ?? 4,
          })}
          {j.purpose === "introduction" ? ` · ${t("소개 기준(실행·새로움·청중)")}` : ""}
          {override ? ` · ${t("수동 {decision}", { decision: decisionLabel(override) })}` : ""}
        </span>
      </div>
      {nothingNew && !preparing && j.purpose !== "introduction" && !data.drafts.length && (
        <p className="small muted">
          {allUnverified
            ? t("점수와 관계없이, 찾은 변경의 수치를 원자료에서 확인하지 못해 초안을 쓰지 않았습니다.")
            : t("점수와 관계없이, 알릴 만한 변경을 찾지 못해 초안을 쓰지 않았습니다.")}
        </p>
      )}
    </div>
  );

  return (
    <>
      {leaveNotice}
      {error && <StaleNotice onRetry={reload} />}
      <div className="cand-head">
        <div className="row wrap tiny muted mb-8">
          <Link to="/">{t("글감")}</Link>
          <span>/</span>
          <span>{typeLabel(c.type)}</span>
          <span>·</span>
          <a href={e.repoUrl} target="_blank" rel="noreferrer">
            {sourceLabel(e.repo)}
          </a>
          {e.version && <span>· {e.version}</span>}
        </div>
        <div className="cand-head-row">
          <div className="min-w-0">
            <div className="row wrap gap-10">
              <h1 className="m-0">{c.title}</h1>
              <StageChip stage={stage} />
            </div>
          </div>
          <div className="toolbar">
            {["dropped", "deferred"].includes(c.status) && (
              <button
                disabled={busy !== null}
                onClick={async () => {
                  setBusy("restore");
                  setGenerationNotice(null);
                  try {
                    await post(`/candidates/${cid}/status`, {
                      // 게시 기록이 있으면 발행됨으로 되돌린다(보류·보관 전 상태). 없으면 초안 유무로 고른다.
                      status: data.publications.length
                        ? "published"
                        : data.drafts.some((draft) => draft.status !== "dropped")
                          ? "drafted"
                          : j
                            ? "judged"
                            : "new",
                    });
                    reload();
                    tell(t("글감 목록으로 되돌렸습니다."));
                  } catch (err) {
                    setGenerationNotice({ text: `${t("복원하지 못했습니다.")} ${(err as Error).message}`, error: true, plain: true });
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {t("글감으로 복원")}
              </button>
            )}
            {c.status !== "dropped" && decision !== "draft" && j && !lowScoreDraft && !nothingNew && (
              <button
                className="primary"
                disabled={busy !== null || Boolean(blocked)}
                title={blocked}
                onClick={async () => {
                  if (!canGenerate()) return;
                  setBusy("draft");
                  setGenerationNotice(null);
                  try {
                    await post(`/candidates/${cid}/override`, { decision: "draft", reason: "other", note: "manual draft request" });
                    await redraftAll();
                  } catch (err) {
                    setGenerationNotice({ text: `${t("요청하지 못했습니다.")} ${(err as Error).message}`, error: true });
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {busy === "draft" ? t("쓰는 중…") : t("그래도 초안 쓰기")}
              </button>
            )}
            <Menu
              subject={`${c.status}:${j?.id ?? ""}:${j?.overriddenDecision ?? ""}`}
              items={[
                // 발행하거나 보관한 글감은 서버가 다시 분석하지 않는다.
                ...(["dropped", "published"].includes(c.status)
                  ? []
                  : [
                      {
                        label: busy === "judge" ? t("판단 중…") : t("다시 분석하기"),
                        disabled: Boolean(blocked),
                        title: blocked,
                        onClick: async () => {
                          if (!canGenerate()) return;
                          setBusy("judge");
                          try {
                            await decide("rejudge", undefined, t("분석을 접수했습니다. 생성 진행 상태를 확인해 주세요."));
                          } finally {
                            setBusy(null);
                          }
                        },
                      },
                    ]),
                ...(canRedraftAll
                  ? [{ label: t("모든 채널 다시 쓰기"), disabled: Boolean(blocked), title: blocked, onClick: redraftAll }]
                  : []),
                {
                  label: t("보류"),
                  onClick: () => decide("status", { status: "deferred" }, t("보류했습니다")),
                },
                {
                  label: t("글감 아님으로 보관"),
                  danger: true,
                  onClick: async () => {
                    if (!window.confirm(t("이 글감을 보관할까요? 글감의 보관 필터에서 다시 열 수 있습니다."))) return;
                    await decide(
                      "override",
                      { decision: "drop", reason: "not_worth" },
                      t("보관했습니다. 보관 필터에서 다시 열 수 있습니다."),
                    );
                  },
                },
              ]}
            />
          </div>
        </div>
        {angle && <p className={hasDraft ? "angle is-brief" : "angle"}>{angle}</p>}
        {!hasDraft && judgeDetails}
        {lowScoreDraft && (
          <p className="small muted">{t("추천 기준보다 점수가 낮은 글감입니다. 초안을 올리기 전에 판단 이유를 확인해 보세요.")}</p>
        )}
      </div>

      {settingsError && (
        <div className="inline-notice is-error" role="alert">
          <span>{t("설정을 불러오지 못했습니다. 기존 초안은 계속 확인할 수 있습니다.")}</span>
          <button onClick={reloadSettings}>{t("설정 다시 불러오기")}</button>
        </div>
      )}
      {settings?.llm.credentialsConfigured === false && !generationNotice && (
        <div className="inline-notice" role="status">
          <span>{t("초안을 만들기 전에 모델 설정에서 API 키를 등록하거나 로컬 에이전트를 선택해 주세요.")}</span>
          <Link to="/settings?tab=model">{t("모델 설정")}</Link>
        </div>
      )}
      <SharedModelNotice block={block} />
      {settings && usesOwnClaude(settings.llm) && c.status !== "dropped" && (
        <OwnModelNotice compact provider={settings.llm.provider === "anthropic" ? "anthropic" : "local-agent"} />
      )}
      {generationNotice && (
        <div
          className={`inline-notice ${generationNotice.error ? "is-error" : ""}`}
          role={generationNotice.error ? "alert" : "status"}
          ref={generationBox}
        >
          <span>{generationNotice.text}</span>
          {!generationNotice.plain && (
            <Link to={generationNotice.channels ? "/settings?tab=channels" : "/settings?tab=model"}>
              {generationNotice.channels ? t("채널 선택하기") : t("모델 설정 확인")}
            </Link>
          )}
          <button className="ghost sm" aria-label={t("안내 닫기")} onClick={() => setGenerationNotice(null)}>
            ×
          </button>
        </div>
      )}
      <GenerationStatus candidateId={cid} onChange={reload} onJobs={setJobs} compact />
      <div className="cand-layout">
        <section className="cand-main">
          <div className="draft-section-head">
            <h2>{t("초안")}</h2>
            <ol className="editor-journey" aria-label={t("게시까지의 과정")}>
              <li>{t("초안 검토·수정")}</li>
              <li>{t("복사해 직접 게시")}</li>
              <li>{t("게시 링크 기록")}</li>
            </ol>
            {settings && (
              <Link to="/voice" className="tiny muted voice-link">
                {t("문체:")} {t(voicePreset(settings.voice.preset).name)}
                {settings.voice.guide ? t(" + 내 지침") : ""} ↗
              </Link>
            )}
          </div>
          {consistency.length > 0 && (
            <div className="callout mb-10">
              <b>{t("언어 간 숫자가 다릅니다.")}</b>{" "}
              {consistency
                .map(
                  (x) =>
                    `${channelLabel(x.channel, settings?.customChannels)}: ${x.onlyIn.map((o) => t("{lang}에만 {numbers}", { lang: o.lang.toUpperCase(), numbers: o.numbers.join(", ") })).join(" · ")}`,
                )
                .join(" / ")}
              . {t("한쪽에만 있는 숫자는 사실 확인 뒤 맞추세요.")}
            </div>
          )}
          <div className="chtabs" role="group" aria-label={t("초안 채널")}>
            {channels.map((ch) => {
              const ls = langsOf(ch);
              const live = ls
                .map((l) =>
                  [...(draftsByTarget.get(targetKey(ch, l)) ?? [])]
                    .sort((a, b) => b.version - a.version)
                    .find((d) => d.status !== "dropped"),
                )
                .filter(Boolean) as Draft[];
              const pub = live.length === ls.length && live.every((d) => publications.some((p) => p.draftId === d.id));
              // 아이콘은 간결하게, 낭독기와 툴팁에는 전체 상태를 전달한다.
              // 새 작업의 진행·실패는 이미 있는 초안보다 우선 표시한다.
              const channelJobs = jobs.filter((job) => job.candidateId === cid && job.channel === ch);
              const running = channelJobs.some((job) => job.status === "pending" || job.status === "claimed");
              const failed = channelJobs.some((job) => job.status === "failed");
              const [tone, short, long] = running
                ? ["busy", "◷", t("쓰는 중")]
                : failed
                  ? ["attn", "!", t("생성 상태를 확인해 주세요")]
                  : pub
                    ? ["done", "✓✓", t("이 채널의 모든 언어를 게시했습니다")]
                    : live.length === ls.length
                      ? live.every((d) => d.lint.every((l) => l.ok))
                        ? ["ready", "✓", t("초안 준비됨")]
                        : ["attn", "!", t("자동 점검에서 확인할 부분이 있습니다")]
                      : live.length
                        ? [
                            "partial",
                            `${live.length}/${ls.length}`,
                            t("언어 {total}개 중 {n}개 초안 있음", { total: ls.length, n: live.length }),
                          ]
                        : busy === "draft"
                          ? ["busy", "◷", t("쓰는 중")]
                          : ["empty", "−", t("초안 없음")];
              return (
                <button
                  key={ch}
                  aria-pressed={tab === ch}
                  className={tab === ch ? "active" : ""}
                  title={long || undefined}
                  onClick={() => switchDraft(() => setTab(ch))}
                >
                  <ChannelIcon channel={ch} />
                  {channelLabel(ch, settings?.customChannels)}
                  {short && (
                    <>
                      <span className={`st st-${tone}`} aria-hidden>
                        {short}
                      </span>
                      <span className="sr-only">, {long}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
          {!channels.length && settings && (
            <div className="state-panel">
              <h2>{t("게시할 채널을 먼저 골라주세요")}</h2>
              <p>{t("초안을 만들 채널과 언어를 하나 이상 선택하면 시작할 수 있어요.")}</p>
              <Link className="btn primary" to="/settings?tab=channels">
                {t("채널 선택하기")}
              </Link>
            </div>
          )}
          {current && curKey && (
            <DraftPanel
              preset={channelSpec(current.channel, settings?.customChannels)}
              key={`${cid}:${curKey}:${requestedDraftId ?? ""}`}
              initialDraftId={requestedDraftId}
              cid={cid}
              channel={current.channel}
              lang={current.lang}
              langs={curLangs}
              onDirty={setUnsaved}
              onLang={(l) => switchDraft(() => setLangByCh({ ...langByCh, [current.channel]: l }))}
              expectedModel={settings?.llm.provider === "gemini" ? settings.llm.draftModel || DEFAULT_DRAFT_MODEL.gemini : undefined}
              draftModelResetAt={
                keys
                  ? keys
                      .filter((k) => k.label.endsWith(settings?.llm.draftModel || DEFAULT_DRAFT_MODEL.gemini || "") && k.cooldownUntil)
                      .map((k) => k.cooldownUntil!)
                      .sort()[0]
                  : undefined
              }
              drafts={draftsByTarget.get(curKey) ?? []}
              publications={publications.filter((p) => p.channel === current.channel && (p.lang ?? current.lang) === current.lang)}
              busy={busy === `draft:${curKey}` || busy === "draft"}
              blocked={blocked}
              showToast={tell}
              evidence={e}
              nothingNew={nothingNew}
              canRewrite={rewritable(curKey)}
              status={c.status}
              sourceLink={e.repoUrl}
              homepage={e.homepage}
              track={settings?.trackLinks !== false}
              onRedraft={(instruction, introduction) => redraft([current], instruction, `draft:${curKey}`, introduction)}
            />
          )}
          <VideoBlock key={cid} cid={cid} title={c.title} repo={c.repo} drafts={data.drafts} />
        </section>

        <aside className="cand-side">
          {/* 초안이 있으면 글과 복사가 먼저다. 적던 프로필이 가려지지 않게 저장 전에는 닫지 않는다. */}
          <details
            className="cand-why"
            open={!hasDraft || profileUnsaved || whyOpen}
            onToggle={(ev) => hasDraft && setWhyOpen(ev.currentTarget.open)}
          >
            <summary onClick={(ev) => profileUnsaved && ev.preventDefault()}>{t("글의 근거와 판단")}</summary>
            {!isBlog && (
              <details className="context-details">
                <summary>{t("프로젝트 배경과 문체 참고")}</summary>
                {/* 글감이 바뀌면 새로 연다. 적던 내용이 다른 저장소로 저장되거나, 버리고 옮긴 뒤에 남지 않게 한다. */}
                <ProfileBlock
                  key={`${cid}:${c.repo}`}
                  repo={c.repo}
                  view={profile}
                  blocked={blocked}
                  showToast={tell}
                  onDirty={setProfileUnsaved}
                />
              </details>
            )}
            <section className="side-block">
              <h2>{isBlog ? t("글의 요점") : t("무엇이 달라졌나")}</h2>
              {e.highlights?.length ? (
                <ul className="hl check">
                  {e.highlights.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              ) : (
                <p className="small muted m-0">
                  {stage.busy
                    ? t("다이제스트를 만드는 중입니다.")
                    : e.highlightsAt && e.unverifiedHighlights?.length
                      ? t("찾은 내용의 수치를 원자료에서 확인하지 못했습니다.")
                      : e.highlightsAt
                        ? isBlog
                          ? t("글을 정리했지만 알릴 만한 요점을 찾지 못했습니다.")
                          : t("자료를 정리했지만 알릴 만한 변경을 찾지 못했습니다.")
                        : isBlog
                          ? t("초안 쓰기를 누르면 글의 요점을 먼저 정리합니다.")
                          : t("초안 쓰기를 누르면 이 글감의 변경 내용을 먼저 정리합니다.")}
                </p>
              )}
              {e.unverifiedHighlights?.length ? (
                <details className="raw">
                  <summary>{t("원자료에서 확인하지 못해 뺀 요약 {n}개", { n: e.unverifiedHighlights.length })}</summary>
                  <p className="tiny muted">
                    {t("요약에 원자료에 없는 수치가 있어 판단과 초안에 넘기지 않았습니다.")}
                    {/* 발행하거나 보관한 글감은 새로 가져온 내용으로 갱신되지 않는다. */}
                    {!["dropped", "published"].includes(c.status) &&
                      ` ${t("맞는 내용이면 원자료(릴리스 노트 등)에 수치를 적고 새 변경을 가져온 뒤 다시 분석해 주세요.")}`}
                  </p>
                  <ul className="hl small">
                    {e.unverifiedHighlights.map((h, i) => (
                      <li key={i}>
                        {h.text} <span className="badge warn">{h.numbers.join(", ")}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {e.ompSummary && (
                <details className="raw">
                  <summary>{t("에이전트 세션 요약")}</summary>
                  <pre className="evidence">{e.ompSummary}</pre>
                </details>
              )}
              {told.length > 0 && (
                <details className="raw">
                  <summary>
                    {t("이 저장소에서 이미 다룬 변경 {n}개 · 발행 {published}개", {
                      n: told.length,
                      published: told.filter((x) => x.publishedAt).length,
                    })}
                  </summary>
                  <ul className="hl small told">
                    {told.map((x, i) => (
                      <li key={i} className={x.publishedAt ? "pub" : ""}>
                        {x.text}
                        {x.publishedAt && (
                          <span className="badge ok ml-6">{t("{channel} 발행", { channel: x.publishedChannel ?? "" })}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>

            {(!isBlog || Boolean(e.limitations?.length)) && (
              <section className="side-block">
                {!isBlog && (
                  <>
                    <h2>{t("사실")}</h2>
                    <dl className="kv">
                      {e.stars !== undefined && (
                        <>
                          <dt>{t("스타")}</dt>
                          <dd>{e.stars}</dd>
                        </>
                      )}
                      {e.forks !== undefined && (
                        <>
                          <dt>{t("포크")}</dt>
                          <dd>{e.forks}</dd>
                        </>
                      )}
                      {e.commitCount !== undefined && (
                        <>
                          <dt>{t("커밋")}</dt>
                          <dd>{e.commitCount}</dd>
                        </>
                      )}
                      {e.releaseCount !== undefined && (
                        <>
                          <dt>{t("릴리스")}</dt>
                          <dd>
                            {e.releaseCount}
                            {e.version ? ` · ${t("최신")} ${e.version}` : ""}
                          </dd>
                        </>
                      )}
                      {e.firstReleaseAt && (
                        <>
                          <dt>{t("첫 릴리스")}</dt>
                          <dd>{e.firstReleaseAt}</dd>
                        </>
                      )}
                      {e.npmPackage && (
                        <>
                          <dt>npm</dt>
                          <dd>
                            {e.npmPackage} · {e.npmMonthlyDownloads}/{t("월")}
                          </dd>
                        </>
                      )}
                      {(e.language || e.license) && (
                        <>
                          <dt>{t("언어 · 라이선스")}</dt>
                          <dd>{[e.language, e.license].filter(Boolean).join(" · ")}</dd>
                        </>
                      )}
                      {e.milestones?.length ? (
                        <>
                          <dt>{t("이번 창 임계")}</dt>
                          <dd>
                            {e.milestones.map((m) => `${m.metric === "stars" ? t("스타") : t("다운로드")} ${m.threshold}`).join(" · ")}
                          </dd>
                        </>
                      ) : null}
                      <dt>{t("데모")}</dt>
                      <dd className={e.demoAsset ? "" : "muted"}>
                        {e.demoAsset ? e.demoAsset.split("/").pop() : t("없음 (올리기 전 GIF나 스크린샷을 준비하세요)")}
                      </dd>
                    </dl>
                  </>
                )}
                <h2 className="limits-head">{t("한계")}</h2>
                {e.limitations?.length ? (
                  e.limitations.map((l, i) => (
                    <div key={i} className="callout">
                      {l}
                    </div>
                  ))
                ) : (
                  <div className="callout muted-box">
                    {t(
                      "README에 명시된 한계가 없습니다. 릴리스 노트의 요구 사항(OS·런타임 버전 등)과 알려진 제약을 게시 전에 직접 확인하세요.",
                    )}
                  </div>
                )}
              </section>
            )}

            {!isBlog && <LaunchCheckBlock cid={cid} homepage={e.homepage} />}

            {j && (
              <section className="side-block">
                <h2>{t("판단 이유")}</h2>
                {hasDraft && judgeDetails}
                {j.purpose === "introduction" && (
                  <p className="small muted">
                    {t(
                      "아직 어느 채널에도 게시한 기록이 없는 프로젝트라, 이번 변경의 크기가 아니라 프로젝트를 소개할 만한지로 판단했습니다. 숫자·배운 점 점수는 결정에 쓰지 않았습니다.",
                    )}
                  </p>
                )}
                <p className="small reasoning">{reasoning}</p>
                <div className="meta-line">
                  <code>{j.model.split("@")[0].replace("gemini/", "")}</code>
                  <span>{fmtDate(j.createdAt)}</span>
                </div>
              </section>
            )}

            <section className="side-block">
              <details className="raw">
                <summary>{isBlog ? t("원자료 · 피드에서 가져온 글") : t("원자료 · 릴리스 노트, 머지된 PR, 커밋 제목")}</summary>
                <div className="source-evidence">
                  {e.releaseNotes && (
                    <section>
                      <h3>{isBlog ? t("블로그 글") : t("릴리스 노트")}</h3>
                      <div className="source-notes">{e.releaseNotes}</div>
                    </section>
                  )}
                  {e.mergedPrTitles?.length ? (
                    <section>
                      <h3>
                        {t("머지된 PR")} <span>{e.mergedPrTitles.length}</span>
                      </h3>
                      <ul>
                        {e.mergedPrTitles.map((title, i) => (
                          <li key={i}>{title}</li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  {e.commitSubjects?.length ? (
                    <section>
                      <h3>
                        {t("커밋")} <span>{e.commitSubjects.length}</span>
                      </h3>
                      <ul>
                        {e.commitSubjects.map((subject, i) => (
                          <li key={i}>{subject}</li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  {!e.releaseNotes && !e.mergedPrTitles?.length && !e.commitSubjects?.length && <p className="muted">{t("(없음)")}</p>}
                </div>
              </details>
            </section>
          </details>

          {publications.length > 0 && (
            <section className="side-block">
              <h2>{t("발행됨")}</h2>
              <div className="stack small">
                {publications.map((p) => (
                  <div key={p.id} className="row between">
                    <span className="row gap-6">
                      <ChannelIcon channel={p.channel} size={14} />
                      {channelLabel(p.channel, settings?.customChannels)}
                    </span>
                    <a href={p.url} target="_blank" rel="noreferrer">
                      {p.url.replace(/^https?:\/\//, "").slice(0, 40)}
                    </a>
                    <span className="muted">{fmtDate(p.publishedAt)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>
      <Toast msg={toast} />
    </>
  );
}
