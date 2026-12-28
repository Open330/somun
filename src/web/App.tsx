import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import type { CandidateListItem, SettingsView } from "@shared/types";
import { api, ApiError, endSession, legacyToken, startSession, UNAUTHORIZED_EVENT, useResource } from "./lib/api";
import { useAuth } from "./lib/auth/context";
import { privacyEnabled } from "./lib/privacy";
import { AppToastProvider, Skeleton, stageOf } from "./components/ui";
import { ChunkBoundary } from "./components/ChunkBoundary";
import { LocaleSwitch, useAccountLocaleSync } from "./components/LocaleSwitch";
import AuthCallback from "./pages/AuthCallback";
import Landing from "./pages/Landing";
import TokenLogin from "./pages/TokenLogin";
import NotFound from "./pages/NotFound";
import { Lockup, Mark } from "./components/Mark";
import { useWorkspaceStatus, WorkStatusButton, WorkStatusPanel } from "./components/WorkspaceStatus";
import type { AccountWorkspaces } from "@shared/workspaces";
import { AccountWorkspace, WorkspacePicker } from "./components/AccountWorkspace";
import { t, useLocale } from "./i18n";

// 로그인 뒤 화면은 필요할 때 받는다. 첫 화면(랜딩·로그인)이 가벼워진다.
const Candidate = lazy(() => import("./pages/Candidate"));
const Connectors = lazy(() => import("./pages/Connectors"));
const Inbox = lazy(() => import("./pages/Inbox"));
const Published = lazy(() => import("./pages/Published"));
const Products = lazy(() => import("./pages/Products"));
const Settings = lazy(() => import("./pages/Settings"));
const Voice = lazy(() => import("./pages/Voice"));
const GithubSetup = lazy(() => import("./pages/GithubSetup"));
const Pick = lazy(() => import("./pages/Pick"));
const Privacy = lazy(() => import("./pages/Privacy"));
const SetupGithubApp = lazy(() => import("./pages/SetupGithubApp"));

/** 인증 확인 중. 빈 화면 대신 로고와 상태를 보여준다. */
const Booting = () => (
  <div className="booting" role="status" aria-live="polite">
    <Mark size={32} />
    <span>{t("불러오는 중…")}</span>
  </div>
);

const NAV = [
  ["/", "글감"],
  ["/products", "제품"],
  ["/published", "발행 기록"],
  ["/connectors", "연결 관리"],
  ["/voice", "문체"],
  ["/settings", "설정"],
] as const;

