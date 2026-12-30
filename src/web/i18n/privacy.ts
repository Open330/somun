import type { Locale } from "@shared/locale";

/**
 * 개인정보 안내 본문(somun.jiun.dev 기준). 실제로 저장하고 보내는 것만 적는다.
 * 저장 항목은 infra/db/schema.ts, 삭제 범위는 app/account.ts, 보관 기간은 app/scheduler.ts와 운영 백업 설정이 근거다.
 * 공유 모델을 막는 조건(비공개 저장소, 접속 지역, 예약 작업)은 shared/types.ts의 SharedBlock과 서버의 확인 코드가 근거다.
 * 이 중 하나를 바꾸면 여기도 고친다. privacy.test.ts가 새 테이블이 빠졌는지 본다.
 */
export type PrivacySection = { id: string; title: string; paragraphs?: string[]; items?: [term: string, detail: string][] };

/** 시행일(YYYY-MM-DD). 공개 배포하는 날. */
export const PRIVACY_EFFECTIVE_DATE = "2026-12-31";

export const PRIVACY: Record<Locale, PrivacySection[]> = {
  ko: [
    {
      id: "summary",
      title: "먼저 알아둘 것",
      items: [
        ["하는 일", "연결한 저장소와 블로그의 변경 내용을 모아 채널별 글 초안을 씁니다. 글을 대신 게시하지는 않습니다."],
        [
          "AI로 보내는 자료",
          "글감을 분석하고 초안을 쓸 때 공개 저장소와 블로그 내용의 일부가 운영자의 키로 쓰는 공유 모델(Google Gemini)로 갑니다. 내 AI 키나 로컬 에이전트를 고르면 공유 모델 대신 그쪽으로 갑니다.",
        ],
        [
          "비공개 저장소",
          "비공개 저장소의 내용은 공유 모델로 보내지 않습니다. 내 AI 키나 로컬 에이전트로는 분석하고 초안을 쓸 수 있으며, 이때는 그 내용이 고른 곳으로 갑니다.",
        ],
        [
          "유럽에서 접속할 때",
          "유럽경제지역(EU 27개국, 아이슬란드, 리히텐슈타인, 노르웨이), 영국, 스위스에서는 공유 모델을 쓸 수 없습니다. 내 AI 키나 로컬 에이전트는 쓸 수 있습니다.",
        ],
        [
          "이용 나이",
          "만 14세 이상만 로그인할 수 있습니다. 공유 모델은 만 18세 이상이라고 확인한 뒤에만 쓸 수 있습니다. 내 AI 키와 로컬 에이전트는 이 확인 없이 쓸 수 있고, 각 회사 약관의 나이 기준을 따릅니다. 생년월일은 묻지도 저장하지도 않습니다.",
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
          "GitHub로 로그인하면 GitHub에서 계정 번호, 사용자 이름, 표시 이름, 이메일, 프로필 이미지 주소, 로그인 연결 토큰을 받습니다. 예전에 Google, 카카오, 네이버로 로그인했다면 그곳에서 받은 같은 정보가 남아 있을 수 있습니다. 운영자의 공용 로그인 서버(api.jiun.dev)가 보관하고 본인 확인에 씁니다. 소문 데이터베이스에는 계정 식별 번호만 저장합니다.",
        ],
        [
          "로그인 기록",
          "로그인 시각, 성공 여부, 이용한 서비스, 브라우저 정보와 IP 주소를 되돌릴 수 없게 바꾼 값을 로그인 서버에 남깁니다. 부정 이용을 찾는 데 씁니다.",
        ],
        [
          "접속 지역",
          "공유 모델을 쓸 수 있는지 보려고 요청 때 Cloudflare가 알려 주는 국가 코드를 확인합니다. 소문 서버는 이 국가 코드와 IP 주소를 저장하지 않습니다. 예약 작업에 쓰려고 마지막 접속에서 공유 모델을 쓸 수 있었는지만 계정별로 서버 메모리에 둡니다.",
        ],
        ["나이 확인", "공유 모델을 쓰려고 만 18세 이상이라고 확인하면 확인한 시각만 저장합니다."],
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
        ["직접 넣은 키", "내 AI 키와 Discord 웹훅 주소를 넣으면 암호화해 저장합니다. 내려받는 파일에는 넣지 않습니다."],
        [
          "세션 업로더(선택)",
          "업로더를 직접 실행하면 내 컴퓨터의 코딩 도구 기록을 읽어 세션 번호, 도구 이름, 시작 시각, 프롬프트 수, 재시도 수, 첫 프롬프트의 앞 120자와 이를 모은 요약을 저장소별로 올립니다. 나머지 원문은 올리지 않습니다. 이 요약은 같은 저장소의 글감 자료에 들어가 AI로 갈 수 있습니다.",
        ],
        [
          "AI 사용량",
          "계정 식별 번호, 모델, 토큰 수, 걸린 시간, 성공 여부를 로그인 서버와 같은 서버에 기록합니다. 내 AI 키와 로컬 에이전트로 쓴 것도 포함합니다. 요청 내용은 이 기록에 넣지 않습니다.",
        ],
        ["서버 로그", "오류를 찾기 위해 계정 식별 번호, 저장소 이름, 피드와 홈페이지 주소, 작업 번호와 오류 내용을 남깁니다."],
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
          "공유 모델: Google (Gemini API)",
          "기본 설정에서 공개 저장소와 블로그의 글감 자료, 초안, 문체 예시와 지시를 보냅니다. 운영자의 AI 중계 서버를 거칠 수 있습니다. 로그인 이름과 이메일은 따로 보내지 않습니다. 지금은 무료 사용분을 쓰며, Google 약관에 따라 Google이 입력과 결과를 제품 개선에 쓰고 사람이 검토할 수 있습니다.",
        ],
        [
          "공유 모델로 보내지 않는 것",
          "모델을 부르기 직전에 저장소가 공개인지 GitHub에 다시 묻습니다. 비공개이거나 확인하지 못하면 부르지 않습니다. 다른 글감을 분석할 때도 비공개 저장소 글감의 제목, 피드백, 예시 글은 넣지 않습니다. 직접 적은 문체 지침은 모든 글감에 함께 쓰므로 비공개 내용을 적지 마세요.",
        ],
        [
          "공유 모델을 쓸 수 없는 지역과 나이",
          "유럽경제지역, 영국, 스위스에서 접속했거나 접속한 국가를 확인할 수 없으면 공유 모델로 보내지 않습니다. 만 18세 이상이라고 확인하기 전에도 보내지 않습니다.",
        ],
        [
          "예약 작업",
          "예약 작업은 접속 없이 돌기 때문에 최근 14일 안의 마지막 접속에서 공유 모델을 쓸 수 있었고 만 18세 이상이라고 확인한 계정만 공유 모델로 처리합니다. 그 표시가 없으면 다음 접속 때 이어서 합니다.",
        ],
        [
          "내가 고른 AI",
          "설정에서 내 키를 넣으면 공유 모델 대신 고른 회사(Google, OpenAI, Anthropic 또는 직접 적은 주소)로 글감 자료, 초안, 문체 예시와 지시를 보냅니다. ‘로컬 에이전트’를 고르면 내 컴퓨터의 워커가 받아 그 도구로 처리합니다. 둘 다 비공개 저장소 내용이 포함되고 접속 지역과 상관없이 쓸 수 있으며, 고른 회사나 도구의 약관이 적용됩니다.",
        ],
        ["GitHub", "연결한 저장소를 읽고 공개 여부를 확인하려고 요청을 보냅니다. 저장소에 쓰지는 않습니다."],
        ["블로그와 홈페이지", "연결한 블로그와 저장소에 적힌 홈페이지를 읽으려고 그 주소로 요청을 보냅니다. 계정 정보는 보내지 않습니다."],
        ["Google Fonts", "화면을 열면 브라우저가 글꼴을 Google에서 직접 받습니다. 이때 IP 주소와 브라우저 정보가 Google에 전달됩니다."],
        [
          "Cloudflare",
          "모든 접속이 Cloudflare를 거칩니다. IP 주소와 주고받는 내용이 지나가고, Cloudflare가 접속한 국가 코드를 붙여 소문 서버로 보냅니다. 접속에 실패하면 브라우저가 오류 정보를 Cloudflare로 보낼 수 있습니다. Cloudflare가 다른 주소에서 불러오도록 끼워 넣는 방문 분석 스크립트는 실행되지 않게 막습니다.",
        ],
        [
          "공개 반응과 다운로드 조회",
          "발행 기록에 적은 X 글은 FxTwitter에 글 주소의 X 사용자 이름과 글 번호를, Hacker News 글은 Hacker News에 글 번호를 보내 반응 수를 읽습니다. npm에는 패키지 이름을 보냅니다. 소문 계정 정보는 보내지 않습니다.",
        ],
        [
          "Discord(선택)",
          "웹훅을 넣고 주간 요약을 켜면 글감 제목, 개수, 링크를 그 채널로 보냅니다. 초안 알림을 켜면 글감마다 첫 초안의 글도 보냅니다. 비공개 저장소 글감의 제목과 초안도 포함됩니다.",
        ],
        [
          "영상 만들기(선택)",
          "글감 화면에 이 기능이 보일 때 영상을 만들면 글감 자료, 초안, 문체 지침이 운영자의 영상 서버를 거쳐 내 컴퓨터에 연결한 Claude Code로 갑니다. 비공개 저장소 글감도 같습니다. 만든 영상은 영상 서버에 저장하고, 연결 토큰은 원문 대신 확인용 값만 저장합니다.",
        ],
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
          "공유 모델 가능 표시",
          "최근 14일 안의 접속만 씁니다. 국가가 아니라 가능한지만 서버 메모리에 두며 서버를 다시 시작하면 사라집니다.",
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
          "설정의 계정 탭에서 현재 작업 공간의 자료를 바로 지웁니다. 작업 공간이 여러 개면 각각 지워야 합니다. 마지막으로 쓴 날의 공유 모델 사용 횟수(식별 번호를 바꾼 값)와 서버 로그, 백업은 바로 지워지지 않습니다.",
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
          "To analyze stories and write drafts, parts of your public repositories and blogs go to the shared model (Google Gemini, using the operator’s key). If you choose your own AI key or a local agent, they go there instead.",
        ],
        [
          "Private repositories",
          "We do not send private repository content to the shared model. You can still analyze it and write drafts with your own AI key or a local agent. In that case the content goes to the one you chose.",
        ],
        [
          "Access from Europe",
          "The shared model is not available in the European Economic Area (the 27 EU countries, Iceland, Liechtenstein and Norway), the United Kingdom or Switzerland. Your own AI key and local agents still work.",
        ],
        [
          "Age",
          "You must be 14 or older to sign in. The shared model works only after you confirm that you are 18 or older. Your own AI key and local agents work without this check, and each provider’s age requirements apply. We do not ask for or store your date of birth.",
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
          "When you sign in with GitHub, we receive your account number, username, display name, email, profile image address and a sign-in connection token from GitHub. If you signed in with Google, Kakao or Naver in the past, the same details from that provider may remain. The operator’s shared sign-in server (api.jiun.dev) keeps them to identify you. The somun database stores only an account identifier.",
        ],
        [
          "Sign-in records",
          "The sign-in server keeps the time, whether it succeeded, the service used, browser information and an irreversible form of your IP address. We use these to spot misuse.",
        ],
        [
          "Access region",
          "To see whether you can use the shared model, we check the country code Cloudflare provides with each request. The somun server does not store this country code or your IP address. For scheduled work, we keep only whether the shared model was available at your last visit, per account, in server memory.",
        ],
        ["Age check", "If you confirm that you are 18 or older to use the shared model, we store only the time you confirmed."],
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
          "If you run the uploader, it reads coding tool history on your computer and uploads, per repository, the session number, tool name, start time, number of prompts and retries, the first 120 characters of the first prompt, and a summary of these. It does not upload the rest of the text. The summary becomes part of the story material for that repository and may go to AI.",
        ],
        [
          "AI usage",
          "We record your account identifier, model, token counts, duration and outcome on the same server as sign-in. This includes use of your own AI key and local agents. These records do not include the request text.",
        ],
        [
          "Server logs",
          "To find errors, we log account identifiers, repository names, feed and homepage addresses, job numbers and error messages.",
        ],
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
          "Shared model: Google (Gemini API)",
          "By default we send story material from public repositories and blogs, drafts, voice examples and instructions. This may pass through the operator’s AI relay server. We do not add your sign-in name or email. We currently use the free tier. Under Google’s terms, Google may use inputs and outputs to improve its products, and people may review them.",
        ],
        [
          "What the shared model does not receive",
          "Right before calling the model, we ask GitHub again whether the repository is public. If it is private or we cannot confirm, we do not call the model. When analyzing other stories, we also leave out titles, feedback and example posts from private repository stories. Voice instructions you write are used for every story, so do not put private details in them.",
        ],
        [
          "When the shared model is unavailable",
          "We do not send anything to the shared model if you connect from the European Economic Area, the United Kingdom or Switzerland, or if we cannot confirm the country. We also send nothing before you confirm that you are 18 or older.",
        ],
        [
          "Scheduled work",
          "Scheduled work runs without a visit, so it uses the shared model only for accounts that could use it at their last visit within the past 14 days and have confirmed they are 18 or older. Otherwise it continues at your next visit.",
        ],
        [
          "An AI provider you choose",
          "If you add your own key, story material, drafts, voice examples and instructions go to the provider you pick (Google, OpenAI, Anthropic or an address you enter) instead of the shared model. If you choose “Local agent”, a worker on your computer receives them and uses that tool. Both include private repository content and work from any region. The terms of the provider or tool you choose apply.",
        ],
        ["GitHub", "We send requests to read the repositories you connect and check whether they are public. We do not write to them."],
        [
          "Blogs and homepages",
          "We send requests to the blogs you connect and the homepages listed in your repositories to read them. We do not send account details.",
        ],
        [
          "Google Fonts",
          "When you open a page, your browser downloads fonts directly from Google, which receives your IP address and browser information.",
        ],
        [
          "Cloudflare",
          "All traffic passes through Cloudflare, including your IP address and the content exchanged. Cloudflare adds a country code and passes it to the somun server. If a connection fails, your browser may send error details to Cloudflare. We block the visitor analytics script that Cloudflare inserts into pages to load from another address.",
        ],
        [
          "Public reactions and downloads",
          "For posts in your publishing records, we read reaction counts by sending the X username and post number in the link to FxTwitter, or the post number to Hacker News. We send package names to npm. We do not send your somun account details.",
        ],
        [
          "Discord (optional)",
          "If you add a webhook and turn on the weekly summary, we send story titles, counts and links to that channel. If you turn on draft notifications, we also send the text of the first draft of each story. This includes titles and drafts from private repositories.",
        ],
        [
          "Making videos (optional)",
          "If this feature appears on a story and you make a video, story material, the draft and voice instructions go through the operator’s video server to Claude Code connected on your computer. This also applies to private repository stories. The video server stores the finished video. For connection tokens, we store only a value used to check them, not the token itself.",
        ],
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
          "Shared model availability",
          "We use only visits from the past 14 days. We keep whether it was available, not the country, in server memory. It is gone when the server restarts.",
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
          "Delete the current workspace’s data right away from the Account tab in Settings. If you have several workspaces, delete each one. The shared model usage count from the last day you used it (under a transformed identifier), server logs and backups are not removed immediately.",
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
