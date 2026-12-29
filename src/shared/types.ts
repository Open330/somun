/** 서버와 웹이 공유하는 도메인 타입. DB 행과 API 응답의 모양. */
import type { Channel, ChannelLangs, CustomChannel } from "../core/channels.js";
import type { CheckItem } from "../core/launch-check.js";
import type { CopyIssue } from "../core/consistency.js";
export type { Channel, ChannelLangs, CustomChannel } from "../core/channels.js";

export type SourceKind = "github" | "npm" | "blog" | "sessions" | "omp";
export type SignalKind = "release" | "pr_merged" | "repo_created" | "readme_changed" | "star_milestone" | "download_milestone" | "blog_post" | "omp_session" | "commit_batch";
export type CandidateType = "release" | "new-repo" | "milestone" | "blog" | "in-progress";
export type CandidateStatus = "new" | "judged" | "drafted" | "published" | "dropped" | "deferred";
export type Decision = "draft" | "defer" | "ask";
export type DraftStatus = "proposed" | "edited" | "copied" | "dropped";
export type FeedbackReason = "wrong_facts" | "voice" | "wrong_channel" | "not_yet" | "not_worth" | "other";
/** 화면 언어. 서버가 만드는 사용자용 문장(오류, 판단 이유, 알림)과 모델에게 시키는 설명 언어도 따른다. */
import type { Locale } from "./locale.js";
export type { Locale };
export type LlmProvider = "gemini" | "anthropic" | "openai" | "local-agent";
/**
 * lesson: 수정·버림에서 문체 규칙 한 줄을 뽑는다. profile: 저장소 프로필을 만든다(local-agent 모드).
 * 둘은 글감에 딸린 생성 단계가 아니라서 생성 진행 상태에 보이지 않는다.
 */
export type JobKind = "digest" | "judge" | "draft" | "lesson" | "profile";
/** 글감 생성 단계(digest → judge → draft)가 아닌 작업. */
export const SIDE_JOB_KINDS = ["lesson", "profile"] as const;
export type GenerationKind = Exclude<JobKind, (typeof SIDE_JOB_KINDS)[number]>;
/** retitle: 이미 게시한 블로그 글의 제목 후보(app/blog-retitle). blog 채널에만 쓴다. */
export type DraftPurpose = "introduction" | "update" | "retitle";
/** Official source used for an excerpt or adapted draft; this does not certify the current, possibly edited body. */
export type SourceExcerptOrigin = { url: string; adapted?: true; sourceBody?: string };
export type HomepageCopyUnit = { id: string; language: string; heading: string; paragraph: string; parentId?: string };
/** llm_jobs.meta. 생성 당시 초안 목적 또는 프로필의 저장소·README 해시. */
export type JobMeta = { /** 본인 Claude로 쓰는 글(core/own-writer). reread는 다시 읽기를 시킨 로컬 작업의 클레임. */ ownWriter?: { reread?: string }; /** 공유 모델 기준을 확인하고 넣은 작업. repos는 글감 저장소 말고 프롬프트에 내용이 들어간 저장소. 없으면 공유 모델로 돌리지 않는다. scheduled는 요청 밖에서 넣은 작업이라 부르기 직전에 지역을 다시 본다. */ shared?: { repos: string[]; scheduled?: true }; /** 사용자가 직접 "초안 준비"를 눌러 시작한 분석. 판단 점수가 기준보다 낮아도 초안 하나를 쓴다. */ requested?: boolean; /** 이 분석·초안이 끝나기 전에 사용자가 글감을 보류했다. 끝나도, 이어지는 단계도 보류를 풀지 않는다. */ deferred?: boolean; /** 초안 요청이 그대로 쓰라고 한 승인 문장(PromptSpec.approvedLine). */ approvedLine?: string; /** 초안 프롬프트를 만든 순간의 원문 범위. 완료 때 근거가 바뀌어도 모델이 실제로 본 범위를 초안에 남긴다. */ sourceScope?: "readme"; sourceExcerpt?: SourceExcerptOrigin; /** 재생성 시 빈 줄·Markdown 제목을 포함한 편집 지시 전체. */ editorInstruction?: string; digestSourceHash?: string; digestRevision?: string; draftPurpose?: DraftPurpose; repo?: string; readmeHash?: string; /** 자동 처리(새 글감 순회)가 시작한 작업. 공유 한도의 마지막 몫을 쓰지 않는다. */ background?: boolean; /** 처음 요청한 시각. 다시 시도해도 유지된다. */ queuedAt?: number };
export type JobStatus = "pending" | "claimed" | "done" | "failed";

