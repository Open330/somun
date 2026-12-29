import { privacyEnabled } from "../lib/privacy";
import { useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { channelCatalog, LANGS, type ChannelSpec } from "@core/channels";
import { DEFAULT_MODEL, sameKeyTarget } from "@core/models";
import type { KeyStatus, ModelAvailability, SettingsView } from "@shared/types";
import {
  channelLabel,
  CRITERIA,
  ErrorState,
  Skeleton,
  Toast,
  fmtDate,
  useLateNotice,
  useToast,
  langLabel,
  startingLangs,
  useFailure,
} from "../components/ui";
import { OwnModelNotice } from "../components/OwnModelNotice";
import { SharedModelNotice } from "../components/SharedModelNotice";
import { api, patch, post, useResource } from "../lib/api";
import { dateLocale, getLocale, t } from "../i18n";
import { tr } from "../i18n/rich";
import ChannelPresets from "./ChannelPresets";
import VideoBridges from "./VideoBridges";
import { useUnsavedGuard } from "../components/UnsavedGuard";

type ModelForm = {
  provider: "gemini" | "anthropic" | "openai" | "local-agent";
  model: string;
  draftModel: string;
  apiKey: string;
  baseUrl: string;
  agentCli: "claude" | "codex";
};
const modelForm = (settings: SettingsView): ModelForm => ({
  provider: settings.llm.provider,
  model: settings.llm.model ?? "",
  draftModel: settings.llm.draftModel ?? "",
  apiKey: "",
  baseUrl: settings.llm.baseUrl ?? "",
  agentCli: settings.llm.agentCli ?? "claude",
});

type Provider = ModelForm["provider"];
/** 모델 이름·키·주소는 공급자마다 다르다. 저장된 공급자는 저장된 값으로, 다른 공급자는 빈 칸(그 공급자의 기본 모델)으로 시작한다. */
const providerForm = (settings: SettingsView, form: ModelForm, provider: Provider): ModelForm =>
  provider === settings.llm.provider ? modelForm(settings) : { ...form, provider, model: "", draftModel: "", apiKey: "", baseUrl: "" };

type Tab = "judge" | "channels" | "model" | "notify" | "account";

export default function Settings() {
  const { data: remoteSettings, error, reload } = useResource<SettingsView>("/settings", ["settings"]);
  const { data: availability } = useResource<ModelAvailability>("/model-availability", ["keys", "settings"]);
  const { data: keyStatus } = useResource<KeyStatus[]>("/keys", ["keys"]);
  const [saveError, showSaveError] = useState<string | null>(null);
  const late = useLateNotice(t("설정"));
  const setSaveError = (message: string | null) => {
    if (message === null || !late(message)) showSaveError(message);
  };
  const remoteRef = useRef(remoteSettings);
  remoteRef.current = remoteSettings;
  const [saved, setSaved] = useState<{ source: SettingsView | undefined; value: SettingsView } | null>(null);
  const settings = saved && saved.source === remoteSettings ? saved.value : remoteSettings;
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const update = async (p: Record<string, unknown>) => {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const value = await patch<SettingsView>("/settings", p);
      setSaved({ source: remoteRef.current, value });
      reload();
      return true;
    } catch (err) {
      setSaveError(`${t("설정을 저장하지 못했습니다.")} ${(err as Error).message}`);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const [webhook, setWebhook] = useState("");
  const testSend = useFailure(t("설정"));
  const [confirmText, setConfirmText] = useState("");
  // 서버가 받는 확인 단어(api.ts: "삭제" 또는 "delete"). 화면 언어에 맞춰 하나를 보여준다.
  const deleteWord = getLocale() === "en" ? "delete" : "삭제";
  const exportJson = async () => {
    const data = await api<unknown>("/account/export");
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `somun-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const tab: Tab = ["judge", "channels", "model", "notify", "account"].includes(requestedTab ?? "") ? (requestedTab as Tab) : "channels";
  const setTab = (value: Tab) =>
    setSearchParams((params) => {
      params.set("tab", value);
      return params;
    });
  const [toast, showPageToast] = useToast();
  const showToast = (message: string) => void (late(message) || showPageToast(message));
  const [bannedEdit, setBanned] = useState<string | null>(null);
  const [thresholdsEdit, setThresholds] = useState<{ draft: string; defer: string } | null>(null);
  // 일 수와 가중치는 글자마다 저장하지 않는다. 저장하는 동안 칸이 잠겨 "14"가 1로, "1.5"가 1로 저장됐다.
  const [daysEdit, setDays] = useState<string | null>(null);
  const [weightsEdit, setWeights] = useState<Partial<Record<keyof SettingsView["rubricWeights"], string>>>({});
  const [llmEdit, setLlm] = useState<ModelForm | null>(null);
  // 다른 공급자를 눌러 봐도 적던 키·모델이 사라지지 않게 공급자마다 적던 값을 둔다. 저장하면 비운다.
  const [llmDrafts, setLlmDrafts] = useState<Partial<Record<Provider, ModelForm>>>({});
  const [channelDirty, setChannelDirty] = useState(false);
  const dirty =
    channelDirty ||
    Boolean(
      settings &&
      ((llmEdit && JSON.stringify(llmEdit) !== JSON.stringify(modelForm(settings))) ||
        (bannedEdit !== null && bannedEdit !== settings.bannedPhrases.join("\n")) ||
        (thresholdsEdit &&
          (thresholdsEdit.draft !== String(settings.draftThreshold) || thresholdsEdit.defer !== String(settings.deferThreshold))) ||
        (daysEdit !== null && daysEdit !== String(settings.watch.recentDays)) ||
        CRITERIA.some(([k]) => weightsEdit[k] !== undefined && weightsEdit[k] !== String(settings.rubricWeights[k])) ||
        webhook),
    );
  const leaveNotice = useUnsavedGuard(dirty);
  const accountRef = useRef(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const accountAction = async (action: () => Promise<void>) => {
    if (accountRef.current) return;
    accountRef.current = true;
    setAccountBusy(true);
    setSaveError(null);
    try {
      await action();
    } catch (err) {
      setSaveError(`${t("작업을 완료하지 못했습니다.")} ${(err as Error).message}`);
    } finally {
      accountRef.current = false;
      setAccountBusy(false);
    }
  };
  if (error && !settings) return <ErrorState message={error} onRetry={reload} />;
  if (!settings) return <Skeleton rows={4} />;

  const banned = bannedEdit ?? settings.bannedPhrases.join("\n");
  const thresholds = thresholdsEdit ?? { draft: String(settings.draftThreshold), defer: String(settings.deferThreshold) };
  const recentDays = Math.max(1, Math.min(365, Math.round(Number(daysEdit)) || settings.watch.recentDays));
  // 방식을 바꾸는 순간 적용되므로, 적어 둔 일 수도 함께 저장한다. 예전 일 수로 자동 처리가 시작되지 않게 한다.
  const setMode = async (mode: "manual" | "auto") => {
    if (await update({ watch: { mode, recentDays } })) setDays(null);
  };
  const llm = llmEdit ?? modelForm(settings);

  const pickProvider = (provider: Provider) => {
    if (provider === llm.provider) return;
    setLlmDrafts({ ...llmDrafts, [llm.provider]: llm });
    setLlm(llmDrafts[provider] ?? providerForm(settings, llm, provider));
  };
  const keySaved = settings.llm.apiKeySet && sameKeyTarget(llm, settings.llm);
  const keyMissing = (llm.provider === "anthropic" || llm.provider === "openai") && !keySaved && !llm.apiKey.trim();

  const setLangs = (ch: ChannelSpec["id"], langs: string[]) => void update({ channelLangs: { ...settings.channelLangs, [ch]: langs } });

  return (
    <>
      <header className="page-head workspace-head">
        <div>
          <h1>{t("설정")}</h1>
          <p className="lede settings-intro">
            {tr("판단 기준, 채널, 모델. 소스 연결은 {connections}, 문체 예시는 {voice}에 있습니다.", {
              connections: <a href="/connectors">{t("연결")}</a>,
              voice: <a href="/voice">{t("문체")}</a>,
            })}
          </p>
        </div>
      </header>
      {error && <ErrorState title={t("최신 설정을 불러오지 못했습니다")} message={error} onRetry={reload} />}
      {dirty && (
        <p className="small muted" role="status">
          {t("저장하지 않은 설정 변경이 있습니다.")}
        </p>
      )}
      {leaveNotice}
      {saveError && (
        <div className="inline-notice is-error" role="alert">
          {saveError}
        </div>
      )}
      <div className="settabs" role="group" aria-label={t("설정 항목")}>
        {(
          [
            ["judge", t("판단")],
            ["channels", t("채널")],
            ["model", t("모델 · 키")],
            ["notify", t("알림")],
            ["account", t("계정")],
          ] as const
        ).map(([k, l]) => (
          <button key={k} aria-pressed={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>

      <fieldset className="settings-fields" disabled={saving || accountBusy} aria-busy={saving || accountBusy}>
        {saving && (
          <p role="status" className="small muted">
            {t("설정을 저장하고 있습니다…")}
          </p>
        )}
        {tab === "judge" && (
          <div className="card stack gap-14 settings-panel">
            <div>
              <h3>{t("새 글감 처리")}</h3>
              <p className="small muted">
                {t(
                  "수동은 글감을 모아만 두고 사용자가 고른 것만 판단합니다. 자동은 최근 N일 안에 생긴 글감을 매시간 판단하고 임계를 넘으면 초안까지 씁니다. 자동은 모델 호출이 많습니다.",
                )}
              </p>
              <div className="row wrap gap-14">
                <label className="row small gap-6">
                  <input type="radio" name="watch" checked={settings.watch.mode === "manual"} onChange={() => void setMode("manual")} />{" "}
                  {t("수동: 내가 고른 것만")}
                </label>
                <label className="row small gap-6">
                  <input type="radio" name="watch" checked={settings.watch.mode === "auto"} onChange={() => void setMode("auto")} />{" "}
                  {t("자동")}
                </label>
                <label className="row small gap-6">
                  {tr("최근 {days}일 안에 생긴 글감만", {
                    days: (
                      <input
                        type="number"
                        aria-label={t("일 수")}
                        min={1}
                        max={365}
                        className="num-input"
                        value={daysEdit ?? settings.watch.recentDays}
                        onChange={(ev) => setDays(ev.target.value)}
                      />
                    ),
                  })}
                </label>
              </div>
            </div>
            <div>
              <h3>{t("임계")}</h3>
              <p className="small muted">
                {t(
                  "다섯 항목(각 0~2, 가중치 적용)을 10점 만점으로 환산한 합이 초안 임계 이상이면 채널별 초안을 씁니다. 보류 임계 미만이면 묻기만 합니다.",
                )}
              </p>
              <div className="row">
                <label className="field">
                  <span>{t("초안 임계")}</span>
                  <input
                    type="number"
                    value={thresholds.draft}
                    onChange={(ev) => setThresholds({ ...thresholds, draft: ev.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{t("보류 임계")}</span>
                  <input
                    type="number"
                    value={thresholds.defer}
                    onChange={(ev) => setThresholds({ ...thresholds, defer: ev.target.value })}
                  />
                </label>
              </div>
            </div>
            <div>
              <h3>{t("가중치")}</h3>
              <p className="small muted">{t("항목 사이의 상대적 중요도입니다. 합계는 늘 10점 만점으로 환산해 기준과 비교합니다.")}</p>
              <div className="stack">
                {CRITERIA.map(([k, label, hint]) => (
                  <label key={k} className="row between small">
                    <span>
                      <b>{t(label)}</b> <span className="muted">{t(hint)}</span>
                    </span>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="5"
                      className="weight-input"
                      value={weightsEdit[k] ?? settings.rubricWeights[k]}
                      onChange={(ev) => setWeights({ ...weightsEdit, [k]: ev.target.value })}
                    />
                  </label>
                ))}
              </div>
            </div>
            <div>
              <h3>{t("금지 표현")}</h3>
              <p className="small muted">{t("초안에 이 표현이 있으면 린트에 걸립니다. 한 줄에 하나.")}</p>
              <textarea aria-label={t("금지 표현")} value={banned} onChange={(ev) => setBanned(ev.target.value)} className="banned-input" />
            </div>
            <div>
              <button
                className="primary"
                onClick={async () => {
                  // 비워 둔 칸은 저장된 값을 그대로 둔다.
                  const rubricWeights = { ...settings.rubricWeights };
                  for (const [k] of CRITERIA)
                    if (weightsEdit[k]?.trim()) rubricWeights[k] = Math.max(0, Math.min(5, Number(weightsEdit[k])));
                  if (CRITERIA.every(([k]) => rubricWeights[k] === 0)) {
                    setSaveError(t("가중치를 모두 0으로 둘 수는 없습니다. 하나 이상은 0보다 커야 합니다."));
                    return;
                  }
                  if (
                    !(await update({
                      ...(daysEdit !== null ? { watch: { ...settings.watch, recentDays } } : {}),
                      ...(Object.keys(weightsEdit).length ? { rubricWeights } : {}),
                      draftThreshold: thresholds.draft.trim() ? Number(thresholds.draft) : settings.draftThreshold,
                      deferThreshold: thresholds.defer.trim() ? Number(thresholds.defer) : settings.deferThreshold,
                      bannedPhrases: banned
                        .split("\n")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }))
                  )
                    return;
                  setBanned(null);
                  setThresholds(null);
                  setDays(null);
                  setWeights({});
                  showToast(t("저장했습니다"));
                }}
              >
                {t("저장")}
              </button>
            </div>
          </div>
        )}

        {tab === "channels" && (
          <div className="card stack settings-panel wide">
            <p className="small muted">
              {t(
                "채널마다 초안을 만들 언어를 고릅니다. 언어가 하나도 없으면 그 채널은 꺼진 것입니다. Show HN·Show GN처럼 언어가 정해진 채널은 켜기만 합니다. 목록에 없는 언어는 코드로 추가할 수 있습니다(예: ja, zh, es).",
              )}
            </p>
            {channelCatalog(settings.customChannels).map((spec) => (
              <ChannelLangRow
                key={spec.id}
                spec={spec}
                langs={settings.channelLangs[spec.id] ?? []}
                onChange={(l) => setLangs(spec.id, l)}
              />
            ))}
            <ChannelPresets settings={settings} onSave={update} onDirty={setChannelDirty} />
            <label className="row small gap-6 mt-12">
              <input
                type="checkbox"
                checked={settings.trackLinks !== false}
                onChange={(ev) => void update({ trackLinks: ev.target.checked })}
              />{" "}
              {t("복사할 때 홈페이지·App Store 링크에 채널 표시(utm, ct) 붙이기. X·Threads·LinkedIn만, Show HN·Show GN은 붙이지 않습니다.")}
            </label>
          </div>
        )}

        {tab === "notify" && (
          <div className="card stack gap-12 settings-panel">
            <div>
              <h3>{t("Discord 알림")}</h3>
              <p className="small muted">
                {t(
                  "수동 모드에서는 들어와야 새 글감을 압니다. Discord 웹훅 하나를 넣으면 월요일 10:00에 이번 주 한 편·게시 확인·검수할 초안·새 글감·지침 제안 수를 보냅니다. Discord 채널 설정 → 연동 → 웹훅에서 URL을 만듭니다.",
                )}
              </p>
              <label className="field">
                <span>
                  {t("Discord 웹훅 URL")} {settings.notify?.discordWebhookSet && <span className="badge ok">{t("설정됨")}</span>}
                </span>
                <input
                  type="password"
                  placeholder={
                    settings.notify?.discordWebhookSet ? t("저장된 URL 유지 (바꾸려면 새로 입력)") : "https://discord.com/api/webhooks/…"
                  }
                  value={webhook}
                  onChange={(ev) => setWebhook(ev.target.value)}
                />
              </label>
              <label className="row small gap-6 mt-8">
                <input
                  type="checkbox"
                  checked={settings.notify?.weekly ?? false}
                  onChange={(ev) => void update({ notify: { weekly: ev.target.checked } })}
                />{" "}
                {t("월요일 10:00 KST 주간 요약 보내기")}
              </label>
              <label className="row small gap-6 mt-8">
                <input
                  type="checkbox"
                  checked={settings.notify?.drafts ?? false}
                  disabled={!settings.notify?.discordWebhookSet}
                  onChange={(ev) => void update({ notify: { weekly: settings.notify?.weekly ?? false, drafts: ev.target.checked } })}
                />{" "}
                {t("초안이 준비되면 글을 Discord로 받기")}
              </label>
              <p className="tiny muted">
                {t(
                  "글감마다 첫 초안을 한 번 보냅니다. X와 Threads 글은 내용이 채워진 작성 화면으로 바로 열 수 있고, 게시는 직접 합니다. 그 Discord 채널을 보는 사람은 비공개 저장소의 초안도 읽을 수 있습니다.",
                )}
              </p>
              <div className="toolbar mt-10">
                <button
                  className="primary"
                  disabled={!webhook.trim()}
                  onClick={async () => {
                    if (!(await update({ notify: { weekly: settings.notify?.weekly ?? true, discordWebhookUrl: webhook.trim() } }))) return;
                    setWebhook("");
                    showToast(t("저장했습니다"));
                  }}
                >
                  {t("웹훅 저장")}
                </button>
                <button
                  disabled={!settings.notify?.discordWebhookSet}
                  onClick={async () => {
                    testSend.clear();
                    try {
                      await post("/notify/test");
                      showToast(t("보냈습니다. Discord를 확인하세요."));
                    } catch (e) {
                      testSend.fail("test", `${t("시험 발송을 하지 못했습니다.")} ${(e as Error).message}`);
                    }
                  }}
                >
                  {t("지금 시험 발송")}
                </button>
                {settings.notify?.discordWebhookSet && (
                  <button
                    className="ghost"
                    onClick={async () => {
                      if (!(await update({ notify: { weekly: false, drafts: false, discordWebhookUrl: "" } }))) return;
                      showToast(t("웹훅을 지웠습니다"));
                    }}
                  >
                    {t("웹훅 지우기")}
                  </button>
                )}
              </div>
              {testSend.noteAt("test")}
              {settings.notify?.lastSentAt && (
                <div className="tiny muted mt-6">
                  {t("마지막 발송 {when}", { when: new Date(settings.notify.lastSentAt).toLocaleString(dateLocale()) })}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "account" && (
          <div className="card stack gap-14 settings-panel">
            <div>
              <h3>{t("내 데이터 내보내기")}</h3>
              <p className="small muted">
                {t("현재 작업 공간의 글감, 판단, 초안, 예시, 발행, 지표, 설정(키와 웹훅 제외)을 JSON 하나로 받습니다.")}
              </p>
              <button onClick={() => void accountAction(exportJson)}>{t("JSON 내려받기")}</button>
            </div>
            <div>
              <h3 className="error-text">{t("현재 작업 공간 데이터 삭제")}</h3>
              <p className="small muted">
                {t(
                  "현재 작업 공간의 모든 데이터를 지웁니다. 다른 공간은 유지됩니다. 되돌릴 수 없습니다. GitHub App 설치는 GitHub 설정에서 따로 제거하세요.",
                )}
              </p>
              <div className="row">
                <input
                  aria-label={t("현재 작업 공간 데이터 삭제 확인")}
                  placeholder={t('확인하려면 "{word}"라고 입력', { word: deleteWord })}
                  value={confirmText}
                  onChange={(ev) => setConfirmText(ev.target.value)}
                  className="confirm-input"
                />
                <button
                  className="danger"
                  disabled={confirmText.trim() !== deleteWord}
                  onClick={() =>
                    void accountAction(async () => {
                      await post("/account/delete", { confirm: deleteWord });
                      window.location.assign("/");
                    })
                  }
                >
                  {t("모두 삭제")}
                </button>
              </div>
            </div>
            {privacyEnabled() && (
              <a className="small" href="/privacy" target="_blank" rel="noreferrer">
                {t("개인정보 안내")}
              </a>
            )}
          </div>
        )}

        {tab === "model" && (
          <div className="stack gap-16 settings-panel wide">
            <div className="card stack gap-12">
              <p className="small muted">
                {t(
                  'Gemini는 분석과 초안 모두 3.5 Flash Lite를 씁니다. 기본은 서버의 Gemini 키 풀입니다. 내 키를 쓰려면 프로바이더를 고르고 키를 넣으세요. Claude Code·Codex 구독으로 돌리려면 "로컬 에이전트"를 고르고 내 컴퓨터에서 워커를 실행합니다.',
                )}
                {settings.llm.apiKeySet && (
                  <>
                    {" "}
                    {t("현재 저장된 키:")} …{settings.llm.apiKeyHint}
                  </>
                )}
              </p>
              <div className="tabs">
                {(
                  [
                    ["gemini", "Gemini"],
                    ["anthropic", "Anthropic"],
                    ["openai", t("OpenAI 호환")],
                    ["local-agent", t("로컬 에이전트")],
                  ] as const
                ).map(([k, l]) => (
                  <button key={k} className={llm.provider === k ? "active" : ""} onClick={() => pickProvider(k)}>
                    {l}
                  </button>
                ))}
              </div>
              {llm.provider === "local-agent" ? (
                <>
                  <label className="field">
                    <span>CLI</span>
                    <select value={llm.agentCli} onChange={(ev) => setLlm({ ...llm, agentCli: ev.target.value as "claude" | "codex" })}>
                      <option value="claude">claude (Claude Code)</option>
                      <option value="codex">codex (Codex CLI)</option>
                    </select>
                  </label>
                  <p className="small muted">
                    {t(
                      "설정을 저장한 뒤 본인 컴퓨터에서 아래 명령으로 워커를 실행해 주세요. 로컬 에이전트를 선택하는 것만으로 작업이 실행되지는 않습니다.",
                    )}
                  </p>
                  <pre className="evidence">{`# ${t("내 컴퓨터에서 (본인 구독으로 처리, 키 불필요)")}\nSOMUN_URL=${window.location.origin} SOMUN_TOKEN=<${t("토큰")}> npm run agent-worker -- --cli ${llm.agentCli}`}</pre>
                </>
              ) : (
                <div className="model-fields">
                  <label className="field">
                    <span>{t("분석 모델 (다이제스트·판단)")}</span>
                    <input
                      placeholder={DEFAULT_MODEL[llm.provider]}
                      value={llm.provider === "gemini" ? DEFAULT_MODEL.gemini : llm.model}
                      disabled={llm.provider === "gemini"}
                      onChange={(ev) => setLlm({ ...llm, model: ev.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>{t("초안 모델 (글 생성만)")}</span>
                    <input
                      placeholder={t("위와 같음")}
                      value={llm.provider === "gemini" ? DEFAULT_MODEL.gemini : llm.draftModel}
                      disabled={llm.provider === "gemini"}
                      onChange={(ev) => setLlm({ ...llm, draftModel: ev.target.value })}
                    />
                  </label>
                  {llm.provider === "gemini" && (
                    <p className="small muted">
                      {t("Gemini는 요약·판단·초안 모두 3.5 Flash Lite로 고정됩니다. 다른 모델로 자동 전환하지 않습니다.")}
                    </p>
                  )}
                  {llm.provider === "gemini" && !keySaved && !llm.apiKey.trim() && (
                    <p className="small muted">
                      {t(
                        "서버 키(공유 모델)로는 비공개 저장소를 분석하지 않습니다. EEA·영국·스위스에서 접속하거나 접속한 국가를 확인할 수 없을 때도 쓸 수 없습니다. 본인 키나 로컬 에이전트는 쓸 수 있습니다.",
                      )}
                    </p>
                  )}
                  {llm.provider === "gemini" && !keySaved && !llm.apiKey.trim() && availability?.blocked === "age" && (
                    <SharedModelNotice block="age" />
                  )}
                  <label className="field">
                    <span>
                      {t("API 키")} {llm.provider === "gemini" ? t("(비우면 서버 키)") : t("(필수)")}
                    </span>
                    <input
                      type="password"
                      placeholder={keySaved ? t("저장됨 — 바꾸려면 입력") : ""}
                      value={llm.apiKey}
                      onChange={(ev) => setLlm({ ...llm, apiKey: ev.target.value })}
                    />
                  </label>
                  {llm.provider === "openai" && (
                    <label className="field">
                      <span>{t("Base URL (선택)")}</span>
                      <input
                        placeholder="https://api.openai.com/v1"
                        value={llm.baseUrl}
                        onChange={(ev) => setLlm({ ...llm, baseUrl: ev.target.value })}
                      />
                    </label>
                  )}
                </div>
              )}
              {(llm.provider === "anthropic" || (llm.provider === "local-agent" && llm.agentCli === "claude")) && (
                <OwnModelNotice provider={llm.provider} />
              )}
              {settings.llm.apiKeySet && !keySaved && (
                <p className="small">
                  {t("저장하면 지금 저장된 키(…{hint})는 지워집니다. 키는 공급자와 주소마다 따로 필요합니다.", {
                    hint: settings.llm.apiKeyHint,
                  })}
                </p>
              )}
              {keyMissing && <p className="small muted">{t("이 공급자의 API 키를 넣으면 저장할 수 있습니다.")}</p>}
              <div className="toolbar">
                <button
                  className="primary"
                  disabled={keyMissing}
                  onClick={async () => {
                    if (
                      !(await update({
                        llm: {
                          provider: llm.provider,
                          model: llm.model || undefined,
                          draftModel: llm.draftModel || undefined,
                          apiKey: llm.apiKey.trim() || undefined,
                          baseUrl: llm.baseUrl || undefined,
                          agentCli: llm.agentCli,
                        },
                        keepApiKey: !llm.apiKey.trim(),
                      }))
                    )
                      return;
                    setLlm(null);
                    setLlmDrafts({});
                    showToast(t("저장했습니다"));
                  }}
                >
                  {t("저장")}
                </button>
                {keySaved && (
                  <button
                    className="danger"
                    onClick={async () => {
                      if (
                        await update({
                          // 키만 지운다. 저장된 주소와 모델은 남기고, 고치던 값은 저장하지 않고 화면에 둔다.
                          llm: {
                            provider: settings.llm.provider,
                            model: settings.llm.model,
                            draftModel: settings.llm.draftModel,
                            baseUrl: settings.llm.baseUrl,
                            agentCli: settings.llm.agentCli,
                          },
                          keepApiKey: false,
                        })
                      ) {
                        showToast(t("저장된 키를 삭제했습니다."));
                      }
                    }}
                  >
                    {t("저장된 키 삭제")}
                  </button>
                )}
              </div>
            </div>
            <VideoBridges showToast={showToast} />
            {llm.provider === "gemini" && (keyStatus?.length ?? 0) > 0 && (
              <div className="card small">
                <h3>{t("서버 키 풀")}</h3>
                <p className="muted">
                  {t("무료 키를 가장 오래 안 쓴 것부터 돌립니다. 키별 오늘 상한 {cap} 요청(태평양 자정 초기화).", {
                    cap: keyStatus?.[0]?.cap,
                  })}
                </p>
                <div className="stack">
                  {keyStatus?.map((k) => (
                    <div key={k.label} className="row between">
                      <span>
                        <span className="badge outline">{k.label}</span> {t("오늘")} {k.todayCount}/{k.cap}
                      </span>
                      {k.cooldownUntil && k.cooldownUntil > Date.now() ? (
                        <span className="badge warn" title={k.lastQuotaId}>
                          {k.cooldownReason} · {t("{when}까지", { when: fmtDate(k.cooldownUntil) })}
                        </span>
                      ) : (
                        <span className="badge ok">{t("사용 가능")}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </fieldset>
      <Toast msg={toast} />
    </>
  );
}

function ChannelLangRow({ spec, langs, onChange }: { spec: ChannelSpec; langs: string[]; onChange: (l: string[]) => void }) {
  const [custom, setCustom] = useState("");
  const on = langs.length > 0;
  const common = Object.keys(LANGS);
  return (
    <div className="row between wrap channel-lang-row">
      <div className="channel-lang-name">
        <label className="row gap-8">
          <input type="checkbox" checked={on} onChange={() => onChange(on ? [] : startingLangs(spec))} />
          <b>{spec.id.startsWith("custom_") ? spec.label : channelLabel(spec.id)}</b>
        </label>
        <div className="tiny muted channel-lang-hint">
          {spec.maxChars ? t("{n}자", { n: spec.maxChars }) : t("길이 제한 없음")}
          {spec.fixedLang ? ` · ${t("{lang} 고정", { lang: langLabel(spec.fixedLang) })}` : ""}
        </div>
      </div>
      {spec.fixedLang ? (
        <span className="badge outline">{langLabel(spec.fixedLang)}</span>
      ) : (
        <div className="row wrap gap-6 channel-lang-options">
          {common.map((code) => (
            <button
              key={code}
              aria-pressed={langs.includes(code)}
              className={`sm ${langs.includes(code) ? "active" : "ghost"}`}
              onClick={() => onChange(langs.includes(code) ? langs.filter((l) => l !== code) : [...langs, code])}
            >
              {LANGS[code].nativeName}
            </button>
          ))}
          {langs
            .filter((l) => !common.includes(l))
            .map((code) => (
              <button key={code} className="sm active" onClick={() => onChange(langs.filter((l) => l !== code))}>
                {code} ×
              </button>
            ))}
          <input
            aria-label={t("{channel} 언어 코드 추가", { channel: spec.id.startsWith("custom_") ? spec.label : channelLabel(spec.id) })}
            className="sm lang-code-input"
            placeholder={t("코드 추가")}
            value={custom}
            onChange={(ev) => setCustom(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(custom.trim())) {
                onChange([...new Set([...langs, custom.trim()])]);
                setCustom("");
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
