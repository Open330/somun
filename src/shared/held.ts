/** 같은 저장소의 다른 글감이 소개 초안을 맡아 이 글감의 초안을 쓰지 않은 이유. 판단 설명의 첫 줄에 들어간다. [한국어, 영어] */
export const RESERVED_REASON = ["같은 저장소의 다른 글감이 소개 초안을 맡고 있어 이 글감의 초안은 자동으로 만들지 않았습니다.", "Another candidate of this repository already holds the introduction draft, so no draft was created automatically for this one."] as const;
export const HELD_REASON = ["같은 저장소의 다른 글감에 소개 초안이 이미 있습니다. 그 초안을 먼저 확인해 주세요. 이 글감으로도 쓰려면 글감 화면에서 ‘그래도 초안 쓰기’를 눌러 주세요.", "Another story from this repository already has an introduction draft. Check that draft first. To write from this story too, choose “Write draft anyway” on the story page."] as const;
/** 사용자가 직접 눌렀는데 소개를 맡은 초안이 아직 쓰이는 중일 수 있을 때. "자동으로"라고 하지 않고 다음에 할 일을 알린다. */
export const ASKED_RESERVED_REASON = ["같은 저장소의 다른 글감이 소개 초안을 맡고 있습니다. 그 초안을 먼저 확인해 주세요. 이 글감으로도 쓰려면 글감 화면에서 ‘그래도 초안 쓰기’를 눌러 주세요.", "Another story from this repository is handling the introduction draft. Check that draft first. To write from this story too, choose “Write draft anyway” on the story page."] as const;
/** 위와 같지만 점수가 기준을 넘은 글감. 이때 글감 화면에는 ‘그래도 초안 쓰기’가 없고 ‘초안 쓰기’만 있다. */
export const ASKED_RESERVED_READY_REASON = ["같은 저장소의 다른 글감이 소개 초안을 맡고 있습니다. 그 초안을 먼저 확인해 주세요. 이 글감으로도 쓰려면 글감 화면에서 ‘초안 쓰기’를 눌러 주세요.", "Another story from this repository is handling the introduction draft. Check that draft first. To write from this story too, choose “Write draft” on the story page."] as const;
/** 위와 같지만 알릴 변경이 없는 글감. 이때는 소개 글만 쓸 수 있어 글감 화면에 다른 초안 버튼이 없다. */
export const ASKED_RESERVED_EMPTY_REASON = ["같은 저장소의 다른 글감이 소개 초안을 맡고 있습니다. 그 초안을 먼저 확인해 주세요. 이 글감으로도 쓰려면 글감 화면에서 ‘서비스 처음 소개하기’를 눌러 주세요.", "Another story from this repository is handling the introduction draft. Check that draft first. To write from this story too, choose “Introduce the service” on the story page."] as const;
/** 소개한 적 없는 저장소지만 이번 변경에 알릴 것이 없어 쉬는 이유. 소개 글은 사용자가 직접 시킬 때 쓴다. */
export const QUIET_REASON = ["이번 변경은 의존성이나 문서 정리처럼 이용자에게 달라지는 것이 없어 초안을 쓰지 않았습니다. 제품을 처음 소개하는 글을 쓰려면 글감 화면에서 ‘서비스 처음 소개하기’를 눌러 주세요.", "Nothing in this update changes what users see, such as dependency or documentation upkeep, so no draft was written. To introduce the product, choose “Introduce the service” on the story page."] as const;
/** 2026-12-28 전에 저장한 판단에 남아 있는 옛 문구("글감을 열어 …")를 지금 문구로 바꾼다. */
const current = (line: string) => line.replace("글감을 열어 ‘", "글감 화면에서 ‘").replace(/open it and choose (“[^”]+”)\.$/, "choose $1 on the story page.");
const HELD = new Set<string>([...RESERVED_REASON, ...HELD_REASON, ...ASKED_RESERVED_REASON, ...ASKED_RESERVED_READY_REASON, ...ASKED_RESERVED_EMPTY_REASON, ...QUIET_REASON]);

/** 목록에 보일 판단 이유 한 줄. 초안이 이미 있으면 "초안을 쓰지 않은 이유"는 건너뛴다. */
export function reasonLine(reasoning: string | undefined, hasDraft: boolean): string {
  const lines = (reasoning ?? "").split("\n");
  if (hasDraft && HELD.has(current(lines[0]))) return lines.slice(1).find((line) => line.trim()) ?? "";
  return lines[0];
}