/** 개인정보 안내는 로그인 여부와 상관없이 같은 화면이다. 서버에 운영자와 문의처가 없으면 열지 않는다. */
export default function App() {
  const { pathname } = useLocation();
  if (!privacyEnabled() || !/^\/privacy\/*$/i.test(pathname)) return <Main />;
  return (
    <ChunkBoundary resetKey={pathname}>
      <Suspense fallback={<Booting />}>
        <Privacy />
      </Suspense>
    </ChunkBoundary>
  );
}

function Main() {
  const auth = useAuth();
  const [tokenState, setTokenState] = useState<"checking" | "ok" | "need" | "form" | "down">("checking");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (auth.enabled) return;
    // 예전 버전이 localStorage에 둔 토큰이 있으면 세션 쿠키로 바꾼다(한 번).
    const legacy = legacyToken();
    (legacy ? startSession(legacy) : Promise.resolve())
      .then(() => api("/me"))
      .then(() => setTokenState("ok"))
      // 서버가 답하지 못한 것은 로그아웃이 아니다. 로그인한 사람에게 소개 화면을 보이지 않고 다시 시도하게 한다.
      .catch((e: unknown) => setTokenState(e instanceof ApiError && (e.status === 0 || e.status >= 500) ? "down" : "need"));
  }, [auth.enabled, attempt]);
  // 세션이 끝나면 멈춘 화면 대신 로그인으로 돌아간다.
  useEffect(() => {
    const onUnauthorized = () => {
      if (auth.enabled) void auth.signOut();
      else setTokenState((s) => (s === "form" ? s : "need"));
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [auth]);
  if (!auth.enabled && tokenState === "checking") return <Booting />;
  if (!auth.enabled && tokenState === "down")
    return (
      <div className="booting" role="alert">
        <p>{t("서비스 서버에 연결하지 못했습니다. 네트워크 상태를 확인해 주세요.")}</p>
        <button
          onClick={() => {
            setTokenState("checking");
            setAttempt((n) => n + 1);
          }}
        >
          {t("다시 시도")}
        </button>
      </div>
    );
  if (!auth.enabled && tokenState === "need") return <Landing onToken={() => setTokenState("form")} />;
  if (!auth.enabled && tokenState === "form") return <TokenLogin onDone={() => setTokenState("ok")} />;
  if (auth.enabled && auth.isLoading) return <Booting />;
  if (auth.enabled && !auth.isAuthenticated) {
    return (
      <Routes>
        <Route path="/auth/callback" element={<AuthCallback />} />
        <Route path="*" element={<Landing />} />
      </Routes>
    );
  }
  return (
    <AccountWorkspace key={auth.enabled ? auth.user?.id : "local"}>
      {(account) => (
        <Shell
          account={account}
          onSignOut={async () => {
            if (auth.enabled) await auth.signOut();
            else {
              await endSession();
              setTokenState("need");
            }
          }}
          who={auth.enabled ? (auth.user?.displayName ?? auth.user?.username ?? "") : t("토큰 세션")}
        />
      )}
    </AccountWorkspace>
  );
}

/** 가로로 미는 메뉴에서 이 항목을 가운데로 옮긴다. 양 끝에 고정된 버튼 뒤에 숨지 않게 한다. */
function centerInMenu(bar: Element, item: Element) {
  const outer = bar.getBoundingClientRect();
  const inner = item.getBoundingClientRect();
  bar.scrollLeft += inner.left + inner.width / 2 - (outer.left + outer.width / 2);
}

function Shell({ onSignOut, who, account }: { account: AccountWorkspaces; onSignOut: () => void | Promise<void>; who: string }) {
  const location = useLocation();
  const work = useWorkspaceStatus();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(false);
    try {
      await onSignOut();
    } catch {
      setSignOutError(true);
    } finally {
      setSigningOut(false);
    }
  };
  const { data: rows } = useResource<CandidateListItem[]>("/candidates", ["candidates", "drafts", "publications"]);
  const { data: suggestions } = useResource<{ id: number }[]>("/suggestions", ["settings"]);
  const { data: settings } = useResource<SettingsView>("/settings", ["settings"]);
  useAccountLocaleSync(settings);
  // 좁은 화면의 메뉴는 가로로 민다. 지금 화면의 이름이 밖에 숨지 않게 가운데로 옮긴다.
  const menuBar = useRef<HTMLDivElement>(null);
  const locale = useLocale();
  useLayoutEffect(() => {
    const current = menuBar.current?.querySelector("a.active");
    if (current) centerInMenu(menuBar.current!, current);
  }, [location.pathname, locale]);
  const review = (rows ?? []).filter((c) => stageOf(c).key === "review").length;
  const pending = suggestions?.length ?? 0;
  const links = NAV.map(([to, label]) => (
    <NavLink key={to} to={to} end={to === "/"}>
      {t(label)}
      {to === "/" && review ? <span className="count">{review}</span> : null}
      {to === "/voice" && pending ? (
        <span className="count" title={t("지침 제안")}>
          {pending}
        </span>
      ) : null}
    </NavLink>
  ));
  return (
    <div className="layout">
      <a className="skip-link" href="#main-content">
        {t("본문으로 바로 가기")}
      </a>
      <aside className="sidebar">
        <div className="brand">
          <Lockup size={30} />
        </div>
        <span className="nav-caption">{t("워크스페이스")}</span>
        <nav className="nav" aria-label={t("주 메뉴")}>
          {links}
        </nav>
        <WorkStatusButton state={work} />
        <div className="spacer" />
        <div className="sidebar-note">
          <b>{t("만드는 일에 집중하세요.")}</b>
          <p>{t("알릴 이야기는 여기 모아둘게요.")}</p>
        </div>
        <div className="who-locale">
          <LocaleSwitch compact />
        </div>
        <div className="who">
          <span>{who}</span>
          <button className="ghost sm" disabled={signingOut} onClick={() => void signOut()}>
            {signingOut ? t("로그아웃 중…") : t("나가기")}
          </button>
        </div>
      </aside>
      <div>
        <div
          className="topbar"
          ref={menuBar}
          onFocus={(e) => {
            // 키보드로 옮길 때만 민다. 누르는 중에 움직이면 다른 곳이 눌린다.
            if (e.target.matches("a:focus-visible, select:focus-visible")) centerInMenu(e.currentTarget, e.target);
          }}
        >
          <div className="brand">
            <Mark size={26} />
          </div>
          <WorkStatusButton state={work} mobile />
          {links}
          <span className="mobile-locale">
            <LocaleSwitch compact />
          </span>
          <button className="ghost sm mobile-signout" disabled={signingOut} onClick={() => void signOut()}>
            {signingOut ? t("로그아웃 중…") : t("나가기")}
          </button>
        </div>
        <WorkStatusPanel state={work} candidates={rows ?? []} />
        <main className="main" id="main-content" tabIndex={-1}>
          <WorkspacePicker account={account} />
          {signOutError && (
            <div className="inline-notice is-error" role="alert">
              <span>{t("로그아웃하지 못했습니다. 세션이 유지될 수 있습니다. 다시 시도해 주세요.")}</span>
              <button disabled={signingOut} onClick={() => void signOut()}>
                {t("로그아웃 다시 시도")}
              </button>
            </div>
          )}
          <AppToastProvider>
            <ChunkBoundary resetKey={location.pathname}>
              <Suspense fallback={<Skeleton rows={4} />}>
                <Routes>
                  <Route path="/" element={<Inbox />} />
                  <Route path="/c/:id" element={<Candidate />} />
                  <Route path="/products" element={<Products />} />
                  <Route path="/published" element={<Published />} />
                  <Route path="/connectors" element={<Connectors />} />
                  <Route path="/voice" element={<Voice />} />
                  <Route path="/settings" element={<Settings />} />
                  <Route path="/welcome" element={<Landing />} />
                  <Route path="/github/setup" element={<GithubSetup />} />
                  <Route path="/github/pick" element={<Pick />} />
                  <Route path="/setup/github-app" element={<SetupGithubApp />} />
                  <Route path="/auth/callback" element={<AuthCallback />} />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Suspense>
            </ChunkBoundary>
          </AppToastProvider>
        </main>
      </div>
    </div>
  );
}