export type RubricScores = { runnable: number; numbers: number; lesson: number; novelty: number; audience: number };

export type HomepageSource = {
  url: string; finalUrl?: string; collectedAt: number;
  status: "ok" | "failed" | "unsupported" | "too_large" | "empty";
  text?: string; truncated: boolean; language?: string; siteName?: string; copyUnits?: HomepageCopyUnit[];
};

export type Evidence = {
  /** 블로그 제목 다시 짓기 요청(app/blog-retitle). 글 원문은 readmeForChecks에 둔다. */
  retitle?: import("../core/retitle.js").RetitleBrief;
  /** 첫 소개용으로 원문에서 뽑아 검증한 사실(app/intro-pipeline). hash가 원문과 맞을 때만 다시 쓴다. */
  introFacts?: { hash: string; facts: import("../core/intro-facts.js").IntroFacts };
  /** 첫 소개에 넣을 계기·배운 점·잰 값. 원문 인용만 담는다(core/story). */
  story?: { hash: string; story: import("../core/story.js").Story };
  repo: string; repoUrl: string; description?: string; version?: string; releaseNotes?: string; stars?: number; forks?: number;
  commitCount?: number; releaseCount?: number; firstReleaseAt?: string; language?: string; license?: string; homepage?: string;
  npmPackage?: string; npmMonthlyDownloads?: number; demoAsset?: string; limitations?: string[]; /** 한계의 출처. readme면 다음 수집 때 README 결과로 통째로 바뀐다. */ limitationsSource?: "readme" | "digest"; readmeExcerpt?: string;
  /** README가 실험·로컬 전용으로 표시한 기능(절 제목). */ experimental?: string[];
  mergedPrTitles?: string[]; ompSummary?: string; commitSubjects?: string[]; highlights?: string[]; highlightsAt?: number;
  /** 실제 생성 작업이 사용한 요약 계약. 조건 준수·사실 정확성을 인증하지 않는다. */
  digestRevision?: string;
  /** 이 요약 작업이 실제로 읽은 저장 원자료의 지문. */
  digestSourceHash?: string;
  /** 이 글감에 연결된 PR 원문. 제목만으로는 기능 조건을 알 수 없다. */
  mergedPrDetails?: { number: number; title: string; body: string; url: string; bodyTruncated?: boolean }[];
  /** 원자료에서 찾지 못한 수치가 있어 highlights에서 뺀 요약. 판단·초안에 들어가지 않는다. */
  unverifiedHighlights?: { text: string; numbers: string[] }[];
  /** 이 창에서 넘은 임계. 글감이 아니라 사실로 쓴다. */
  /** 요약 모델이 이번 변경을 모두 정리 작업(의존성, CI, 오타)이라고 밝혔는가. */ upkeepOnly?: boolean; /** 처음 연결한 저장소를 소개하려고 만든 글감인가. */ introductionSeed?: boolean;
  milestones?: { metric: "stars" | "downloads"; threshold: number; at: number }[];
  /** 이 글감에 묶인 릴리스들의 노트(최신 릴리스 포함). 요약과 수치 대조가 최신 노트 하나만 보지 않게. */
  windowReleaseNotes?: { tag: string; notes: string; at?: number }[];
  /** 공식 홈페이지에서 수집한 주본문. 실패한 수집은 본문을 재사용하지 않는다. */
  homepageSource?: HomepageSource;
  /** 소개 작성과 수치·주장 대조에 쓰는 README 원문(새 수집은 최대 32000자). */
  readmeForChecks?: string;
  /** 없으면 이전 수집 자료라 완전성은 알 수 없다. */
  readmeTruncated?: boolean;
};

