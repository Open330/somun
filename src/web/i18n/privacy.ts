import type { Locale } from "@shared/locale";

/**
 * 개인정보 안내 본문(somun.jiun.dev 기준). 실제로 저장하고 보내는 것만 적는다.
 * 저장 항목은 infra/db/schema.ts, 삭제 범위는 app/account.ts, 보관 기간은 app/scheduler.ts와 운영 백업 설정이 근거다.
 * 이 중 하나를 바꾸면 여기도 고친다. privacy.test.ts가 새 테이블이 빠졌는지 본다.
 */
export type PrivacySection = { id: string; title: string; paragraphs?: string[]; items?: [term: string, detail: string][] };

/** 시행일(YYYY-MM-DD). 정해지지 않은 동안은 null이고 화면에 "공개 전 초안"으로 표시된다. */
export const PRIVACY_EFFECTIVE_DATE: string | null = null;

export const PRIVACY: Record<Locale, PrivacySection[]> = {
  ko: [
    {
      id: "summary",
      title: "먼저 알아둘 것",
      items: [
        ["하는 일", "연결한 저장소와 블로그의 변경 내용을 모아 채널별 글 초안을 씁니다. 글을 대신 게시하지는 않습니다."],
        [
          "AI로 보내는 자료",
          "글감을 분석하고 초안을 쓸 때 저장소 내용의 일부가 Google Gemini로 갑니다. 비공개 저장소를 골랐다면 그 내용도 포함됩니다.",
        ],
        ["하지 않는 일", "광고를 싣거나 방문 분석 도구를 쓰지 않습니다. 개인정보를 팔지 않습니다."],
      ],
    },
    {
      id: "collect",
      title: "저장하는 정보와 쓰는 곳",
      items: [
        [
          "로그인 정보",
          "GitHub, Google, 카카오, 네이버 중 고른 곳에서 계정 번호, 사용자 이름, 표시 이름, 이메일, 프로필 이미지 주소, 로그인 연결 토큰을 받습니다. 운영자의 공용 로그인 서버(api.jiun.dev)가 보관하고 본인 확인에 씁니다. 소문 데이터베이스에는 계정 식별 번호만 저장합니다.",
        ],
        [
          "로그인 기록",
          "로그인 시각, 성공 여부, 이용한 서비스, 브라우저 정보와 IP 주소를 되돌릴 수 없게 바꾼 값을 로그인 서버에 남깁니다. 부정 이용을 찾는 데 씁니다.",
        ],
        [
          "GitHub 연결",
          "GitHub App을 설치한 계정 이름과 종류, 접근을 허용한 저장소 목록을 저장합니다. 설치한 본인인지 확인할 때 GitHub 사용자 번호와 이름을 잠시 보관합니다.",
        ],
        [
          "지켜보는 저장소와 블로그",
          "README, 릴리스 노트, 병합된 PR의 제목과 설명, 커밋 제목, 저장소 정보, 프로젝트 홈페이지와 블로그 글의 내용을 저장합니다. 별·포크 수, 최근 14일 방문자 수와 유입 경로, npm 다운로드 수도 저장합니다. 이 자료에 사람 이름이나 연락처가 적혀 있으면 함께 저장될 수 있습니다.",
        ],
        [
          "글과 작업 기록",
          "글감 판단, 초안, 수정 전후 내용, 문체 예시, 의견, 채널 설정, AI에 보낸 요청과 결과를 저장합니다. 초안 화면에서 작업한 시간도 초 단위로 기록합니다. 다음 초안을 내 문체에 맞추고 작업을 이어 가는 데 씁니다.",
        ],
        ["발행 기록", "직접 적은 게시 주소, 계정 이름, 반응 수와 자동으로 읽은 공개 반응 수를 저장합니다."],
        ["직접 넣은 키", "내 AI 키와 Discord 웹훅 주소를 넣으면 암호화해 저장합니다. 내보내기 파일에는 넣지 않습니다."],
        [
          "세션 업로더(선택)",
          "업로더를 직접 실행하면 내 컴퓨터의 코딩 도구 기록을 읽어 세션 번호, 도구 이름, 시작 시각, 프롬프트 수, 재시도 수, 첫 프롬프트의 앞 120자를 저장소별로 올립니다. 나머지 원문은 올리지 않습니다.",
        ],
        [
          "AI 사용량",
          "계정 식별 번호, 모델, 토큰 수, 걸린 시간, 성공 여부를 로그인 서버와 같은 서버에 기록합니다. 요청 내용은 이 기록에 넣지 않습니다.",
        ],
        ["서버 로그", "오류를 찾기 위해 계정 식별 번호, 저장소 이름, 피드 주소, 작업 번호와 오류 내용을 남깁니다."],
      ],
    },
    {
      id: "share",
      title: "밖으로 보내는 정보",
      paragraphs: [
        "서비스에 필요한 범위에서 아래 회사의 서버로 정보가 갑니다. 대부분 미국 등 해외에 있으며, 해당 기능을 쓰거나 화면을 열 때 인터넷으로 전송됩니다.",
      ],
      items: [
        [
          "Google (Gemini API)",
          "기본 설정에서 글감 자료, 초안, 문체 예시와 지시를 보냅니다. 로그인 이름과 이메일은 따로 보내지 않습니다. 지금은 무료 사용분을 쓰며, Google 약관에 따라 Google이 입력과 결과를 제품 개선에 쓰고 사람이 검토할 수 있습니다. 민감하거나 공개하면 안 되는 저장소는 연결하지 마세요.",
        ],
        [
          "내가 고른 AI",
          "설정에서 내 키를 넣으면 Google 대신 고른 회사(Google, OpenAI, Anthropic 또는 직접 적은 주소)로 같은 자료를 보냅니다. ‘로컬 에이전트’를 고르면 내 컴퓨터의 워커가 받아 그 도구의 약관에 따라 처리합니다.",
        ],
        ["GitHub", "연결한 저장소를 읽기 위해 요청을 보냅니다. 저장소에 쓰지는 않습니다."],
        ["Google Fonts", "화면을 열면 브라우저가 글꼴을 Google에서 직접 받습니다. 이때 IP 주소와 브라우저 정보가 Google에 전달됩니다."],
        [
          "Cloudflare",
          "모든 접속이 Cloudflare를 거칩니다. IP 주소와 주고받는 내용이 지나갑니다. 접속에 실패하면 브라우저가 오류 정보를 Cloudflare로 보낼 수 있습니다. Cloudflare가 화면에 끼워 넣는 방문 분석 스크립트는 실행되지 않게 막습니다.",
        ],
        [
          "공개 반응과 다운로드 조회",
          "발행 기록에 적은 X 글은 FxTwitter, Hacker News 글은 Hacker News에 글 번호를 보내 반응 수를 읽습니다. npm에는 패키지 이름을 보냅니다. 계정 정보는 보내지 않습니다.",
        ],
        ["Discord(선택)", "웹훅을 넣으면 주간 요약의 글감 제목, 개수, 링크를 그 채널로 보냅니다."],
      ],
    },
    {
      id: "keep",
      title: "보관 기간",
      items: [
        ["소문에 저장한 자료", "이용자가 지울 때까지 보관합니다. 오래 쓰지 않는다고 자동으로 지우지는 않습니다."],
        [
          "AI 요청과 결과 원문",
          "끝난 작업은 14일 뒤 비웁니다. 실패한 작업은 다시 시도할 수 있도록 데이터를 삭제할 때까지 남깁니다. 완성된 초안은 따로 보관합니다.",
        ],
        [
          "GitHub 설치 확인 기록",
          "본인 확인 기록은 30분 동안만 쓰고, 연결을 마치지 않은 설치자 기록은 30일이 지나면 정기 정리 때 지웁니다.",
        ],
        ["로그인 기록", "180일 뒤 지웁니다."],
        [
          "로그인 정보와 AI 사용량",
          "로그인 계정을 삭제할 때까지 보관합니다. 계정을 삭제하면 사용량에서 계정 식별 번호를 지우고 합계만 남깁니다.",
        ],
        ["백업", "매일 백업하며 지운 자료도 최대 35일 동안 백업에 남을 수 있습니다. 복구에만 씁니다."],
        ["서버 로그", "따로 정한 보관 기간이 없습니다."],
      ],
    },
    {
      id: "rights",
      title: "내려받기와 삭제",
      items: [
        ["내려받기", "설정의 계정 탭에서 현재 작업 공간의 자료를 JSON으로 받습니다."],
        [
          "고치기",
          "초안과 설정, 발행 기록은 각 화면에서 고치고, 문체 예시와 발행 기록은 하나씩 지울 수 있습니다. 초안과 글감은 하나씩 완전히 지울 수 없어, 지우려면 아래처럼 작업 공간의 자료를 모두 삭제해야 합니다.",
        ],
        [
          "소문 자료 삭제",
          "설정의 계정 탭에서 현재 작업 공간의 자료를 바로 지웁니다. 작업 공간이 여러 개면 각각 지워야 합니다. 그날의 AI 사용 횟수(식별 번호를 바꾼 값)와 서버 로그, 백업은 바로 지워지지 않습니다.",
        ],
        [
          "로그인 계정 삭제",
          "소문 자료를 먼저 지운 다음 아래 문의처로 요청해 주세요. 로그인 계정을 지워도 소문에 저장한 자료가 저절로 지워지지는 않습니다. 이 계정은 운영자의 다른 서비스에도 함께 쓰입니다.",
        ],
        [
          "GitHub 연결 끊기",
          "GitHub 설정에서 App을 제거하면 접근이 끝나고 소문의 연결 정보가 지워집니다. 이미 모은 글감은 남으므로 자료 삭제를 따로 해 주세요.",
        ],
        ["그 밖의 요청", "열람, 정정, 삭제, 처리 중단은 아래 문의처로 요청할 수 있습니다. 본인 확인을 부탁드릴 수 있습니다."],
      ],
    },
    {
      id: "browser",
      title: "브라우저에 저장하는 것",
      paragraphs: [
        "로그인을 유지하려고 로그인 서버의 쿠키(최대 30일)와 1시간짜리 접속 토큰, 표시 이름·이메일을 포함한 계정 정보를 브라우저에 저장합니다. 고른 언어와 작업 공간도 저장합니다. 브라우저 설정에서 지울 수 있으며, 지우면 다시 로그인해야 합니다.",
      ],
    },
    {
      id: "safety",
      title: "보호 방법",
      paragraphs: [
        "접속 구간을 암호화하고, 직접 넣은 키와 웹훅 주소, 로그인 연결 토큰은 암호화해 저장합니다. 글감과 초안은 데이터베이스에 일반 글자로 저장하며 계정별로 접근을 나눕니다. 서비스를 운영하고 장애를 고치는 과정에서 운영자가 서버의 자료에 접근할 수 있습니다.",
      ],
    },
  ],
  en: [
    {
      id: "summary",
      title: "The short version",
      items: [
        [
          "What somun does",
          "It collects changes from the repositories and blogs you connect and drafts posts for each channel. It does not publish for you.",
        ],
        [
          "What goes to AI",
          "Parts of your repository content are sent to Google Gemini to analyze stories and write drafts. If you select a private repository, that includes its content.",
        ],
        ["What we don’t do", "No ads, no visitor analytics, and no selling of personal information."],
      ],
    },
    {
      id: "collect",
      title: "What we store and why",
      items: [
        [
          "Sign-in details",
          "From the provider you choose (GitHub, Google, Kakao or Naver) we receive your account number, username, display name, email, profile image address and a sign-in connection token. The operator’s shared sign-in server (api.jiun.dev) keeps them to identify you. The somun database stores only an account identifier.",
        ],
        [
          "Sign-in records",
          "The sign-in server keeps the time, whether it succeeded, the service used, browser information and an irreversible form of your IP address. We use these to spot misuse.",
        ],
        [
          "GitHub connection",
          "We store the name and type of the account where the GitHub App is installed and the repositories you allowed. We briefly keep a GitHub user number and name to confirm who installed it.",
        ],
        [
          "Repositories and blogs you watch",
          "We store READMEs, release notes, titles and descriptions of merged PRs, commit subjects, repository details, and content from project homepages and blog posts. We also store star and fork counts, 14-day visitor counts and referrers, and npm downloads. Names or contact details written in this material may be stored with it.",
        ],
        [
          "Writing and work history",
          "We store story judgments, drafts, before-and-after edits, voice examples, feedback, channel settings, and AI requests and results. We also record active time on the draft page in seconds. This lets us match your voice and continue your work.",
        ],
        [
          "Publishing records",
          "We store post addresses, account names and reaction counts you enter, plus public reaction counts we read automatically.",
        ],
        ["Keys you add", "Your own AI key and Discord webhook address are encrypted when stored and left out of exports."],
        [
          "Session uploader (optional)",
          "If you run the uploader, it reads coding tool history on your computer and uploads, per repository, the session number, tool name, start time, number of prompts and retries, and the first 120 characters of the first prompt. It does not upload the rest of the text.",
        ],
        [
          "AI usage",
          "We record your account identifier, model, token counts, duration and outcome on the same server as sign-in. These records do not include the request text.",
        ],
        ["Server logs", "To find errors, we log account identifiers, repository names, feed addresses, job numbers and error messages."],
      ],
    },
    {
      id: "share",
      title: "What we send elsewhere",
      paragraphs: [
        "Information goes to the companies below as needed to run the service. Most are in the United States or elsewhere outside Korea. It is sent over the internet when you use the feature or open a page.",
      ],
      items: [
        [
          "Google (Gemini API)",
          "By default we send story material, drafts, voice examples and instructions. We do not add your sign-in name or email. We currently use the free tier. Under Google’s terms, Google may use inputs and outputs to improve its products, and people may review them. Do not connect repositories that are sensitive or must stay private.",
        ],
        [
          "An AI provider you choose",
          "If you add your own key, the same material goes to the provider you pick (Google, OpenAI, Anthropic or an address you enter). If you choose “Local agent”, a worker on your computer receives it and that tool’s terms apply.",
        ],
        ["GitHub", "We send requests to read the repositories you connect. We do not write to them."],
        [
          "Google Fonts",
          "When you open a page, your browser downloads fonts directly from Google, which receives your IP address and browser information.",
        ],
        [
          "Cloudflare",
          "All traffic passes through Cloudflare, including your IP address and the content exchanged. If a connection fails, your browser may send error details to Cloudflare. We block the visitor analytics script that Cloudflare inserts into pages.",
        ],
        [
          "Public reactions and downloads",
          "For posts in your publishing records, we send the post number to FxTwitter (X) or Hacker News to read reaction counts. We send package names to npm. We do not send account details.",
        ],
        ["Discord (optional)", "If you add a webhook, we send a weekly summary with story titles, counts and links to that channel."],
      ],
    },
    {
      id: "keep",
      title: "How long we keep it",
      items: [
        ["Data stored in somun", "Until you delete it. We do not delete it automatically when an account is inactive."],
        [
          "Full AI requests and results",
          "Cleared 14 days after a job finishes. Failed jobs stay until you delete your data so they can be retried. Finished drafts are kept separately.",
        ],
        [
          "GitHub installation checks",
          "Identity checks are valid for 30 minutes. Records of installers who never finish connecting are removed in routine cleanup after 30 days.",
        ],
        ["Sign-in records", "Deleted after 180 days."],
        [
          "Sign-in details and AI usage",
          "Until the sign-in account is deleted. We then remove the account identifier from usage records and keep only totals.",
        ],
        ["Backups", "We back up daily. Deleted data may remain in backups for up to 35 days and is used only for recovery."],
        ["Server logs", "There is no set retention period."],
      ],
    },
    {
      id: "rights",
      title: "Download and delete",
      items: [
        ["Download", "Get the current workspace’s data as JSON from the Account tab in Settings."],
        [
          "Correct",
          "Edit drafts, settings and publishing records on their pages, and remove voice examples and publishing records one by one. Drafts and stories cannot be erased individually; to erase them, delete all workspace data as described below.",
        ],
        [
          "Delete somun data",
          "Delete the current workspace’s data right away from the Account tab in Settings. If you have several workspaces, delete each one. That day’s AI usage count (under a transformed identifier), server logs and backups are not removed immediately.",
        ],
        [
          "Delete your sign-in account",
          "Delete your somun data first, then write to the contact below. Deleting the sign-in account does not delete data stored in somun. The same account is used for the operator’s other services.",
        ],
        [
          "Disconnect GitHub",
          "Remove the App in GitHub settings to end access and delete the connection from somun. Stories already collected remain, so delete your data separately.",
        ],
        [
          "Other requests",
          "Write to the contact below to access, correct, delete or stop processing your information. We may ask you to confirm your identity.",
        ],
      ],
    },
    {
      id: "browser",
      title: "What stays in your browser",
      paragraphs: [
        "To keep you signed in, your browser stores a sign-in server cookie (up to 30 days), a one-hour access token, and account details including your display name and email. It also stores your language and workspace. You can clear these in your browser settings, but you will need to sign in again.",
      ],
    },
    {
      id: "safety",
      title: "How we protect it",
      paragraphs: [
        "Connections are encrypted. Keys and webhook addresses you add, and sign-in connection tokens, are encrypted when stored. Stories and drafts are stored as plain text in the database, with access separated by account. The operator can access data on the server while running the service and fixing problems.",
      ],
    },
  ],
};
