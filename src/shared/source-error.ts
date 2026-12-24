/** 저장소 이름이 붙는 경고들. 한 소스에 여러 종류가 있으면 줄마다 하나씩 저장한다. */
const NAMED = [["GitHub repository unavailable", ", "], ["GitHub partial collection failure", ", "], ["GitHub permission missing", "; "], ["GitHub repositories skipped (private)", ", "]] as const;
export type SourceWarnings = { unavailable?: string[]; failed?: string[]; missing?: string[]; skipped?: string[] };

export function warningText(w: SourceWarnings): string | undefined {
  const lists = [w.unavailable, w.failed, w.missing, w.skipped];
  return NAMED.flatMap(([label, separator], i) => (lists[i]?.length ? [`${label}: ${lists[i].join(separator)}`] : [])).join("\n") || undefined;
}

/** 저장소 하나만 다시 확인했을 때: 그 저장소(names: 요청한 이름과 GitHub이 돌려준 지금 이름)의 예전 경고만 새 결과로 바꾸고 나머지 저장소의 경고는 남긴다. */
export function replaceWarnings(before: string | undefined, names: string[], now: SourceWarnings): string | undefined {
  const checked = new Set(names.map((name) => name.toLowerCase()));
  const lines = (before ?? "").split("\n");
  const [unavailable, failed, missing, skipped] = NAMED.map(([label, separator]) => {
    const line = lines.find((l) => l.startsWith(`${label}: `));
    return line ? line.slice(label.length + 2).split(separator).filter((entry) => !checked.has(entry.split(" (")[0].toLowerCase())) : [];
  });
  return warningText({ unavailable: [...unavailable, ...(now.unavailable ?? [])], failed: [...failed, ...(now.failed ?? [])], missing: [...missing, ...(now.missing ?? [])], skipped: [...skipped, ...(now.skipped ?? [])] });
}

/** 저장된 오류를 종류마다 하나씩. 여러 줄짜리 예외가 같은 안내를 되풀이하지 않게 한다. */
export const sourceErrors = (error: string) => [...new Map(error.split("\n").map(sourceError).map((issue) => [issue.kind, issue] as const)).values()];

/** 구버전의 저장된 오류도 읽되, 화면에는 원시 API URL이나 예외를 노출하지 않는다. */
export function sourceError(error: string): { kind: "auth" | "access" | "permission" | "partial" | "skipped" | "rate" | "invalid" | "unknown"; retryAt?: string; detail?: string } {
  const permission = /GitHub permission missing: (.+)$/.exec(error);
  if (permission) return { kind: "permission", detail: permission[1] };
  const partial = /GitHub partial collection failure: (.+)$/.exec(error);
  if (partial) return { kind: "partial", detail: partial[1] };
  const skipped = /GitHub repositories skipped \(private\): (.+)$/.exec(error);
  if (skipped) return { kind: "skipped", detail: skipped[1] };
  if (/GitHub 토큰이 없습니다|No GitHub token|GitHub .*→ 401/.test(error)) return { kind: "auth" };
  if (/GitHub rate limit/.test(error)) return { kind: "rate", retryAt: /reset ([^)]+)/.exec(error)?.[1] };
  const unavailable = /GitHub repository unavailable(?:: (.+))?$/.exec(error);
  if (unavailable) return { kind: "access", detail: unavailable[1] };
  if (/Invalid GitHub target/.test(error)) return { kind: "invalid" };
  return { kind: "unknown" };
}
