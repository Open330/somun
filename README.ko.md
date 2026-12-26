<div align="center">

<br />

<img src="docs/brand/lockup.png" alt="소문" width="420" />

**홍보가 서툰 개발자를 위해, 실제 작업물을 사용자가 이해하는 소개 글로 바꿔 줍니다.**

<sub>써 보기: <a href="https://somun.jiun.dev">somun.jiun.dev</a></sub>

<br />

[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](LICENSE)
[![Status](https://img.shields.io/badge/status-v0%20·%20building%20in%20public-f0b35a?style=flat-square)](docs/spec.md)
[![Model](https://img.shields.io/badge/기본%20모델-Gemini%203.5%20Flash--Lite-7dd3a5?style=flat-square)](#모델과-키)
[![BYOK](https://img.shields.io/badge/내%20키-Anthropic%20·%20OpenAI%20·%20Claude%20Code%20·%20Codex-8b919c?style=flat-square)](#모델과-키)

[English](README.md) · **한국어**

<br />

<img src="docs/demo.gif" alt="소문: 글감을 고르고, 채널별 초안과 린트 결과를 확인하고, 복사한 뒤 링크 미리보기를 점검하는 화면" width="860" />

<sub>글감 → 채널별 초안과 점검 결과 → 복사 → 링크 미리보기 점검. 공개 저장소(Open330)로 녹화했습니다.</sub>

</div>

<br />

만든 건 많은데, 설명하기가 어렵습니다.

소문은 릴리스·PR·커밋을 읽고, 정말 알릴 만한 것이 생겼을 때 사용자가 알아듣는 말로 채널별 초안을 씁니다. X, Threads, LinkedIn, Show HN, GeekNews. 초안은 실제 작업물을 근거로 쓰도록 지시받고, 자동 검사는 근거 없는 숫자와 일부 형식 문제를 표시합니다. 모든 주장이나 번역을 검증하지는 않습니다. 검수하고 복사해서 직접 올리는 건 사용자 몫입니다. 고쳐서 복사한 글은 다음 초안의 문체 예시가 되고(고치지 않은 복사본은 형식 참고로만 쓰입니다), 실제 게시 여부와 게시 시각을 확인하면 기록이 남습니다. URL은 나중에 추가할 수 있습니다. 복사만으로 게시했다고 판단하지 않습니다.

대신 올리지 않습니다. 원자료에 없는 숫자는 표시해서 확인을 받습니다. "소개합니다"라고 쓰지 않습니다.

<br />

## 어떻게 생각하는가

```
 GitHub · npm · 블로그 · 에이전트 세션
            │
            ▼
   ┌─────────────────┐    커밋 제목, PR 제목, 릴리스 노트, 무엇과 씨름했는지
   │  1. 관찰         │    ──────────────────────────────────────────────
   └────────┬────────┘
            ▼
   ┌─────────────────┐    바깥 독자가 관심 가질 것만 남긴다:
   │  2. 다이제스트    │    보이는 변화 · 실제 숫자 · 되돌린 결정 · 배운 것
   └────────┬────────┘    리팩터링, 잡일, CI, 의존성 갱신은 버린다
            ▼
   ┌─────────────────┐    다섯 항목 0~2점, 반박할 수 있는 이유와 함께:
   │  3. 판단         │    실행 가능 · 숫자 · 배움 · 새로움 · 청중
   └────────┬────────┘    6 이상 초안 · 4~5 보류 · 4 미만 묻기만
            ▼
   ┌─────────────────┐    채널마다 그 채널의 형식과 언어로 하나씩,
   │  4. 초안         │    사실은 다이제스트에서만, 문체는 프리셋·내 지침·복사한 글에서,
   └────────┬────────┘    숫자는 원자료와 맞춰 보고, 슬롭 린트를 통과한 뒤에 보여준다
            ▼
   ┌─────────────────┐    복사 · 수정 후 복사 · 버리기(사유) · "올렸어요, URL은 이것"
   │  5. 사용자       │
   └────────┬────────┘
            ▼
   ┌─────────────────┐    고쳐서 복사한 글 → 문체 예시 · 수정·버림 → 지침 제안 · 버림 → 판단 보정
   │  6. 학습         │    URL → 발행 전 7일 추세를 뺀 스타 증가, 채널 추천에 반영
   └─────────────────┘
```

**사실은 시스템이, 목소리는 사람이.** 프롬프트는 원자료(릴리스 노트, PR 제목, 커밋, README, 저장소 통계)에 있는 숫자만 쓰고, 근거가 없으면 그 주장을 빼라고 지시합니다. 검사기는 사실 정확성을 보장하지 않고, 근거 없는 숫자 일부를 표시합니다. 다이제스트도 검사합니다. 검사기에 걸린 요약 줄은 판단과 초안에 넘기지 않고 글감 화면에 따로 보여줍니다. 초안에서 걸린 숫자("3배", "twice" 같은 배수 포함)는 복사할 때 한 번 더 확인합니다. 검사기는 숫자를 시간·용량 단위와 함께(2s와 2ms는 다릅니다), 크기 단어("1k", "1 million", 1만), 말로 쓴 배수("halved", "열 배", 절반)와 막연한 규모("hundreds of", 수백)까지 대조하고, 원문에 없는 "유일한", "가장 빠른", "최초" 같은 주장을 표시합니다. 원문의 숫자를 다른 뜻으로 쓴 경우와 이런 표지가 없는 주장은 검증하지 못합니다.

<br />

## 화면

<table>
<tr>
<td width="50%" valign="top">

**Inbox**
검토할 초안과 높은 점수를 우선하는 후보 목록, 판단 이유와 다음 검토 추천. "글감 아님"도 정상 답이고, 사용자가 뒤집을 수 있습니다.

**Candidate**
왼쪽은 근거(버전, 스타, 다운로드, 데모 자산, 한계, 다이제스트). 오른쪽은 채널별 탭의 초안, 린트 결과, 복사 버튼.

</td>
<td width="50%" valign="top">

**Published**
실제 게시 시각과 게시 여부를 기록하면(URL은 선택이며 나중에 고치거나 추가할 수 있습니다), 발행 후 7일 스타 증가에서 발행 전 7일 추세만큼을 뺀 값(소문이 아직 스냅샷을 찍지 않았으면 GitHub 스타 시각으로 되짚습니다), 방문자(저장소 관리 권한이 있는 토큰일 때만), 반응(X·HN은 자동, 나머지는 직접 입력)이 쌓입니다. 7일이 지나고 발행 전후 자료가 충분한 관측만 채널별 스타 평균과 추천에 사용합니다. 같은 저장소에 한 주 안에 여러 글을 올렸다면 채널별 스타 기여는 구분할 수 없어 평균에서 제외합니다. 스타 변화는 홍보의 인과 효과를 입증하지 않습니다. 게시글별 방문·설치·가입 수치를 외부 분석에서 확인해 직접 기록할 수도 있습니다. 빈 값은 미측정으로 남습니다. 채널별 결과는 판단이 채널을 추천할 때 참고하고, 올린 글이 2개 미만인 일상 채널(X, Threads, LinkedIn) 하나를 판단의 추천에 덧붙여 결과가 쌓일 수 있게 합니다.

**Settings**
소스, 채널, 루브릭 가중치, 금지 표현, 문체 예시, 그리고 어떤 모델로 돌릴지.

화면은 한국어와 영어를 지원합니다. 브라우저 언어를 따르고 사이드바에서 바꿀 수 있습니다. 고른 언어는 판단 이유, 오류 안내, 주간 알림의 언어도 정합니다.

</td>
</tr>
</table>

<br />

## 채널

| 채널 | 형식 | 언어 |
|---|---|---|
| X | 세 줄: 문제 · 무엇을 하나 · 숫자 하나 또는 한계 하나 + 링크 | en, ko |
| Threads | 변경 알림은 1~2문장, 서비스 소개는 근거가 충분할 때 3~5문장(최대 6문장·500자). 링크는 첫 답글 | ko |
| LinkedIn | 접힘선 위 훅, 2~5개의 짧은 문단, 해시태그 최대 3 | ko |
| Show HN | 제목 + 작성자 첫 댓글: 문제, 원리, 설계 결정, 한계, 열린 질문 하나 | en |
| Show GN | 무엇인지 또는 무엇이 달라졌는지. 왜 / 다른 점 / 결정 / 한계는 근거가 있을 때만. 댓글 요청 없음 | ko |
| 블로그 | 개요만: 제목 후보 3, 절 구조, 어느 숫자를 어디에 | ko |

모든 초안은 **슬롭 린트**를 거칩니다. 금지 표현, 이모지 목록, 원자료에 없는 숫자, 근거 없는 최상급 주장, 지어낸 한계, 틀린 저장소 이름, 링크 없음, 감탄부호, 투표 요청, 길이.

**학습이 되고 있나?** 문체 화면에서 복사한 초안을 그대로 쓴 비율과 고친 양을 주별·문체 설정 버전별로 보여줍니다. 수정량만으로 품질 향상이나 시간 절약을 판단하지 않습니다. 검토 시작·복사·게시 확인·미완료·버림과 사유·재작성 횟수도 표시합니다. 복사한 초안의 활성 검토 시간 중앙값은 화면이 보이고 창이 활성화된 시간만 합산하며, 0초인 표본은 제외합니다. 기능 적용 전이나 외부 편집·게시 시간은 측정하지 않습니다. `npm run experiment -- export-holdout`는 복사한 초안으로 개인 보류 평가 세트를 만듭니다(`experiments/holdout/`, git 제외). 기준 답은 내가 복사한 최종본입니다.

<br />

## 모델과 키

| 프로바이더 | 기본 모델 | 키 |
|---|---|---|
| **Gemini** (기본) | `gemini-3.5-flash-lite` | 서버 키 풀 또는 내 키 |
| Anthropic | `claude-opus-5` | 내 키 |
| OpenAI 호환 | `gpt-5` | 내 키, base URL 선택 (OpenRouter, Ollama 등) |
| **로컬 에이전트** | 내 Claude Code 또는 Codex 구독 | 키 없음. 내 컴퓨터의 워커가 작업을 가져간다 |

로컬 에이전트 모드는 모든 모델 호출(다이제스트, 판단, 초안, 저장소 프로필, 문체 규칙)을 작업 큐에 넣습니다. 원자료가 서버 모델로 가지 않습니다. CLI가 로그인된 컴퓨터에서 워커를 켭니다.

```bash
npm run agent-worker -- --cli claude    # 또는 --cli codex
```

<br />

## 실행

프로세스 하나, SQLite 파일 하나. 외부 서비스 없음.

```bash
nvm install && nvm use          # .nvmrc: CI/Docker와 같은 Node 22 계열
npm ci
cp .env.example .env            # GITHUB_TOKEN과 GEMINI_API_KEYS='{"free-1":"내 키"}' 채우기 (키는 나중에 설정 › 모델에서 넣어도 됨)
npm run dev                     # API :8790, 웹 :5180

# 서버를 켜 둔 채 다른 터미널에서
npm run seed                    # best-practice 문체 예시 (1회)
npm run push -- --sources omp --days 14   # 선택: 세션 통계 부착(세션별 첫 프롬프트 앞 120자 포함)
```

처음에는 X 한국어 초안 하나만 활성화합니다. Inbox에서 첫 채널과 언어를 고르고, 첫 초안을 완성한 뒤 Settings에서 채널을 늘릴 수 있습니다. 이미 저장된 채널 설정은 유지됩니다.

**연결 관리**에서 저장소(`Open330`, `you/repo`)나 블로그를 연결하고, 글감 화면의 **새 변경 가져오기**를 누르세요.

```bash
npm run lint && npm run typecheck && npm test && npm run build
```

<br />

GitHub App을 웹에서 처음 등록하려면 `SOMUN_ADMIN_OWNER_ID`에 운영자의 `/api/me` 응답 `ownerId`를 지정합니다. 공유 토큰의 기본값은 `local`입니다. 익명 로그인으로는 등록할 수 없습니다. 리버스 프록시 뒤에서는 `SOMUN_PUBLIC_URL`에 실제 HTTPS 주소를 지정하세요. 프록시가 원래 `Host`를 넘기지 않으면 토큰 로그인에도 이 값이 필요합니다. 기존에 등록된 앱 사용에는 이 설정이 필요하지 않습니다.

로컬 워커는 서버와 같은 버전으로 업데이트한 후 재시작하세요. 완료 요청에 점유 토큰이 필요합니다. 점유는 10분 뒤 만료되며, 중단된 작업은 다음 폴링 때 최대 3회까지 재할당됩니다. 결과 형식 오류나 명시적 워커 실패는 자동 재시도하지 않습니다. 서버 시작 시 SQL 마이그레이션이 적용되며, 수동 적용은 `npm run db:migrate`입니다.

### 짧은 영상 (실험, 로컬)

글감 하나로 10~20초 영상(16:9 또는 1:1)을 만듭니다. 세 프로세스가 일을 나눕니다.

- **somun**: 글감의 근거 사실, 고른 초안, 문체로 기획서를 만들고 렌더 상태를 따라갑니다.
- **영상 서버**(`src/video`): 렌더 대기열, 가상 시계 아래의 헤드리스 Chromium, ffmpeg 인코딩, MCP 도구 두 개(`check_scene`, `render_video`)를 맡습니다.
- **bridge**(`scripts/video-bridge.ts`): 사용자의 컴퓨터에서 돕니다. 영상 서버에서 작업을 받아 두 도구만 켠 `claude -p`를 실행하고, 비용은 사용자의 Claude Code 계정에서 나갑니다. 서버는 사용자의 컴퓨터로 연결하지 않습니다.

`check_scene`은 화면에 보이는 글자를 초안처럼 검사합니다(근거에 없는 숫자, 금지 표현, 느낌표, 스크립트 오류). `render_video`는 검사를 통과한 장면만 받습니다. 페이지는 Google Fonts 말고는 아무것도 불러올 수 없습니다.

```bash
npx playwright-core install chromium-headless-shell   # 1회. ffmpeg가 PATH에 있어야 함
echo "VIDEO_SERVICE_TOKEN=$(openssl rand -hex 24)" > .env.video
echo "VIDEO_HOST=0.0.0.0" >> .env.video             # 내부망에서 접속하려면. 기본은 127.0.0.1
npm run video-server                                  # :8791
```

somun에는 `SOMUN_VIDEO_URL`(somun이 영상 서버에 붙는 주소), `SOMUN_VIDEO_TOKEN`(`VIDEO_SERVICE_TOKEN` 값)을 설정합니다. bridge가 다른 주소로 붙는다면 `SOMUN_VIDEO_PUBLIC_URL`(예: `http://192.168.32.55:8791`)도 설정합니다. 그러면 글감 화면에 **짧은 영상** 블록이 나타납니다.

Claude Code는 사람마다 자기 것을 붙입니다. **설정 › 모델 › 영상 bridge**에서 토큰을 만들면(원문은 한 번만 보이고, somun은 해시만 두고 그 해시를 영상 서버에 등록합니다) 이 저장소에서 실행할 명령이 나옵니다.

```bash
VIDEO_SERVER_URL=http://192.168.32.55:8791 VIDEO_BRIDGE_TOKEN=smb_… npm run video-bridge
npm run video-bridge -- --claude "aas exec <프로필> -- claude"   # Claude 계정을 고정할 때
```

bridge는 자기 소유자의 렌더만 받습니다. 토큰을 폐기하면 영상 서버에서 바로 빠지고, 그때 영상 서버에 닿지 않았으면 5분 안에 빠집니다. 운영자는 `.env.video`의 `VIDEO_BRIDGE_TOKENS=<ownerId>=<토큰>,...`로 고정 토큰을 둘 수도 있습니다.

저장소에 홈페이지가 있으면 somun이 그 페이지의 색과 Google Fonts를 읽어 기획서에 넣습니다(공인 주소만, 수백 KB까지). 모델에게는 `#rrggbb` 값과 글꼴 이름만 전달됩니다.

## 배포

컨테이너 하나. API와 빌드된 웹을 같은 Node 프로세스가 서빙하고, 데이터베이스는 볼륨의 파일 하나입니다.

```bash
docker build -f docker/Dockerfile -t somun .
docker run -p 8790:8790 -v somun-data:/data \
  -e SOMUN_TOKEN=change-me -e GITHUB_TOKEN=… -e GEMINI_API_KEYS='{"free-1":"…"}' somun
```

인증은 세 가지 중 하나입니다. 공유 토큰 `SOMUN_TOKEN`(단일 사용자), 신뢰하는 발급자의 RS256 JWT(`AUTH_ISSUER`, `AUTH_JWKS_URL`, `AUTH_AUDIENCE`. `somun.jiun.dev`가 `api.jiun.dev`를 쓰는 방식), 로컬 개발 전용 `SOMUN_ALLOW_ANONYMOUS=true`.

JWT 모드에서는 여러 사람이 각자 로그인해 쓰고, 소스·글감·초안·문체·발행 기록이 계정마다 따로 있습니다. 서버 `GITHUB_TOKEN`으로 비공개 저장소를 읽는 것은 `SOMUN_ADMIN_OWNER_ID`와 공유 토큰 소유자만 가능합니다. 다른 계정은 이 토큰으로 공개 저장소만 읽거나, 자기 GitHub App 설치를 연결합니다.

보안 기본값:
- **저장값 암호화:** `SOMUN_SECRET_KEY`(16자 이상 임의 문자열, 예: `openssl rand -base64 32`)를 넣으면 저장하는 API 키, 웹훅 URL, GitHub App 개인키를 AES-256-GCM으로 암호화합니다. 평문으로 남은 값은 다음 시작 때 암호화하고, 키가 틀리면 요청마다 실패하는 대신 서버가 시작하지 않습니다.
- **토큰 노출 방지:** 토큰 모드의 브라우저는 토큰을 한 번 내고 HttpOnly·SameSite=Strict 세션 쿠키로 인증합니다. 실시간 갱신 연결은 1회용 티켓을 써서 토큰이나 JWT가 주소에 남지 않습니다.
- **사설망 차단:** 운영자가 아닌 계정은 피드나 모델 `baseUrl`을 사설망·링크로컬 주소로 지정할 수 없습니다.
- **설치 연결 확인:** GitHub App 설치를 처음 연결할 때는 로그인한 GitHub 사용자가 그 설치에 접근할 수 있는지 확인합니다. 앱 설정에서 "Request user authorization (OAuth) during installation"을 켜고, Callback URL을 `<공개 주소>/github/setup`으로 두고, `GITHUB_APP_CLIENT_ID`/`GITHUB_APP_CLIENT_SECRET`을 넣으세요. 내장 매니페스트로 만든 앱은 모두 자동으로 설정됩니다. 이 설정이 없으면 운영자만 설치를 연결할 수 있습니다.

<br />

## 구조

계층은 안쪽으로만 의존합니다. `core`는 IO를 모르고, `app`은 HTTP를 모르고, `server`는 얇습니다.

```
src/
  core/        순수 도메인 — IO 없음, 단위 테스트 대상
    channels   채널별 형식, 규칙, 이미지 안내, 작성 화면 링크
    prompts    프롬프트 셋(다이제스트 · 판단 · 초안)과 JSON 스키마
    lint       슬롭 린트
    cluster    신호 → 후보 규칙, 마일스톤 임계
    keypool    Gemini 429 분류, 태평양 자정 기준 날짜 키
  app/         유스케이스 — AppContext(db, log, env, 이벤트 버스)를 받는다
    collect    GitHub / npm → 신호, 근거, 지표 스냅샷
    signals    묶기, 연속 릴리스 병합, PR 부착
    pipeline   다이제스트 → 판단 → 초안. 프로바이더 호출 또는 로컬 에이전트 큐. 결과 반영
    review     복사 / 수정 / 버림 → 문체 예시와 피드백
    publications · candidates · sources · settings · keys · jobs · sessions · scheduler
  infra/       어댑터 — SQLite(Drizzle), GitHub REST, LLM 프로바이더, 로거
  server/      Hono — 인증 미들웨어(토큰 · JWT · 익명), /api 라우트, SSE, 정적 웹
  shared/      서버와 웹이 공유하는 타입
  web/         Vite + React — Inbox · Candidate · Published · Settings
scripts/       seed · push-sessions · agent-worker (HTTP API만 사용)
drizzle/       SQL 마이그레이션, 시작 시 적용
seeds/         실제로 통한 Show HN 첫 댓글 38건과 채널별 규칙
```

웹은 데이터베이스를 직접 만지지 않습니다. `/api/*`를 읽고 `/api/events`(SSE)로 바뀐 자원만 다시 가져옵니다.

<br />

<div align="center">
<sub><a href="https://github.com/Open330">Open330</a>이 만들었습니다. 첫 런칭 대상: <a href="https://github.com/Open330/muxa">muxa</a>.</sub>
</div>

### 초안 품질 실험

`npm run experiment`로 모델 호출 없이 고정 사례를 재검사합니다. 실제 모델 반복 실행, 프롬프트 A/B 비교, 모델명을 가린 사람 평가와 회귀 비교는 [실험 안내](experiments/README.md)를 참고하세요. 자동 규칙 통과와 게시 가능한 품질은 별도로 평가합니다.