/** 로컬 워커가 CLI 출력에서 읽은 호출 사용량. 서버가 계정에 귀속해 jiun-api로 보고한다. */
export type LocalUsage = { provider: "anthropic" | "openai"; model: string; startedAt: number; latencyMs: number; inputTokens: number; outputTokens: number; cachedInputTokens: number; status: "success" | "error" };

export type LlmConfig = { provider: LlmProvider; model?: string; draftModel?: string; apiKey?: string; baseUrl?: string; agentCli?: "claude" | "codex" };

export type Settings = {
  /** 공유 모델을 쓰려고 만 18세 이상이라고 확인한 시각. 생년월일은 받지 않는다. */
  sharedModelAdultAt?: number;
  /** 판단 합계의 척도. 10이면 가중 합계를 10점 만점으로 환산한 척도로 기준값을 저장한 것이다. 없으면 예전(가중 원점수) 척도. */
  rubricScale?: 10;
  rubricWeights: RubricScores;
  draftThreshold: number;
  deferThreshold: number;
  /** 채널별 활성 언어. 비어 있으면 그 채널은 꺼진 것. */
  channelLangs: ChannelLangs;
  /** 계정별 커스텀 채널과 편집 정체성 프리셋. */
  customChannels?: CustomChannel[];
  bannedPhrases: string[];
  llm: LlmConfig;
  /** 새 글감 처리 방식. manual: 모아만 두고 사용자가 고른 것만 판단. auto: 최근 recentDays 안에 갱신된 글감은 자동으로 판단·초안. */
  watch: WatchSettings;
  /** 문체: 프리셋 + 자유 지침. useExamples가 꺼져 있으면 사용자가 복사한 글을 문체 예시로 프롬프트에 넣지 않는다. */
  voice: VoiceSettings;
  /** 화면 상태. 온보딩 체크리스트를 닫은 시각 등. */
  ui?: { onboardingDismissedAt?: number; notifyTipDismissedAt?: number; locale?: Locale };
  /** 알림. Discord 웹훅 하나. weekly면 월요일 10:00 KST에 요약을, drafts면 글감의 첫 초안이 준비될 때 글을 보낸다. */
  notify?: { discordWebhookUrl?: string; weekly: boolean; drafts?: boolean; lastSentAt?: number };
  /** 이번 주 한 편. 서버가 고른다(설정 PATCH로는 바꿀 수 없다). history는 지난 주들에 고른 글감(같은 것을 매주 다시 고르지 않게). */
  weeklyPick?: { candidateId: number; week: string; pickedAt: number; history: number[]; skipped?: number[]; prepareAttempts?: number };
  /** 복사할 때 홈페이지·App Store 링크에 채널 표시(utm, ct)를 붙인다. 기본 켜짐. */
  trackLinks?: boolean;
};
export type WatchSettings = { mode: "manual" | "auto"; recentDays: number };
export type VoiceSettings = { preset: string; guide: string; useExamples: boolean; chosenAt?: number };

/** GitHub App 설치가 볼 수 있는 저장소 하나. 고르기 화면용. */
export type InstallationRepo = { fullName: string; description?: string; pushedAt?: number; stars: number; language?: string; fork: boolean; archived: boolean; isPrivate: boolean; watched: boolean };
/** 화면에 주는 설정. 키 원문 대신 설정 여부와 끝자리만. */
export type SettingsView = Omit<Settings, "llm" | "notify"> & { llm: Omit<LlmConfig, "apiKey"> & { apiKeySet: boolean; credentialsConfigured?: boolean; apiKeyHint?: string }; notify?: { weekly: boolean; drafts?: boolean; lastSentAt?: number; discordWebhookSet: boolean } };

