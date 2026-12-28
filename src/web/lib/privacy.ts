/** 서버에 운영자와 문의처가 있을 때만 index.html에 표시가 붙는다(server/seo.ts). 없으면 안내 화면과 링크를 열지 않는다. */
export const privacyEnabled = (): boolean => document.querySelector('meta[name="somun-privacy"]') !== null;
