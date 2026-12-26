/** RSS로 모은 블로그 글감의 저장소 칸. 내부 표시라 프롬프트·화면·초안에 그대로 내보내지 않는다. */
const PREFIX = "blog:";

/** 블로그 글 글감이면 블로그 주소(host), 아니면 undefined. 제목 다시 짓기(blog-retitle:)는 해당하지 않는다. */
export const blogHost = (repo: string | undefined): string | undefined => (repo?.startsWith(PREFIX) ? repo.slice(PREFIX.length) : undefined);

/** 사람이 넣은 블로그 주소. "blog.example.com"처럼 앞부분을 빼고 넣어도 받는다. */
export const blogAddress = (input: string): string => {
  const value = input.trim();
  return /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value.replace(/^\/+/, "")}`;
};

/** 화면에 보일 출처 이름. */
export const sourceLabel = (repo: string): string => blogHost(repo) ?? repo.replace(/^blog-retitle:/, "");