export type Source = { id: number; kind: SourceKind; targets: string[]; options?: Record<string, string>; enabled: boolean; lastPolledAt?: number; lastError?: string };

export type Judgment = { id: number; candidateId: number; scores: RubricScores; total: number; reasoning: string; angle?: string; decision: Decision; suggestedChannels: Channel[]; model: string; overriddenDecision?: "draft" | "drop" | "defer"; overrideReason?: string; purpose?: DraftPurpose; createdAt: number };

/** 올리기 전 홈페이지 점검. items가 비어 있으면 점검할 홈페이지가 없거나(GitHub 페이지 포함) 열리지 않은 것. */
/** 사이트맵 하위 페이지 점검 결과. 고칠 곳이 있는 페이지만 담고, 몇 개를 봤는지는 따로 센다. */
/** missedSitemaps: 사이트맵 색인에서 열지 못한 하위 사이트맵 수(그 안의 페이지는 total에 없다). */
export type LaunchCheckPages = { checked: number; unreachable: number; total: number; issues: { url: string; items: CheckItem[] }[]; missedSitemaps?: number };
/** partial: 사이트맵이 잠시 실패했거나 열지 못한 페이지가 있어 다 보지 못했다(몇 분 뒤 다시 점검한다). */
export type LaunchCheck = { homepage?: string; items: CheckItem[]; checkedAt?: number; unreachable?: boolean; pages?: LaunchCheckPages; partial?: boolean; copy?: CopyIssue[] };

export type LintResult = { rule: string; ok: boolean; detail?: string };

/** 본인 Claude가 글을 대조하며 남긴 것(초안 점검 기록 own_writer의 args.notes). 구절은 자료에 글자 그대로 있는 것만 남긴다. */
export type DraftNotes = {
  sources: { sentence: string; quote: string; place: "release" | "pr" | "commit" | "readme" | "why" | "limits" | "homepage" | "description" }[];
  /** sentence: 넣은 변경을 말한 글의 문장. 고치면서 지웠는지 이것으로 안다. */
  changes: { change: string; used: boolean; sentence?: string; why?: string }[];
};

export type ConditionConfirmation = { revision: string; reviewedBy: string; reviewedAt: number };
/** autoChecked: 이용자의 Claude가 조건 원문을 모두 읽고 글과 대조했으며 남은 문제가 없는 글. 직접 확인을 요구하지 않는다. */
export type ConditionReviewState = { required: boolean; autoChecked?: true; revision: string; confirmedAt?: number; sources: { kind: "readme" | "homepage" | "release" | "pr" | "profile"; ref: string; url?: string; incomplete?: boolean; excerpts: string[] }[] };
export type Draft = { sourceExcerpt?: SourceExcerptOrigin; conditionReview?: ConditionReviewState; purpose?: DraftPurpose; id: number; candidateId: number; channel: Channel; lang: string; version: number; title?: string; body: string; mediaHint?: string; lint: LintResult[]; status: DraftStatus; model: string; voice?: string; createdAt: number; updatedAt: number };

/** 지침 제안: 수정·버림에서 배운 한 줄 규칙. */
export type GuideSuggestion = { id: number; rule: string; category: "voice" | "structure" | "facts" | "format"; count: number; sources: { kind: "edit" | "drop"; draftId: number; at: number }[]; status: "pending" | "accepted" | "dismissed"; createdAt: number; updatedAt: number };

