import { blogAddress } from "@shared/blog";

/** 게시글 링크 칸에 넣은 값. 비우면 "", 앞부분(https://)을 빼고 붙여 넣어도 받고, 웹 주소가 아니면 null. */
export function postLink(input: string): string | null {
  if (!input.trim()) return "";
  const address = blogAddress(input);
  try {
    const { protocol, hostname } = new URL(address);
    return /^https?:$/.test(protocol) && /[^.]\.[^.]/.test(hostname) ? address : null;
  } catch {
    return null;
  }
}
