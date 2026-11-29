/** 금지어 비교용. 전각·호환 문자, 보이지 않는 문자, 여러 칸 띄우기와 줄바꿈, 하이픈 변형으로 피해 가지 못하게 한다. */
export const normalizeForMatch = (value: string) =>
  value.normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").toLowerCase();

/**
 * 본문이 승인 문장으로 시작하면 그 문장이 끝나는 위치(원래 본문 기준), 아니면 undefined.
 * 비교는 normalizeForMatch 기준이라 승인 문장 lint와 후처리(어미 변환 보호)가 같은 범위를 본다.
 */
export function approvedPrefixEnd(body: string, approved: string): number | undefined {
  const target = normalizeForMatch(approved).trim();
  // 정규화한 본문이 승인 문장으로 시작하지 않으면 위치를 찾지 않는다(긴 본문에서 제곱 시간이 걸린다, Codex 검토 10회).
  if (!target || !normalizeForMatch(body).trimStart().startsWith(target)) return undefined;
  for (let end = 1; end <= body.length; end++) {
    if (normalizeForMatch(body.slice(0, end)).trimStart() === target) return end;
  }
  return undefined;
}