/** 발행 성과 요약. 채널·문체별 평균. */
/** avgStarDelta: 발행 후 7일 스타 증가 평균. avgExcessStars: 그중 발행 전 추세를 뺀 증가 평균. 인과 효과는 아니다. */
export type PerformanceSummary = { byChannel: { key: string; label: string; count: number; /** 스타를 잴 수 있는(블로그 글이 아닌) 게시 수. */ repoPosts?: number; /** 관측 완료, 동시 게시 없는 스타 표본 수. */ measured?: number; pending?: number; unattributed?: number; avgStarDelta?: number; avgExcessStars?: number; avgUniques?: number; avgLikes?: number }[]; byVoice: { key: string; count: number; /** 스타를 잴 수 있는(블로그 글이 아닌) 게시 수. */ repoPosts?: number; avgStarDelta?: number; avgExcessStars?: number; avgLikes?: number }[] ; /** 계정을 기록한 발행만. key는 "채널 @계정". */ byAccount?: { key: string; count: number; /** 스타를 잴 수 있는(블로그 글이 아닌) 게시 수. */ repoPosts?: number; measured?: number; avgStarDelta?: number; avgExcessStars?: number; avgLikes?: number }[] };

export type Candidate = { id: number; type: CandidateType; title: string; repo: string; key: string; evidence: Evidence; status: CandidateStatus; latestJudgmentId?: number; createdAt: number; updatedAt: number };

/** awaitingPublication: 복사했지만 게시 기록이 없는 판 수(게시 여부를 물을 대상). draftPreview: 아직 게시하지 않은 가장 최근 초안의 앞부분. */
export type CandidateListItem = Candidate & { unpublishedDraftCount?: number; awaitingPublication?: number; draftPreview?: { channel: Channel; text: string }; judgment: Judgment | null };

export type AutoStats = { likes?: number; comments?: number; reposts?: number; views?: number; score?: number; source: string };
export type PublicationStats = { /** 조회수(노출). 채널 분석 화면의 값을 직접 적는다. */ views?: number; likes?: number; comments?: number; reposts?: number; visits?: number; installs?: number; signups?: number };
/** url이 빈 문자열이면 URL 없이 사용자가 확인한 게시다. */
export type Publication = { id: number; candidateId: number; draftId?: number; channel: Channel; lang?: string; url: string; publishedAt: number; account?: string; manualStats?: PublicationStats; autoStats?: AutoStats; autoStatsAt?: number };

export type MetricPoint = { at: number; stars: number; uniques?: number; downloads?: number };
export type PublicationWithMetrics = Publication & {
  candidateTitle: string; repo: string; baselineStars?: number; latestStars?: number; series: MetricPoint[]; voice?: string;
  observationStatus?: "pending" | "complete" | "insufficient";
  /** 발행 후 7일 스타 증가, 발행 전 추세로 기대한 증가, 그 차이. 인과 효과는 아니며 자료가 모자라면 없음. */
  starDelta7d?: number; expectedStarDelta7d?: number; excessStars7d?: number;
  /** 같은 저장소에 앞뒤 7일 안에 올린 다른 글 수. 채널별 스타 기여는 구분할 수 없다. */
  sharedWith?: number;
};

export type Example = { id: number; channel: Channel; lang: string; title?: string; body: string; source: "seed" | "approved" | "edited"; note?: string; active: boolean; createdAt: number };

export type KeyStatus = { label: string; todayCount: number; cap: number; cooldownUntil?: number; cooldownReason?: string; lastUsedAt?: number; lastQuotaId?: string };
/** 현재 계정의 모델 이용 상태. 공유 키 식별자·사용량은 노출하지 않는다. */
/** 서버 키(공유 모델)를 쓸 수 없는 이유. private: 비공개 저장소, unknown_repo: 공개 여부를 확인하지 못함, europe: EEA·영국·스위스 접속, unknown_region: 접속 국가를 확인하지 못함. */
export type SharedBlock = "private" | "unknown_repo" | "europe" | "unknown_region" | "age";

