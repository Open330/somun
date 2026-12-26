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
  // 다른 창이 떠 있으면 숨긴 칸이 초점을 얻지 못하고 화면에서 골라 둔 다른 글이 복사될 수 있다. 복사되는 내용을 직접 적고, 적었을 때만 성공으로 본다.
  let written = false;
  const write = (ev: ClipboardEvent) => {
    if (!ev.clipboardData) return;
    ev.clipboardData.setData("text/plain", text);
    ev.preventDefault();
    ev.stopImmediatePropagation();
    written = true;
  };
  document.addEventListener("copy", write, true);
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.setSelectionRange(0, text.length);
    if (!document.execCommand?.("copy") || !written) throw new Error("copy blocked");
  } finally {
    document.removeEventListener("copy", write, true);
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

/** 이 주소에서 브라우저가 클립보드를 주는지. 주지 않으면 누른 직후에만 복사할 수 있다(서버 응답을 오래 기다리면 막힌다). */
export const clipboardAvailable = () => Boolean(navigator.clipboard);
