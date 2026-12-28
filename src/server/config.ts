import { z } from "zod";

/** 환경변수 → 검증된 설정 객체. 잘못된 값은 기동 시점에 실패한다. */
const schema = z.object({
  PORT: z.coerce.number().default(8790),
  DATA_DIR: z.string().default("./data"),
  LOG_LEVEL: z.string().default("info"),
  /** 시험 환경에서만 true. 서버가 이 컴퓨터 밖으로 여는 연결을 모두 막는다(infra/outbound.ts). 운영에서는 비워 둔다. */
  SOMUN_BLOCK_OUTBOUND: z.enum(["true", "false"]).default("false"),
  SOMUN_ALLOW_ANONYMOUS: z.enum(["true", "false"]).default("false"),
  SOMUN_TOKEN: z.string().optional(),
  /** 토큰 요청이 대행할 소유자. 운영자 한 명이 OAuth로 쓰는 배포에서 스크립트·워커가 같은 데이터를 보게 한다. 비우면 "local". */
  SOMUN_TOKEN_OWNER_ID: z.string().optional(),
  SOMUN_ADMIN_OWNER_ID: z.string().trim().optional(),
  /** 알림 링크에 쓰는 공개 주소. */
  SOMUN_PUBLIC_URL: z.string().url().regex(/^https?:\/\//i, "http:// 또는 https://로 시작하는 주소여야 합니다").optional(),
  /** 검색 콘솔 소유 확인 태그 값(Google Search Console, 네이버 서치어드바이저). 첫 화면 HTML에 공개되는 값이다. */
  SOMUN_GOOGLE_SITE_VERIFICATION: z.string().trim().optional(),
  SOMUN_NAVER_SITE_VERIFICATION: z.string().trim().optional(),
  /** 개인정보 안내(/privacy)에 싣는 운영자와 문의 메일. 둘 다 있어야 안내 화면과 링크가 열린다. 화면에 공개되는 값이다. */
  SOMUN_PRIVACY_OPERATOR: z.string().trim().optional(),
  SOMUN_PRIVACY_CONTACT: z.string().trim().email().optional(),
  /** DB에 저장하는 비밀값(API 키, 웹훅 URL, GitHub App 개인키) 암호화 키. 없으면 평문으로 저장한다. 한 번 정하면 바꾸지 말 것. */
  SOMUN_SECRET_KEY: z.string().min(16).optional(),
  AUTH_ISSUER: z.string().url().optional(),
  AUTH_JWKS_URL: z.string().url().optional(),
  AUTH_AUDIENCE: z.string().default("somun"),
  GITHUB_TOKEN: z.string().optional(),
  GEMINI_API_KEYS: z.string().optional(),
  /** jiun-api LLM 게이트웨이(클러스터 내부 주소)와 서비스 키. 둘 다 있으면 서버 키 Gemini 호출이 게이트웨이로 간다. 비우면 지금처럼 직접 호출. */
  JIUN_LLM_GATEWAY_URL: z.string().url().optional(),
  JIUN_LLM_GATEWAY_KEY: z.string().min(1).optional(),
  SOMUN_SHARED_MODEL_DAILY_LIMIT: z.coerce.number().int().min(1).max(10000).default(50),
  /** 일일 실행 한도 없이 품질 검증할 ownerId 목록(쉼표 구분). 일반 계정의 한도와 사용량 집계는 유지한다. */
  SOMUN_SHARED_MODEL_UNLIMITED_OWNERS: z.string().default("").transform((s) => [...new Set(s.split(",").map((id) => id.trim()).filter(Boolean))]),
  SOMUN_SHARED_MODEL_PENDING_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
  /** UTC cron. 기본 00:00 UTC = 09:00 KST */
  CRON: z.string().default("0 0 * * *"),
  WEB_DIST: z.string().default("./dist/web"),
  /** "지금 확인"이 수집 결과를 기다리는 최대 시간. 넘으면 202로 답하고 뒤에서 끝낸다. */
  COLLECT_WAIT_MS: z.coerce.number().int().min(0).default(20_000),
  /** jiun-api 사용량 보고. 키가 없으면 보고하지 않는다 (로컬 개발). */
  JIUN_API_URL: z.string().url().default("https://api.jiun.dev"),
  JIUN_USAGE_SERVICE_ID: z.string().default("somun"),
  JIUN_USAGE_KEY: z.string().optional(),
  /** 영상 서버(src/video). 둘 다 있어야 글감 화면에 "영상 만들기"가 보인다. */
  SOMUN_VIDEO_URL: z.string().url().optional(),
  SOMUN_VIDEO_TOKEN: z.string().min(16).optional(),
  /** 사용자의 bridge가 접속할 영상 서버 주소. somun이 내부 주소로 붙을 때 따로 정한다. 없으면 SOMUN_VIDEO_URL. */
  SOMUN_VIDEO_PUBLIC_URL: z.string().url().optional(),
});

export type Config = z.infer<typeof schema> & { dbFile: string; anonymous: boolean };

export function privacyContact(config: Config): { operator: string; contact: string } | undefined {
  const { SOMUN_PRIVACY_OPERATOR: operator, SOMUN_PRIVACY_CONTACT: contact } = config;
  return operator && contact ? { operator, contact } : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // .env.example을 복사하면 쓰지 않는 항목이 빈 값으로 남는다. 빈 값은 지정하지 않은 것으로 본다.
  // 로그인 설정은 예외다. 배포에서 값이 빠진 채 시작하면 발급자를 확인하지 않거나 모두를 운영자로 볼 수 있어, 빈 값이면 시작하지 않는다.
  const parsed = schema.parse(Object.fromEntries(Object.entries(env).filter(([key, value]) => value?.trim() || (value !== undefined && /^AUTH_(ISSUER|JWKS_URL)$/.test(key)))));
  if (parsed.SOMUN_ALLOW_ANONYMOUS !== "true" && !parsed.SOMUN_TOKEN && !parsed.AUTH_JWKS_URL) {
    throw new Error("인증 방식이 없습니다. SOMUN_ALLOW_ANONYMOUS=true, SOMUN_TOKEN, 또는 AUTH_JWKS_URL 중 하나가 필요합니다.");
  }
  return { ...parsed, dbFile: `${parsed.DATA_DIR}/somun.db`, anonymous: parsed.SOMUN_ALLOW_ANONYMOUS === "true" };
}