export type ModelAvailability = {
  mode: "shared" | "user" | "local" | "missing";
  /** shared일 때만: 지금 접속한 지역이나 나이 확인(age) 때문에 공유 모델을 쓸 수 없다. 본인 키와 로컬 에이전트는 쓸 수 있다. */
  blocked?: Extract<SharedBlock, "europe" | "unknown_region" | "age">;
  sharedUsage?: { used: number; limit: number | null; resetAt: number; pendingLimit: number };
  /** 연결한 본인 Claude로 글을 쓸 때만: 사용량이 본인 몫임을 알리는 문구를 고른다. */
  ownClaude?: "anthropic" | "local-agent";
  checkedAt: number;
  models: { purpose: "analysis" | "draft"; model: string; state: "ready" | "waiting" | "degraded" | "substituted" | "unknown" | "local" | "missing"; /** 최근 게이트웨이 응답을 관측한 시각. */ observedAt?: number; /** substituted: 최근 요청에 실제 응답한 모델. */ answeredBy?: string; retryAt?: number; /** degraded: 최근 실패한 HTTP 상태(예: 503). */ lastStatus?: number }[];
};

/** background: 예약 작업이 이은 계획. 이어지는 초안도 공유 한도의 자동 작업 몫으로 센다. */
export type GenerationPlan = { introduction?: boolean; targets: { channel: Channel; lang: string }[]; instruction?: string; background?: boolean };
/** 아직 글감이 되지 않은 저장소에 최근 7일 동안 쌓인 PR 수와, 글감이 되기까지 남은 수. */
export type PrProgress = { repo: string; merged: number; needed: number };

export type JobProgress = { id: number; kind: JobKind; candidateId: number; /** profile 작업의 저장소. */ repo?: string; channel?: Channel; lang?: string; status: JobStatus; executor: "local" | "server"; error?: string; createdAt: number; finishedAt?: number };

export type Job = { ownWriter?: JobMeta["ownWriter"]; /** 서버 작업자가 초안 요청에 붙인 이야기. 저장하지 않는다. */ story?: import("../core/story.js").Story; sourceExcerpt?: SourceExcerptOrigin; editorInstruction?: string; approvedLine?: string; continuation?: GenerationPlan; /** 공유 모델 기준을 확인하고 넣은 작업(JobMeta.shared). */ shared?: { repos: string[]; scheduled?: true }; /** 글감이 없는 작업(프로필)의 저장소. */ repo?: string; /** 자동 처리가 시작한 작업(공유 한도의 마지막 몫을 쓰지 않는다). */ background?: boolean; id: number; kind: JobKind; candidateId: number; channel?: Channel; lang?: string; system: string; user: string; schemaJson: string; status: JobStatus; runner?: string; error?: string; createdAt: number };

/** 저장소 프로필: 정체성의 기준선. 다이제스트·판단·초안이 "이 프로젝트는 이런 것"으로 받는다. */
export type RepoProfile = {
  what: string;
  audience: string;
  /** 왜 만들었나. 작성자가 README나 프로필에 직접 적은 동기만. 없으면 빈 문자열(초안은 동기를 지어내지 않는다). */
  why: string;
  claims: string[];
  stage: "experiment" | "beta" | "stable" | "archived" | "unknown";
  limitations: string[];
  naming: string;
  avoid: string[];
  /** 공개하지 않은 기능(운영에서 꺼 두었거나 아직 알리지 않을 것). 사용자만 적는다. README에 있어도 초안은 언급하지 않는다. */
  unreleased: string[];
  /** 사용자가 승인한 첫 소개 한 줄(한국어·영어). 사용자만 적는다. 첫 소개 초안은 이 문장을 첫 문장으로 쓴다. */
  oneLinerKo?: string;
  oneLinerEn?: string;
  /** 사용자가 직접 만든 제품이라고 표시했다. 사용자만 켠다. 켜져 있으면 Show GN 첫 소개가 승인 문장 뒤에 작성자 문장을 붙인다(2026-11-30 사용자 결정). */
  authored?: boolean;
};
/** 제품 표 한 줄(app/products). 수치는 가장 최근 글감의 수집값이다. */
export type ProductRow = { repo: string; name: string; oneLinerKo?: string; oneLinerEn?: string; homepage?: string; stars?: number; candidateId?: number; lastPublishedAt?: number; stage: RepoProfile["stage"]; status: "ready" | "needs_line" | "hold" };

