/**
 * 신호를 의미 단위(후보)로 묶는 순수 규칙.
 * 수집기는 signals를 넣고, 이 함수가 어느 후보 키에 속하는지 결정한다.
 */

export type SignalLike = {
  kind:
    | "release"
    | "pr_merged"
    | "repo_created"
    | "readme_changed"
    | "star_milestone"
    | "download_milestone"
    | "blog_post"
    | "omp_session"
    | "commit_batch";
  repo: string;
  ref: string;
  occurredAt: number;
  payload: Record<string, unknown>;
};

export type CandidateType = "release" | "new-repo" | "milestone" | "blog" | "in-progress";

export type ClusterKey = { type: CandidateType; key: string; title: string };

const DAY = 24 * 60 * 60 * 1000;

/** 최근 7일에 병합된 PR이 이만큼 쌓이면 진행 중 글감이 된다. */
export const PR_THRESHOLD = 3;

/**
 * 규칙:
 * - release → release:{repo}@{tag}. 그 앞 30일의 pr_merged는 같은 후보에 붙는다.
 * - repo_created / readme_changed(신규 30일 내) → new-repo:{repo}
 * - star_milestone / download_milestone → milestone:{repo}#{metric}-{threshold}
 * - blog_post → blog:{ref}
 * - pr_merged가 최근 릴리스 뒤에 3개 이상 쌓이면 → in-progress:{repo}:{weekKey}. 릴리스 직전 30일의 PR은 그 릴리스에 붙는다.
 * - commit_batch(PR 없이 main에 바로 올린 의미 있는 커밋 묶음) → in-progress:{repo}:{weekKey}
 * - omp_session은 단독 후보가 되지 않고, 같은 repo·기간의 후보에 근거로만 붙는다.
 */
export function clusterKeyFor(signal: SignalLike, context: { latestReleaseAt?: number; repoCreatedAt?: number; recentPrCount?: number }): ClusterKey | null {
  const { kind, repo, payload } = signal;
  switch (kind) {
    case "release": {
      const tag = String(payload.tag ?? signal.ref);
      return { type: "release", key: `release:${repo}@${tag}`, title: `${repo} ${tag}` };
    }
    case "repo_created":
      return { type: "new-repo", key: `new-repo:${repo}`, title: repo };
    case "readme_changed": {
      const isNew = context.repoCreatedAt !== undefined && signal.occurredAt - context.repoCreatedAt < 30 * DAY;
      return isNew ? { type: "new-repo", key: `new-repo:${repo}`, title: repo } : null;
    }
    case "star_milestone":
    case "download_milestone": {
      const metric = kind === "star_milestone" ? "stars" : "downloads";
      const threshold = Number(payload.threshold ?? 0);
      return { type: "milestone", key: `milestone:${repo}#${metric}-${threshold}`, title: `${repo} ${metric} ${threshold}` };
    }
    case "blog_post":
      return { type: "blog", key: `blog:${signal.ref}`, title: String(payload.title ?? signal.ref) };
    case "pr_merged": {
      // 최근 릴리스 직전 30일 안에 머지된 PR은 그 릴리스의 내용이다. 릴리스 뒤에 머지된 PR은 다음 글감이 된다.
      const inRelease = context.latestReleaseAt !== undefined && signal.occurredAt <= context.latestReleaseAt && context.latestReleaseAt - signal.occurredAt < 30 * DAY;
      if (inRelease) return null;
      if ((context.recentPrCount ?? 0) < PR_THRESHOLD) return null;
      const week = weekKey(signal.occurredAt);
      return { type: "in-progress", key: `in-progress:${repo}:${week}`, title: `${repo} (${week})` };
    }
    case "commit_batch": {
      const week = weekKey(signal.occurredAt);
      return { type: "in-progress", key: `in-progress:${repo}:${week}`, title: `${repo} (${week})` };
    }
    case "omp_session":
      return null;
  }
}

export function weekKey(ts: number): string {
  const d = new Date(ts);
  const year = d.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const week = Math.floor((ts - start) / (7 * DAY)) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/**
 * 마일스톤 임계값. 넘어선 가장 큰 값을 돌려준다 (이미 기록된 값보다 클 때만).
 * 이전 값이 없으면(처음 연결한 저장소) 기준선만 잡고 마일스톤으로 보지 않는다. 5,496 스타인 저장소를 연결했다고 "5000 stars" 글감이 생기면 안 된다.
 */
export const STAR_THRESHOLDS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
export const DOWNLOAD_THRESHOLDS = [100, 500, 1000, 5000, 10000, 50000];

export function crossedThreshold(prev: number | undefined, now: number, thresholds: number[]): number | null {
  if (prev === undefined) return null;
  const p = prev;
  let crossed: number | null = null;
  for (const t of thresholds) if (p < t && now >= t) crossed = t;
  return crossed;
}

/**
 * 글감의 단위는 "저장소 × 10일 창"이다. 창 안의 신호(릴리스·마일스톤·진행 중)는 한 글감에 쌓인다.
 * 글감의 type/title은 가장 강한 신호가 정한다: release > new-repo > in-progress > milestone.
 */
export const WINDOW_DAYS = 10;
const TYPE_RANK: Record<CandidateType, number> = { release: 4, "new-repo": 3, "in-progress": 2, milestone: 1, blog: 0 };

export function strongerType(a: CandidateType, b: CandidateType): CandidateType {
  return TYPE_RANK[b] > TYPE_RANK[a] ? b : a;
}

/** 저장소 창 키. 창의 시작일(UTC)로 만든다. */
export function windowKey(repo: string, startedAt: number): string {
  return `repo:${repo}:${new Date(startedAt).toISOString().slice(0, 10)}`;
}

export function inWindow(candidateCreatedAt: number, now: number): boolean {
  return now - candidateCreatedAt < WINDOW_DAYS * DAY;
}
