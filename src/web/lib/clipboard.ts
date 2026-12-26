/**
 * 글자를 클립보드에 쓴다. https나 localhost가 아닌 주소(직접 설치한 서버를 http://서버:8790으로 열 때)에는
 * navigator.clipboard가 없다. 그때는 숨긴 칸을 골라 예전 방식으로 복사하고, 그것도 막히면 던진다.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const focused = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.setAttribute("aria-hidden", "true");
  // 글자가 16px보다 작으면 iOS가 화면을 확대한다. 화면 안에 두어 스크롤이 움직이지 않게 한다.
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.setSelectionRange(0, text.length);
    if (!document.execCommand?.("copy")) throw new Error("copy blocked");
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

/** 이 주소에서 브라우저가 클립보드를 주는지. 주지 않으면 다시 눌러도 같은 이유로 실패한다. */
export const clipboardAvailable = () => Boolean(navigator.clipboard);