/** auto: 직접 수정한 칸의 자동 값. 되돌리면 이 값이 된다(모델이 채우지 않는 칸은 비어 있다). */
export type RepoProfileView = { repo: string; profile: RepoProfile; editedFields: (keyof RepoProfile)[]; auto: Partial<RepoProfile>; model: string; updatedAt: number };

export type CandidateDetail = { /** 공유 모델을 쓰는 계정에서, 이 글감의 저장소가 비공개로 확인되어 공유 모델로는 분석·초안을 만들 수 없다. 이미 만든 요약·초안은 그대로 보인다. */ sharedBlocked?: Extract<SharedBlock, "private">; unpublishedDraftCount?: number; /** 최근 자료를 정리했지만 알릴 변경이 없다. 소개가 아닌 초안 요청은 거절된다. rewritable은 그래도 다시 쓸 수 있는 "채널:언어"(게시 전 소개 초안이 있는 곳). */ nothingToAnnounce?: { rewritable: string[] }; candidate: Candidate; judgments: Judgment[]; drafts: Draft[]; publications: Publication[]; signals: { id: number; kind: SignalKind; title: string; occurredAt: number }[]; profile?: RepoProfileView; told: { text: string; publishedAt?: number; publishedChannel?: string; candidateId?: number }[]; consistency: { channel: Channel; langs: string[]; onlyIn: { lang: string; numbers: string[] }[] }[] };

/** SSE 이벤트: 어느 자원이 바뀌었는지만. 화면은 다시 fetch한다. */
export type ChangeEvent = { resource: "candidates" | "drafts" | "publications" | "settings" | "sources" | "examples" | "keys" | "jobs" | "reviews"; id?: number };

export type ConnectorsView = {
  github: { mode: "app" | "token" | "none"; appConfigured: boolean; appSlug?: string; installUrl?: string; installations: { id: number; account: string; repos: number; watched: number; updatedAt: number }[]; manualTargets: string[]; lastPolledAt?: number; lastError?: string };
  sessions: { lastUploadAt?: number; sessionCount14d: number; sources: string[] };
};

/** 복사한 초안의 수정량과 관측된 검토 결과. 학습의 인과 효과를 뜻하지 않는다.
 * avgEditRatio는 고친 복사본만의 평균이며, 고친 글이 없으면 없음. */
export type LearningBucket = { copied: number; unchangedRate: number; avgEditRatio?: number };
export type LearningStats = LearningBucket & {
  outcomes?: { generated: number; reviewed: number; prepared: number; published: number; unfinished: number; dropped: number; regenerations: number; medianReviewSeconds?: number; factReports: number; dropReasons: { reason: FeedbackReason; count: number }[] };
  byWeek: (LearningBucket & { week: string })[];
  /** 문체 설정 버전별. 처음 쓰인 순서. 설정을 바꾼 뒤 수정량이 줄었는지 본다. */
  byStyle: (LearningBucket & { styleKey: string; firstAt: number; current: boolean })[];
  byChannel: (LearningBucket & { channel: Channel })[];
  guideLines: number;
  activeOwnExamples: number;
};

/** 이번 주 한 편. 초안이 있으면 바로 검토할 판, 없으면 준비 중인지. */
export type WeeklyPickView = {
  candidateId: number;
  week: string;
  pickedAt: number;
  title: string;
  repo: string;
  type: CandidateType;
  /** 판단 합계(10점 만점). 판단 전이면 없음. */
  total?: number;
  reason?: string;
  draft?: { id: number; channel: Channel; lang: string; status: DraftStatus };
  preparing: boolean;
  /** 이 글감에 게시 기록이 있다. */
  posted: boolean;
};
