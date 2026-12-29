import { postLength } from "@core/post-length";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { channelSpec, composeLink, draftChannelSpec, submittedTitle, type Channel, type ChannelSpec, fitsBlogPost } from "@core/channels";
import { trackLinksWithin } from "@core/links";
import { blogHost } from "@shared/blog";
import type { CandidateStatus, ConditionReviewState, Draft, Evidence, Publication } from "@shared/types";
import { LintBadges, Menu, REASONS, lintDetail, useShowNotice } from "../../components/ui";
import { ChannelPreview, WordDiff } from "../../components/preview";
import { del, patch, post, useResource } from "../../lib/api";
import { clipboardAvailable, copyText } from "../../lib/clipboard";
import { postLink } from "../../lib/post-link";
import { withRemark } from "../../lib/remark";
import { useAuth } from "../../lib/auth/context";
import { linkTargets } from "../../lib/link-target";
import { dateLocale, t } from "../../i18n";
import { localDateTime } from "../../lib/publication-time";
import { useDraftReview } from "../../lib/useDraftReview";
import DraftEvidenceReview from "./DraftEvidenceReview";
import DraftNotes from "./DraftNotes";

/**
 * 채널·언어 하나의 초안: 검토, 수정, 복사, 다시 쓰기, 버리기, 게시 링크 기록.
 * 수정 중인지는 onDirty로 알리고, 이탈은 글감 화면이 막는다(useUnsavedGuard).
 */

type PublicationLink = Pick<Publication, "id" | "url" | "draftId"> & { publishedAt?: number };

// 화면 전체에서 마지막으로 누른 복사. 저장 응답을 기다리는 사이 다른 언어·채널의 초안 복사를 눌렀다면,
// 늦게 온 이전 복사는 클립보드에 쓰지도 기록하지도 않는다(뒤에 끝난 복사를 이전 글로 덮지 않는다).
let lastCopy = 0;
/** 실제로 끝난 복사 중 가장 나중에 누른 것. 버려진 복사를 알릴 때, 뒤에 성공한 복사의 알림을 가리지 않게 한다. */
let lastCopied = 0;

/** 이 화면이 아직 떠 있는가. 요청을 기다리는 사이 떠났다면 화면 안의 오류 칸 대신 공통 알림으로 결과를 알린다. */
const useHere = () => {
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return here;
};

const REWRITE_HINTS = ["더 짧게", "첫 문장을 문제로 시작", "숫자를 앞으로", "한계를 더 구체적으로", "질문으로 끝내기", "덜 격식 있게"];

const LangSeg = ({ langs, lang, onLang }: { langs: string[]; lang: string; onLang: (l: string) => void }) =>
  langs.length > 1 ? (
    <div className="lang-seg" role="group" aria-label={t("언어")}>
      {langs.map((l) => (
        <button key={l} aria-pressed={l === lang} className={l === lang ? "on" : ""} onClick={() => onLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  ) : (
    <span className="badge outline">{lang.toUpperCase()}</span>
  );

/** 서버 확인을 마친 글을 다시 확인하지 않고 복사할 수 있는 시간. */
const CHECKED_MS = 60_000;
export default function DraftPanel({
  cid,
  preset,
  channel,
  lang,
  langs,
  onLang,
  drafts,
  publications = [],
  busy,
  blocked,
  onRedraft,
  showToast,
  expectedModel,
  draftModelResetAt,
  onDirty,
  homepage,
  sourceLink,
  evidence,
  nothingNew = false,
  canRewrite = true,
  status,
  initialDraftId,
  track = true,
}: {
  cid: number;
  preset?: ChannelSpec;
  channel: Channel;
  lang: string;
  langs: string[];
  onLang: (l: string) => void;
  drafts: Draft[];
  publications?: PublicationLink[];
  busy: boolean;
  /** 공유 모델을 쓸 수 없는 이유. 있으면 서버가 거절할 생성 버튼만 끈다. 안내는 글감 화면이 보인다. */
  blocked?: string;
  onRedraft: (instruction?: string, introduction?: boolean) => Promise<boolean>;
  showToast: (m: string) => void;
  expectedModel?: string;
  draftModelResetAt?: number;
  onDirty?: (dirty: boolean) => void;
  homepage?: string;
  sourceLink?: string;
  evidence?: Evidence;
  /** 알릴 변경이 없어 소개가 아닌 초안은 서버가 거절한다. */
  nothingNew?: boolean;
  /** 이 채널·언어의 초안을 같은 목적으로 다시 쓸 수 있는가. */
  canRewrite?: boolean;
  status?: CandidateStatus;
  initialDraftId?: number;
  track?: boolean;
}) {
  // 서버는 보관한 글감의 초안을 만들지 않는다.
  const archived = status === "dropped";
  const mayRewrite = canRewrite && !archived;
  const cannotGenerate = busy || Boolean(blocked);
  const [savedDraft, setSavedDraft] = useState<Draft | null>(null);
  const merged = drafts.map((d) => {
    const sameRevision =
      !d.conditionReview || !savedDraft?.conditionReview || d.conditionReview.revision === savedDraft.conditionReview.revision;
    return savedDraft?.id === d.id && (savedDraft.updatedAt > d.updatedAt || (savedDraft.updatedAt === d.updatedAt && sameRevision))
      ? savedDraft
      : d;
  });
  const versions = [...merged].sort((a, b) => b.version - a.version);
  const [editing, setEditing] = useState(false);
  const [editBase, setEditBase] = useState<Draft | null>(null);
  const newest = versions.find((d) => d.status !== "dropped") ?? null;
  const latest = editing && editBase ? editBase : newest;
  const beginEdit = () => {
    setEditBase(latest);
    setEditing(true);
  };
  const [viewId, setViewId] = useState<number | null>(initialDraftId ?? null);
  const firstSync = useRef(true);
  // 새 버전이 도착한 뒤 이전 판에 저장하면, 저장 직후 한 번만 그 판을 보여준다.
  const pinAfterSave = useRef<number | null>(null);
  // 서버의 이전 복사 기록만으로 이번 확인 보류나 클립보드 거부를 성공으로 표시하지 않는다.
  const [heldCopy, setHeldCopy] = useState<Pick<Draft, "id" | "updatedAt"> | null>(null);
  // 복사한 판 뒤에 새 판이 있을 때 사용자가 고른 링크 대상. 고를 수 있는 판이 바뀌어 목록에 없으면 기본값으로 돌아간다.
  const [linkTo, setLinkTo] = useState<number | null>(null);
  // 저장하며 수치·주장 경고를 보여준 판(id와 본문).
  const warned = useRef<string | null>(null);
  // 서버 확인까지 마쳤지만 기다리는 사이 브라우저가 복사를 막은 글. 다시 누르면 기다리지 않고 바로 복사한다.
  const checked = useRef<{ id: number; updatedAt: number; text: string; at: number } | null>(null);
  const shown = (viewId !== null ? versions.find((d) => d.id === viewId) : null) ?? latest;
  const auth = useAuth();
  const author = auth.user?.displayName ?? auth.user?.username ?? "you";
  const baseSpec = preset ?? channelSpec(channel);
  const spec = draftChannelSpec(baseSpec, shown?.purpose);
  const [title, setTitle] = useState(latest?.title ?? "");
  const [body, setBody] = useState(latest?.body ?? "");
  const [view, setView] = useState<"preview" | "text">("preview");
  const [url, setUrl] = useState("");
  // 게시한 계정. 비워 두면 X·Threads 링크의 핸들로 서버가 채운다. 이전에 쓴 계정은 목록으로 고른다.
  const [account, setAccount] = useState("");
  const accountSummary = useResource<{ byAccount?: { key: string }[] }>("/publications/summary", ["publications"]);
  const knownAccounts = (accountSummary.data?.byAccount ?? [])
    .filter((g) => g.key.startsWith(`${channel} `))
    .map((g) => g.key.slice(channel.length + 1));
  const [publishedAt, setPublishedAt] = useState(() => localDateTime());
  const [recorded, setRecorded] = useState<PublicationLink | null>(null);
  useEffect(() => {
    if (
      recorded &&
      publications.some(
        (p) =>
          p.id === recorded.id && p.url === recorded.url && (recorded.publishedAt === undefined || p.publishedAt === recorded.publishedAt),
      )
    )
      setRecorded(null);
  }, [recorded, publications]);
  const [removedIds, setRemovedIds] = useState<number[]>([]);
  const records = [...(recorded ? [recorded] : []), ...publications].filter((p) => !removedIds.includes(p.id));
  const publication = latest ? records.find((p) => p.draftId === latest.id) : records[0];
  const shownPublication = shown ? records.find((p) => p.draftId === shown.id) : undefined;
  const [showDraft, setShowDraft] = useState(false);
  const [remark, setRemark] = useState<string | null>(null);
  const remarkInput = useRef<HTMLInputElement>(null);
  const [dropOpen, setDropOpen] = useState(false);
  const [dropReason, setDropReason] = useState<(typeof REASONS)[number][0]>("voice");
  const [rewriteOpen, setRewriteOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [action, setAction] = useState<string | null>(null);
  const here = useHere();
  const [actionError, setActionError] = useState<string | null>(null);
  const errorNotice = useShowNotice(actionError);
  // 원문 조건을 확인하지 않아 멈춘 복사. 확인하면 복사 버튼으로 돌려보낸다.
  const [conditionHold, setConditionHold] = useState<{ id: number; message: string } | null>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const [returnToCopy, setReturnToCopy] = useState(false);
  // 확인 칸이 접히고 버튼이 다시 켜진 뒤에 옮긴다.
  useEffect(() => {
    if (!returnToCopy || action) return;
    setReturnToCopy(false);
    copyButton.current?.focus({ preventScroll: true });
    copyButton.current?.scrollIntoView?.({ block: "center" });
  }, [returnToCopy, action]);
  const holdForConditions = (id: number, message: string) => {
    if (evidence && here.current) setConditionHold({ id, message });
    else report(message);
  };
  // 다른 탭이 먼저 저장했을 때 다시 시도할 동작. 입력은 그대로 두고 덮어쓸지 사용자가 고른다.
  const [conflict, setConflict] = useState<{ copyAfter: boolean } | null>(null);
  const flushReview = useDraftReview(
    !shownPublication && (editing || shown?.status !== "copied") ? (editing ? latest?.id : shown?.id) : undefined,
  );
  const unsaved = editing && (body !== (latest?.body ?? "") || title !== (latest?.title ?? ""));
  const remarkTyped = Boolean(latest && remark?.trim());
  // 화면의 이탈 보호가 같은 커밋에서 바뀌게 그리기 전에 알린다.
  useLayoutEffect(() => {
    onDirty?.(unsaved || remarkTyped);
    return () => onDirty?.(false);
  }, [unsaved, remarkTyped, onDirty]);

  useEffect(() => {
    if (editing) return;
    setTitle(latest?.title ?? "");
    setBody(latest?.body ?? "");
    setEditing(false);
    const pin = pinAfterSave.current;
    pinAfterSave.current = null;
    setViewId(firstSync.current ? (initialDraftId ?? null) : pin);
    firstSync.current = false;
    setRewriteOpen(false);
  }, [latest?.id, latest?.title, latest?.body, latest?.status, latest?.purpose, editing, initialDraftId]);

  // 예전에 저장된 Show GN 제목에 남은 "Show GN:"은 게시판이 다시 붙이므로 복사할 때 뺀다.
  const full = spec.hasTitle ? `${submittedTitle(channel, title)}\n\n${body}` : body;
  // 클립보드로 가는 글. 저장된 초안은 그대로 두고 링크에만 채널 표시를 붙인다.
  // 채널 표시로 글자 수를 넘기면 검사한 원문을 그대로 보낸다(추적 링크는 선택 기능).
  const outgoing = track ? trackLinksWithin(full, { channel, homepage, maxChars: spec.maxChars }) : full;
  // 복사 전에 확인할 경고: 원자료에서 찾지 못한 수치·주장(서버의 COPY_CONFIRM_RULES). 게시하면 되돌리기 어렵다.
  const unsupported = (d: Draft) =>
    d.lint?.find(
      (item) =>
        (item.rule === "numbers_need_review" ||
          item.rule === "claims_need_review" ||
          item.rule === "source_gap" ||
          item.rule === "source_unchecked" ||
          (item.rule === "source_conditions_need_review" &&
            d.conditionReview?.confirmedAt === undefined &&
            !d.conditionReview?.autoChecked)) &&
        !item.ok,
    );
  const warningText = (item: NonNullable<ReturnType<typeof unsupported>>) =>
    lintDetail(item) ??
    (item.rule === "claims_need_review" ? t("원자료에서 찾지 못한 주장이 있습니다.") : t("원자료에서 찾지 못한 수치가 있습니다."));
  const postEdit = (id: number, base: Draft, markCopied: boolean, overwrite: boolean, copyIfClean?: boolean) =>
    post<Draft & { copyHeld?: boolean }>(`/drafts/${id}/edit`, {
      title: spec.hasTitle ? title : undefined,
      body,
      markCopied,
      copyIfClean,
      base: overwrite ? undefined : { title: base.title ?? undefined, body: base.body, updatedAt: markCopied ? base.updatedAt : undefined },
    });
  // 저장·복사를 기다리는 사이 다른 언어·채널로 옮기면 이 패널은 사라지고 알림만 남는다. 그때는 어느 글의 결과인지 알림에 적는다.
  const postName = spec.fixedLang ? t(spec.label) : `${t(spec.label)} · ${lang.toUpperCase()}`;
  const notice = (message: string) => showToast(here.current ? message : `${postName}: ${message}`);
  const report = (message: string) => (here.current ? setActionError(message) : notice(message));
  const save = async (copyAfter: boolean, overwrite = false) => {
    if (!latest || action || !body.trim()) return;
    const bodyChanged = latest.body !== body || (latest.title ?? "") !== (title || "");
    if (copyAfter && !bodyChanged && latest.conditionReview?.required && latest.conditionReview.confirmedAt === undefined) {
      setActionError(null);
      holdForConditions(latest.id, t("원문 조건을 확인한 뒤 복사해 주세요."));
      return;
    }
    const check = !bodyChanged ? unsupported(latest) : undefined;
    // 고친 글을 저장하며 경고를 보여줬다면, 이어서 누른 복사는 같은 경고로 다시 묻지 않는다.
    const acknowledged = !bodyChanged && warned.current === `${latest.id}\n${latest.body}`;
    warned.current = null;
    if (copyAfter && check && !acknowledged && !window.confirm(`${warningText(check)}\n\n${t("확인했다면 그대로 복사할까요?")}`)) return;
    setAction(copyAfter ? "copy" : "save");
    setActionError(null);
    setConflict(null);
    let copied = false;
    let savedWithWarning = false;
    const keep = (d: Draft) => {
      if (!d?.id) return;
      setSavedDraft(d);
      if (newest && d.id !== newest.id) pinAfterSave.current = d.id;
    };
    try {
      if (copyAfter) {
        // 수정하지 않은 글도 최신 원문을 서버에서 확인한 뒤 클립보드에 쓴다.
        // 클립보드에는 클릭한 순간 응답을 기다리는 ClipboardItem을 넘긴다(응답 뒤에 쓰면 브라우저가 사용자 동작이 아니라며 막는다).
        const text = outgoing;
        const confirmed = !bodyChanged && (acknowledged || Boolean(check));
        // 저장·검사와 복사 기록을 분리한다. 실제 클립보드 쓰기가 끝나야 이 판을 복사한 것으로 센다.
        const prior = checked.current;
        checked.current = null;
        const retry =
          !bodyChanged &&
          prior?.id === latest.id &&
          prior.updatedAt === latest.updatedAt &&
          prior.text === text &&
          Date.now() - prior.at < CHECKED_MS;
        const direct = retry ? copyText(text) : null;
        direct?.catch(() => undefined);
        const request = retry ? Promise.resolve(latest) : postEdit(latest.id, latest, false, overwrite, !confirmed);
        const ticket = ++lastCopy;
        // 저장 응답 때 한 번만 판단한다. 클립보드에 넘긴 뒤 다시 물어 "썼지만 기록하지 않음"이 되지 않게 한다.
        let decided: boolean | undefined;
        const superseded = () => (decided ??= ticket !== lastCopy);
        const held = (d: Draft & { copyHeld?: boolean }) =>
          d.copyHeld || (d.conditionReview?.required && d.conditionReview.confirmedAt === undefined) || (!confirmed && unsupported(d));
        const writeItem = async () => {
          const content = request.then((d) => {
            if (held(d) || superseded()) throw new Error("held");
            return new Blob([text], { type: "text/plain" });
          });
          // 브라우저가 내용을 읽기 전에 쓰기를 거절할 수 있다. 저장 오류는 아래에서 따로 처리한다.
          content.catch(() => undefined);
          await navigator.clipboard.write([new ClipboardItem({ "text/plain": content })]);
        };
        const clip =
          !(latest.conditionReview?.required && bodyChanged) &&
          typeof ClipboardItem !== "undefined" &&
          typeof navigator.clipboard?.write === "function"
            ? writeItem()
            : null;
        clip?.catch(() => undefined);
        const saved = await request;
        keep(saved);
        setEditing(false);
        setHeldCopy({ id: saved.id, updatedAt: saved.updatedAt });
        if (held(saved)) {
          const warning = unsupported(saved);
          warned.current = `${saved.id}\n${saved.body}`;
          if (saved.conditionReview?.required && saved.conditionReview.confirmedAt === undefined)
            holdForConditions(saved.id, t("저장했습니다. 원문 조건을 확인한 뒤 복사해 주세요."));
          else
            report(
              [t("저장했습니다."), warning ? warningText(warning) : "", t("확인했다면 다시 복사를 눌러 주세요.")].filter(Boolean).join(" "),
            );
          if (here.current) showToast(t("수정한 내용을 저장했습니다."));
          return;
        }
        // 저장은 남기되, 그사이 시작한 새 복사를 이 글로 덮거나 이 판을 복사한 것으로 세지 않는다.
        if (superseded()) {
          if (lastCopied < ticket) notice(t("저장했지만 복사하지 않았습니다. 뒤에 누른 다른 복사가 있습니다."));
          return;
        }
        try {
          await (direct ?? clip ?? copyText(text));
          copied = true;
          lastCopied = Math.max(lastCopied, ticket);
        } catch {
          if (!clipboardAvailable() && !retry) {
            checked.current = { id: saved.id, updatedAt: saved.updatedAt, text, at: Date.now() };
            // 이미 확인한 경고를 다시 묻느라 또 늦어지지 않게 한다.
            if (confirmed) warned.current = `${saved.id}\n${saved.body}`;
          }
          report(
            clipboardAvailable() || !retry
              ? t("저장했지만 복사하지 못했습니다. 복사를 한 번 더 눌러 주세요.")
              : t("저장했지만 브라우저가 이 주소에서 복사를 막았습니다. 글을 직접 선택해 복사하거나 https 주소로 접속해 주세요."),
          );
          return;
        }
        // 복사 사이 다른 탭에서 고친 판을 덮어쓰거나 그 판에 복사를 기록하지 않는다.
        const marked = await postEdit(saved.id, saved, true, false, !confirmed);
        keep(marked);
        if (held(marked) || marked.status !== "copied") {
          setHeldCopy({ id: marked.id, updatedAt: marked.updatedAt });
          report(t("복사는 완료했지만 저장하지 못했습니다."));
          return;
        }
        setHeldCopy(null);
      } else {
        const saved = await postEdit(latest.id, latest, false, overwrite);
        keep(saved);
        setEditing(false);
        const after = bodyChanged ? unsupported(saved) : undefined;
        if (after) report(here.current ? warningText(after) : `${t("저장했습니다.")} ${warningText(after)}`);
        savedWithWarning = Boolean(after) && !here.current;
      }
      void flushReview();
      if (savedWithWarning) return; // 알림은 하나만 보인다. 경고를 "저장했습니다"로 덮지 않는다.
      if (!copyAfter) notice(t("수정한 내용을 저장했습니다."));
      else if (!here.current || langs.length > 1)
        showToast(t("{target} 글을 복사했습니다. 채널에 게시한 뒤 {target} 화면에 링크를 남겨주세요.", { target: postName }));
      else showToast(t("복사했습니다. 채널에 게시한 뒤 아래에 링크를 남겨주세요."));
    } catch (err) {
      if (copied) {
        report(t("복사는 완료했지만 저장하지 못했습니다."));
      } else if ((err as { status?: number }).status === 409) {
        setConflict({ copyAfter });
        report(
          here.current
            ? t("편집하는 사이 다른 곳에서 이 초안이 먼저 저장되었습니다. 입력한 내용은 그대로 있습니다.")
            : t("다른 곳에서 이 초안을 먼저 바꿔 처리하지 못했습니다. 최신 내용을 확인해 주세요."),
        );
      } else {
        report(`${t("저장하지 못했습니다.")} ${(err as Error).message}`);
      }
    } finally {
      setAction(null);
    }
  };
  const copy = () => save(true);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (
        editing ||
        action ||
        !latest ||
        (ev.target as HTMLElement)?.closest("input, textarea, select, button, a, [contenteditable=true]") ||
        ev.metaKey ||
        ev.ctrlKey ||
        ev.altKey
      )
        return;
      if (viewId !== null && viewId !== latest.id) return;
      if (ev.key === "c") void copy();
      if (ev.key === "e") beginEdit();
      if (ev.key === "r" && mayRewrite && !cannotGenerate) setRewriteOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const displayedPublication = viewId !== null ? shownPublication : publication;
  if (displayedPublication && !showDraft && !editing)
    return (
      <>
        <div className="mb-10">
          <LangSeg langs={langs} lang={lang} onLang={onLang} />
        </div>
        <PublishedCard
          key={displayedPublication.id}
          publication={displayedPublication}
          onUpdated={(updates) => setRecorded({ ...displayedPublication, ...updates })}
          postName={postName}
          showToast={showToast}
          onShowDraft={shown ? () => setShowDraft(true) : undefined}
          onRemoved={() => {
            setRemovedIds((ids) => [...ids, displayedPublication.id]);
            setRecorded(null);
          }}
        />
      </>
    );
  // 블로그 글은 서비스 소개·변경 소식으로 나눠 쓰지 않는다. 초안은 늘 글을 알린다.
  const isBlog = blogHost(evidence?.repo) !== undefined;
  const fits = (item: string) => !isBlog || fitsBlogPost(channel, item);
  const updateHint = t("수집한 변경 내용을 알리는 새 초안을 씁니다.");
  const introductionSpec = draftChannelSpec(baseSpec, "introduction");
  const introductionHint =
    t("변경사항 대신 서비스의 목적과 주요 기능을 소개하는 새 초안을 씁니다.") +
    (introductionSpec.maxSentences
      ? " " +
        t("최대 {sentences}문장 · {characters}자", {
          sentences: introductionSpec.maxSentences,
          characters: introductionSpec.maxChars ?? "∞",
        })
      : "");
  const introductionButton = (
    <button disabled={cannotGenerate} title={blocked ?? introductionHint} onClick={() => void onRedraft(undefined, true)}>
      {t("서비스 처음 소개하기")}
    </button>
  );
  if (!latest) {
    return (
      <div className="card draft-empty">
        <LangSeg langs={langs} lang={lang} onLang={onLang} />
        <p className="muted small m-0">
          {archived
            ? t("보관한 글감입니다. 초안을 쓰려면 먼저 글감을 복원해 주세요.")
            : nothingNew
              ? [
                  evidence?.unverifiedHighlights?.length
                    ? t("찾은 변경의 수치를 원자료에서 확인하지 못해 {target} 변경 소식은 쓸 수 없습니다.", { target: postName })
                    : t("알릴 만한 변경이 없어 {target} 변경 소식은 쓸 수 없습니다.", { target: postName }),
                  t("서비스를 소개하는 글은 지금 쓸 수 있습니다."),
                  // 다시 분석하기는 저장해 둔 자료를 본다. 원자료를 고쳤으면 먼저 가져와야 한다.
                  // 발행한 글감은 어느 쪽으로도 갱신되지 않는다.
                  status === "published"
                    ? ""
                    : evidence?.unverifiedHighlights?.length
                      ? t("원자료에 수치를 적었다면 글감 목록에서 ‘새 변경 가져오기’를 눌러 주세요.")
                      : t("새 변경이 모이면 ⋯ 메뉴의 ‘다시 분석하기’를 눌러 주세요."),
                ]
                  .filter(Boolean)
                  .join(" ")
              : t("{target} 초안이 아직 없습니다. 설정된 문체와 이 글감의 사실만으로 씁니다.", {
                  target: postName,
                })}
        </p>
        {!nothingNew && !archived && (
          <button className="primary" disabled={cannotGenerate} title={blocked} onClick={() => void onRedraft()}>
            {busy ? t("쓰는 중…") : t("초안 쓰기")}
          </button>
        )}
        {!isBlog && !archived && (
          <>
            {introductionButton}
            {!nothingNew && (
              <button disabled={cannotGenerate} title={blocked ?? updateHint} onClick={() => void onRedraft(undefined, false)}>
                {t("변경 소식으로 쓰기")}
              </button>
            )}
          </>
        )}
      </div>
    );
  }
  const changed = latest.body !== body || (latest.title ?? "") !== (title || "");
  const isOld = shown && shown.id !== latest.id;
  // 게시 링크는 실제로 복사한 판에 단다. 복사한 뒤 다시 썼다면 어느 판에 달지 고를 수 있고, 기본은 복사본이다.
  const targets = isOld ? null : linkTargets(latest, versions, new Set(records.flatMap((p) => (p.draftId ? [p.draftId] : []))));
  const target = targets && (targets.options.find((o) => o.id === linkTo) ?? targets.options.find((o) => o.id === targets.defaultId));
  const mixedPurposes = targets ? new Set(targets.options.map((o) => o.purpose ?? "update")).size > 1 : false;
  const postDraft = isOld
    ? shown.status === "copied"
      ? shown
      : null
    : target
      ? (versions.find((d) => d.id === target.id) ?? latest)
      : latest;
  const postDone = postDraft ? records.some((p) => p.draftId === postDraft.id) : true;
  // 복사(원문 조건·수치 확인을 거친 단계)를 마친 판만 작성 화면에 미리 채운다. 확인 전 글을 채워 보내 그 확인을 건너뛰지 않게 한다.
  const copied =
    postDraft?.status === "copied" &&
    !(postDraft.conditionReview?.required && postDraft.conditionReview.confirmedAt === undefined) &&
    !(heldCopy?.id === postDraft.id && heldCopy.updatedAt === postDraft.updatedAt);
  const postSpec = draftChannelSpec(baseSpec, postDraft?.purpose);
  const composeHref =
    copied && (postSpec.maxChars === null || postLength(channel, postDraft.body) <= postSpec.maxChars)
      ? composeLink(postSpec, track ? trackLinksWithin(postDraft.body, { channel, homepage, maxChars: postSpec.maxChars }) : postDraft.body)
      : postSpec.composeUrl;
  const displayed = editing ? latest : (shown ?? latest);
  const count = postLength(channel, editing ? body : displayed.body);
  const checks = displayed.lint.filter((item) => !item.ok && item.detail);
  // 설정된 모델을 다시 쓸 수 있을 때까지 남은 시간. 한 시간 안일 때만 배지에 시각을 보이고, 더 멀면 툴팁에만 둔다.
  const resetIn = draftModelResetAt ? draftModelResetAt - Date.now() : 0;
  const confirmConditions = async () => {
    if (action || editing || !displayed.conditionReview?.required) return;
    setAction("confirm");
    setActionError(null);
    try {
      const review = await post<ConditionReviewState>(`/drafts/${displayed.id}/conditions/confirm`, {
        revision: displayed.conditionReview.revision,
      });
      setSavedDraft({ ...displayed, conditionReview: review });
      if (conditionHold?.id === displayed.id) {
        setConditionHold(null);
        setReturnToCopy(true);
      }
    } catch (error) {
      report(`${t("조건 확인을 저장하지 못했습니다.")} ${(error as Error).message}`);
    } finally {
      setAction(null);
    }
  };

  return (
    <div className="card draft-card">
      {actionError && (
        <div className="inline-notice is-error" role="alert" ref={errorNotice}>
          <span>{actionError}</span>
          {conflict && (
            <button className="sm" disabled={action !== null} onClick={() => void save(conflict.copyAfter, true)}>
              {t("내 내용으로 덮어쓰기")}
            </button>
          )}
        </div>
      )}
      {shownPublication && showDraft && (
        <div className="inline-notice" role="status">
          <span>{t("이미 게시한 초안입니다.")}</span>
          <button className="ghost sm" onClick={() => setShowDraft(false)}>
            {t("게시 기록으로")}
          </button>
        </div>
      )}
      <div className="draft-head">
        <div className="meta">
          <LangSeg langs={langs} lang={lang} onLang={onLang} />
          {!checks.length && <LintBadges lint={displayed.lint} />}
          {expectedModel && !displayed.model.includes(expectedModel) && displayed.model.startsWith("gemini/") && (
            <span
              className="badge warn"
              title={`${t("설정된 초안 모델({model}) 대신 다른 모델로 생성했습니다. 생성 모델을 확인하고 내용을 검토하세요.", {
                model: expectedModel,
              })}${
                draftModelResetAt && resetIn > 0
                  ? ` ${t("설정된 모델은 {time} 이후 다시 쓸 수 있습니다.", { time: new Date(draftModelResetAt).toLocaleString(dateLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) })}`
                  : ""
              }`}
            >
              {t("대체 모델")}
              {draftModelResetAt && resetIn > 0 && resetIn <= 60 * 60_000
                ? ` · ${t("{time} 이후 다시 쓰기 권장", { time: new Date(draftModelResetAt).toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" }) })}`
                : ""}
            </span>
          )}
        </div>
        {!editing && (
          <div className="row gap-8">
            <div className="seg" role="group" aria-label={t("보기 방식")}>
              <button aria-pressed={view === "preview"} className={view === "preview" ? "active" : ""} onClick={() => setView("preview")}>
                {t("미리보기")}
              </button>
              <button aria-pressed={view === "text"} className={view === "text" ? "active" : ""} onClick={() => setView("text")}>
                {t("텍스트")}
              </button>
            </div>
            <Menu
              subject={displayed.id}
              items={[
                ...(isBlog || archived
                  ? []
                  : [
                      {
                        label: t("서비스 처음 소개하기"),
                        title: blocked ?? introductionHint,
                        disabled: cannotGenerate,
                        onClick: () => onRedraft(undefined, true),
                      },
                      ...(nothingNew
                        ? []
                        : [
                            {
                              label: t("변경 소식으로 쓰기"),
                              title: blocked ?? updateHint,
                              disabled: cannotGenerate,
                              onClick: () => onRedraft(undefined, false),
                            },
                          ]),
                    ]),
                { label: t("버리기 (사유 선택)"), danger: true, onClick: () => setDropOpen(true) },
              ]}
            />
          </div>
        )}
      </div>

      {isOld && shown && (
        <div className="old-ver small">
          <span>{t("v{version} 이전 판을 보고 있습니다.", { version: shown.version })}</span>
          <span className="toolbar">
            <button
              className="sm"
              onClick={() => {
                setTitle(shown.title ?? "");
                setBody(shown.body);
                setViewId(null);
                beginEdit();
              }}
            >
              {t("이 판으로 수정 시작")}
            </button>
            <button className="ghost sm" onClick={() => setViewId(null)}>
              {t("현재 판으로")}
            </button>
          </span>
        </div>
      )}

      {editing ? (
        <>
          {newest && newest.id !== latest.id && (
            <p role="status" className="inline-notice">
              {t("새 버전이 도착했습니다. 수정 내용은 편집을 시작한 v{version}에 저장됩니다.", { version: latest.version })}
            </p>
          )}
          {spec.hasTitle && (
            <input
              aria-label={t("초안 제목")}
              value={title}
              onChange={(ev) => setTitle(ev.target.value)}
              className="mb-8"
              placeholder={t("제목")}
            />
          )}
          <textarea aria-label={t("초안 본문")} value={body} onChange={(ev) => setBody(ev.target.value)} autoFocus />
          <div className="row between mt-6">
            <span className="tiny muted">
              {t("{n}자", { n: `${postLength(channel, body)}${spec.maxChars ? `/${spec.maxChars}` : ""}` })}
            </span>
          </div>
          {changed && (
            <>
              <div className="tiny muted diff-caption">
                {t("바뀐 부분. 복사하면 이 글이 내 문체 예시가 되고, 바꾼 이유는 문체 규칙 제안으로 돌아옵니다.")}
              </div>
              <WordDiff before={latest.body} after={body} />
            </>
          )}
          <div className="toolbar mt-10">
            <button className="primary" disabled={action !== null || !body.trim()} onClick={() => void copy()}>
              {action === "copy" ? t("저장 중…") : t("저장하고 복사")}
            </button>
            <button disabled={action !== null || !body.trim()} onClick={() => void save(false)}>
              {action === "save" ? t("저장 중…") : t("변경 저장")}
            </button>
            <button
              className="ghost"
              onClick={() => {
                setTitle(latest.title ?? "");
                setBody(latest.body);
                setEditing(false);
                setConflict(null);
                setActionError(null);
              }}
            >
              {t("취소")}
            </button>
          </div>
        </>
      ) : (
        <>
          {view === "preview" ? (
            <ChannelPreview channel={channel} title={shown?.title ?? title} body={shown?.body ?? body} author={author} />
          ) : (
            <>
              {spec.hasTitle && <div className="draft-title">{shown?.title ?? title}</div>}
              <div className="draft-body">{shown?.body ?? body}</div>
            </>
          )}
          <div className="draft-meta tiny muted">
            {shown?.purpose && <span>{purposeLabel(shown.purpose, isBlog)}</span>}
            {shown?.sourceExcerpt && (
              <a
                href={shown.sourceExcerpt.url}
                target="_blank"
                rel="noopener noreferrer"
                title={t("초안 생성에 사용한 공식 설명입니다. 이후 편집한 내용과 다를 수 있습니다.")}
              >
                {shown.sourceExcerpt.adapted === true ? t("공식 설명을 바탕으로 작성") : t("공식 설명 발췌로 생성")}
              </a>
            )}
            <span className={spec.maxChars && count > spec.maxChars ? "over" : ""}>
              {t("{n}자", { n: `${count}${spec.maxChars ? ` / ${spec.maxChars}` : ""}` })}
            </span>
            {versions.length > 1 ? (
              <span className="version-select">
                <select
                  className="ver"
                  disabled={editing}
                  value={shown?.id ?? latest.id}
                  onChange={(ev) => setViewId(Number(ev.target.value))}
                  aria-label={t("버전")}
                  title={t("버전")}
                >
                  {versions.map((d) => (
                    <option key={d.id} value={d.id}>
                      v{d.version}
                      {d.status === "dropped" ? t(" (버림)") : d.id === latest.id ? t(" (현재)") : ""} ·{" "}
                      {d.model.split("@")[0].replace("gemini/", "")}
                    </option>
                  ))}
                </select>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="m4 6 4 4 4-4" />
                </svg>
              </span>
            ) : (
              <span>
                v{latest.version} · {latest.model.split("@")[0].replace("gemini/", "")}
              </span>
            )}
          </div>
          {!isOld && (
            <div className="draft-actions">
              <div className="toolbar">
                <button
                  ref={copyButton}
                  className="primary"
                  title={t("단축키 c")}
                  aria-keyshortcuts="c"
                  disabled={action !== null}
                  onClick={() => void copy()}
                >
                  {action === "copy" ? t("복사 중…") : t("초안 복사")}
                </button>
                <button title={t("단축키 e")} aria-keyshortcuts="e" onClick={beginEdit}>
                  {t("수정")}
                </button>
                {latest.purpose !== "retitle" && (
                  <button
                    className={remark !== null ? "active" : ""}
                    aria-expanded={remark !== null}
                    onClick={() => setRemark((v) => (v === null ? "" : null))}
                  >
                    {t("한마디 보태기")}
                  </button>
                )}
                {mayRewrite && (
                  <button
                    className={rewriteOpen ? "active" : ""}
                    title={blocked ?? t("단축키 r")}
                    aria-keyshortcuts="r"
                    disabled={cannotGenerate}
                    onClick={() => setRewriteOpen((o) => !o)}
                  >
                    {busy ? t("쓰는 중…") : t("다시 쓰기")}
                  </button>
                )}
              </div>
              {!mayRewrite && (
                <p className="small muted">
                  {archived
                    ? t("보관한 글감입니다. 다시 쓰려면 먼저 글감을 복원해 주세요.")
                    : t("새로 알릴 변경이 없어 지금은 다시 쓸 수 없습니다. 직접 고치려면 ‘수정’을 눌러 주세요.")}
                </p>
              )}
            </div>
          )}
          {remark !== null && !isOld && (
            <form
              className="rewrite"
              onSubmit={(ev) => {
                ev.preventDefault();
                // 저장이나 복사가 끝나며 편집을 닫으면 방금 붙인 말이 사라진다.
                if (!remark.trim() || action !== null) return;
                beginEdit();
                setBody(withRemark(latest.body, remark));
                setRemark(null);
              }}
            >
              <label className="field">
                <span>{t("글 끝에 붙일 한마디")}</span>
                <input
                  ref={remarkInput}
                  value={remark}
                  autoFocus
                  placeholder={t("예: 저도 매주 손으로 옮겨 적고 있었습니다.")}
                  onChange={(ev) => setRemark(ev.target.value)}
                />
                <small>{t("적은 그대로 붙입니다. 앞의 글은 바꾸지 않고, 저장하기 전에 바뀐 부분을 보여 줍니다.")}</small>
              </label>
              <div className="toolbar">
                <button className="primary" disabled={!remark.trim() || action !== null} type="submit">
                  {t("붙여서 보기")}
                </button>
                <button className="ghost" type="button" onClick={() => setRemark(null)}>
                  {t("닫기")}
                </button>
              </div>
            </form>
          )}
          {rewriteOpen && mayRewrite && !isOld && (
            <div className="rewrite">
              <div className="rewrite-head">
                <b>{t("다시 쓰기")}</b>
                <span className="tiny muted">{t("사실과 숫자는 그대로. 비우면 같은 문체로 새로 씁니다.")}</span>
              </div>
              <div className="chips">
                {REWRITE_HINTS.map((h) => (
                  <button key={h} className="ghost sm chip" onClick={() => setInstruction((v) => (v ? `${v}, ${t(h)}` : t(h)))}>
                    {t(h)}
                  </button>
                ))}
              </div>
              <textarea
                value={instruction}
                onChange={(ev) => setInstruction(ev.target.value)}
                placeholder={t("바꾸고 싶은 점. 예: 첫 문장을 내가 겪은 문제로 시작")}
              />
              <div className="toolbar">
                <button
                  className="primary"
                  disabled={cannotGenerate}
                  title={blocked}
                  onClick={async () => {
                    if (await onRedraft(instruction.trim() || undefined)) {
                      setRewriteOpen(false);
                      setInstruction("");
                    }
                  }}
                >
                  {busy ? t("쓰는 중…") : instruction.trim() ? t("이 지침으로 다시 쓰기") : t("같은 문체로 다시 쓰기")}
                </button>
                <button className="ghost" onClick={() => setRewriteOpen(false)}>
                  {t("닫기")}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {dropOpen && (
        <div className="row wrap mt-10">
          <select value={dropReason} onChange={(ev) => setDropReason(ev.target.value as never)}>
            {REASONS.map(([k, l]) => (
              <option key={k} value={k}>
                {t(l)}
              </option>
            ))}
          </select>
          <button
            className="danger"
            disabled={action !== null}
            onClick={async () => {
              setAction("drop");
              setActionError(null);
              try {
                void flushReview();
                await post(`/drafts/${latest.id}/drop`, { reason: dropReason });
                setDropOpen(false);
                notice(t("버렸습니다. 사유가 다음 초안에 반영됩니다."));
              } catch (err) {
                report(`${t("버리지 못했습니다. 사유는 학습에 쓰이니 다시 시도해 주세요.")} ${(err as Error).message}`);
              } finally {
                setAction(null);
              }
            }}
          >
            {action === "drop" ? t("버리는 중…") : t("버리기")}
          </button>
          <button className="ghost" onClick={() => setDropOpen(false)}>
            {t("취소")}
          </button>
        </div>
      )}

      {/* 완성된 글과 복사가 먼저다. 점검과 원자료 대조는 그 아래에 둔다. */}
      {checks.length > 0 && (
        <details className="draft-check" open={unsupported(displayed) ? true : undefined}>
          <summary>
            <span>{t("초안에서 확인할 부분")}</span>
            <LintBadges lint={displayed.lint} />
          </summary>
          <p className="small muted">
            {t("저장된 초안의 자동 점검 결과입니다. 수정 후 저장하면 다시 점검합니다. 통과해도 사실 확인은 필요합니다.")}
          </p>
          <ul className="small">
            {checks.map((item) => (
              <li key={item.rule}>{lintDetail(item)}</li>
            ))}
          </ul>
        </details>
      )}

      {!editing && (
        <DraftNotes
          draft={displayed}
          pending={remark ?? ""}
          onAdd={
            isOld || postDone
              ? undefined
              : (change) => {
                  setRemark((v) => [v?.trim(), change].filter(Boolean).join(" "));
                  remarkInput.current?.focus();
                }
          }
        />
      )}

      {/* 제목 후보 목록(retitle)은 게시할 글이 아니다. 복사만 한다. */}
      {!editing && postDraft && !postDone && postDraft.purpose !== "retitle" && (
        <div className="step-post">
          <div className="row between">
            <b>{copied ? t("복사 완료 · 이제 게시해 보세요") : t("게시하고 링크 남기기")}</b>
            {spec.composeUrl && (
              <a className="btn sm" href={composeHref} target="_blank" rel="noreferrer">
                {t("{channel} 작성 화면 열기", { channel: spec.label })} ↗
              </a>
            )}
          </div>
          <p className="small muted post-caption">{t("채널에 직접 게시한 뒤 링크를 저장하세요.")}</p>
          {channel === "show_hn" && (
            <p className="small">
              {t("Hacker News는 AI가 쓰거나 다듬은 글을 받지 않습니다. 이 초안은 사실을 확인하는 데만 쓰고, 글은 직접 써 주세요.")}
            </p>
          )}
          {spec.linkPlacement === "reply" && (homepage || sourceLink) && (
            <div className="row wrap gap-8 small">
              <span>{t("첫 답글 링크")}</span>
              <a
                href={postDraft.purpose === "introduction" ? homepage || sourceLink : sourceLink || homepage}
                target="_blank"
                rel="noreferrer"
              >
                {postDraft.purpose === "introduction" ? homepage || sourceLink : sourceLink || homepage}
              </a>
              <button
                className="ghost sm"
                onClick={async () => {
                  try {
                    await copyText((postDraft.purpose === "introduction" ? homepage || sourceLink : sourceLink || homepage)!);
                    showToast(t("링크를 복사했습니다."));
                  } catch {
                    setActionError(t("링크를 복사하지 못했습니다."));
                  }
                }}
              >
                {t("답글 링크 복사")}
              </button>
            </div>
          )}
          {targets && (
            <div className="row gap-8 small">
              <span className="muted">{t("링크를 연결할 판")}</span>
              <div className="seg" role="group" aria-label={t("링크를 연결할 판")}>
                {targets.options.map((o) => (
                  <button
                    key={o.id}
                    aria-pressed={o.id === postDraft.id}
                    className={o.id === postDraft.id ? "active" : ""}
                    onClick={() => setLinkTo(o.id)}
                    type="button"
                  >
                    {o.id === latest.id ? t("최신 v{version}", { version: o.version }) : t("복사한 v{version}", { version: o.version })}
                    {mixedPurposes && !isBlog && ` · ${purposeLabel(o.purpose, isBlog)}`}
                  </button>
                ))}
              </div>
            </div>
          )}
          <details className="raw post-help">
            <summary>{t("게시 전 확인할 점")}</summary>
            <p className="small muted">
              {t("자동 점검은 사실 확인을 대신하지 않습니다. 변경 근거와 대조해 경험·수치·변경 내용을 확인하세요.")}
            </p>
            {!isOld && outgoing !== full && (
              <div className="tiny muted mt-6">
                {t(
                  "복사할 때 링크에 채널 표시(utm_source={channel})를 붙여 어느 글에서 왔는지 셀 수 있게 합니다. 설정 → 채널에서 끌 수 있습니다.",
                  { channel },
                )}
              </div>
            )}
            <ol>
              {spec.runbook.filter(fits).map((r, i) => (
                <li key={i}>{t(r)}</li>
              ))}
              {spec.mediaHint && fits(spec.mediaHint) && (
                <li>
                  {t("이미지:")} {t(spec.mediaHint)}
                </li>
              )}
            </ol>
          </details>
          <RecordFold ready={copied}>
            <form
              className="publication-form"
              onSubmit={async (event) => {
                event.preventDefault();
                setAction("publish");
                setActionError(null);
                try {
                  const r = await post<{ id: number }>("/publications", {
                    candidateId: cid,
                    draftId: postDraft.id,
                    channel,
                    lang,
                    url: postLink(url) ?? "",
                    publishedAt: new Date(publishedAt).getTime(),
                    ...(account.trim() ? { account: account.trim() } : {}),
                  });
                  setRecorded({ id: r.id, draftId: postDraft.id, url: postLink(url) ?? "", publishedAt: new Date(publishedAt).getTime() });
                  setShowDraft(false);
                  setUrl("");
                  if (postDraft.id === latest.id) setRemark(null);
                  notice(t("발행 기록에 저장했습니다."));
                } catch (err) {
                  report(`${t("게시 링크를 저장하지 못했습니다.")} ${(err as Error).message}`);
                } finally {
                  setAction(null);
                }
              }}
            >
              <label className="field">
                <span>{t("게시글 링크")}</span>
                <input
                  type="text"
                  inputMode="url"
                  autoCapitalize="none"
                  placeholder="https://…"
                  value={url}
                  aria-invalid={postLink(url) === null || undefined}
                  onChange={(ev) => setUrl(ev.target.value)}
                />
                <small>
                  {postLink(url) === null
                    ? t("웹 주소가 아닙니다. 게시한 글의 주소를 붙여 넣거나 비워 두세요.")
                    : t("링크는 나중에 추가해도 됩니다. 실제 게시한 경우에만 확인해 주세요.")}
                </small>
              </label>
              <label className="field">
                <span>{t("게시한 계정")}</span>
                {/* 서버는 X·Threads 링크에서만 계정을 읽는다. 칸 위에 두어야 옆의 시각 칸과 높이가 맞는다. */}
                <small>
                  {channel === "x" || channel === "threads"
                    ? t("비워 두면 게시 링크에서 읽습니다.")
                    : t("비워 두면 발행 기록에 계정이 남지 않습니다.")}
                </small>
                <input
                  value={account}
                  list={`accounts-${channel}`}
                  placeholder={t("예: @open330dev")}
                  onChange={(ev) => setAccount(ev.target.value)}
                />
                <datalist id={`accounts-${channel}`}>
                  {knownAccounts.map((a) => (
                    <option key={a} value={a} />
                  ))}
                </datalist>
              </label>
              <label className="field">
                <span>{t("실제 게시 시각")}</span>
                <input
                  type="datetime-local"
                  required
                  value={publishedAt}
                  max={localDateTime()}
                  onChange={(ev) => setPublishedAt(ev.target.value)}
                />
              </label>
              <button disabled={action !== null || postLink(url) === null || !publishedAt} type="submit">
                {action === "publish" ? t("저장 중…") : url.trim() ? t("게시 링크 저장") : t("게시했어요 · 링크는 나중에")}
              </button>
            </form>
          </RecordFold>
        </div>
      )}

      {evidence && (
        <DraftEvidenceReview
          title={spec.hasTitle ? (editing ? title : displayed.title) : undefined}
          body={editing ? body : displayed.body}
          lang={lang}
          evidence={evidence}
          editing={editing}
          review={displayed.conditionReview}
          dirty={unsaved}
          busy={action !== null}
          held={conditionHold?.id === displayed.id ? conditionHold : null}
          onConfirm={confirmConditions}
        />
      )}
    </div>
  );
}

/** 게시 기록 칸. 복사하면 저절로 열리고, 저절로 닫히지는 않는다. */
function RecordFold({ ready, children }: { ready: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(ready);
  useEffect(() => {
    if (ready) setOpen(true);
  }, [ready]);
  return (
    <details className="raw post-record" open={open} onToggle={(ev) => setOpen(ev.currentTarget.open)}>
      <summary>{t("이미 게시했나요? 게시글 링크")}</summary>
      {children}
    </details>
  );
}

/** 게시 기록. 잘못 적은 링크는 고치거나 지울 수 있다. */
function PublishedCard({
  publication,
  postName,
  showToast,
  onShowDraft,
  onRemoved,
  onUpdated,
}: {
  publication: PublicationLink;
  postName: string;
  showToast: (m: string) => void;
  onShowDraft?: () => void;
  onRemoved: () => void;
  onUpdated: (updates: { url: string; publishedAt?: number }) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(publication.url);
  const [publishedAt, setPublishedAt] = useState(() => localDateTime(publication.publishedAt));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = useHere();
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      showToast(here.current ? done : `${postName}: ${done}`);
      return true;
    } catch (err) {
      const message = (err as Error).message;
      if (here.current) setError(message);
      else showToast(`${postName}: ${t("저장하지 못했습니다.")} ${message}`);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h2 className="completed-title">{t("게시 기록을 남겼어요")}</h2>
      {error && (
        <div className="inline-notice is-error" role="alert">
          {t("저장하지 못했습니다.")} {error}
        </div>
      )}
      {editing ? (
        <form
          className="publication-form"
          onSubmit={async (ev) => {
            ev.preventDefault();
            const updates = { url: postLink(url) ?? "", publishedAt: new Date(publishedAt).getTime() };
            if (await run(() => patch(`/publications/${publication.id}`, updates), t("링크를 고쳤습니다."))) {
              onUpdated(updates);
              setEditing(false);
            }
          }}
        >
          <label className="field">
            <span>{t("게시글 링크")}</span>
            <input
              type="text"
              inputMode="url"
              autoCapitalize="none"
              value={url}
              aria-invalid={postLink(url) === null || undefined}
              onChange={(ev) => setUrl(ev.target.value)}
            />
            {postLink(url) === null && <small>{t("웹 주소가 아닙니다. 게시한 글의 주소를 붙여 넣거나 비워 두세요.")}</small>}
          </label>
          <label className="field">
            <span>{t("실제 게시 시각")}</span>
            <input
              type="datetime-local"
              required
              value={publishedAt}
              max={localDateTime()}
              onChange={(ev) => setPublishedAt(ev.target.value)}
            />
          </label>
          <div className="toolbar">
            <button className="primary" type="submit" disabled={busy || postLink(url) === null || !publishedAt}>
              {busy ? t("저장 중…") : t("링크 저장")}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setUrl(publication.url);
                setPublishedAt(localDateTime(publication.publishedAt));
                setEditing(false);
              }}
            >
              {t("취소")}
            </button>
          </div>
        </form>
      ) : (
        <p className="small">
          <span className="badge ok">{t("올림")}</span>{" "}
          {publication.url ? (
            <a href={publication.url} target="_blank" rel="noreferrer">
              {publication.url}
            </a>
          ) : (
            <span>{t("게시 확인됨 · 링크 미등록")}</span>
          )}
        </p>
      )}
      <p className="tiny muted">{t("발행 기록에서 게시 후 변화를 확인할 수 있어요.")}</p>
      <div className="toolbar">
        <Link to="/published" className="btn primary">
          {t("발행 기록 보기 →")}
        </Link>
        {!editing && <button onClick={() => setEditing(true)}>{t("링크 고치기")}</button>}
        {onShowDraft && (
          <button className="ghost" onClick={onShowDraft}>
            {t("초안 다시 보기")}
          </button>
        )}
        <button
          className="ghost danger"
          disabled={busy}
          onClick={async () => {
            if (window.confirm(t("이 게시 기록을 지울까요? 게시글 자체는 지워지지 않습니다."))) {
              if (await run(() => del(`/publications/${publication.id}`), t("게시 기록을 지웠습니다."))) onRemoved();
            }
          }}
        >
          {t("기록 지우기")}
        </button>
      </div>
    </div>
  );
}

const purposeLabel = (purpose: Draft["purpose"] | undefined, blog: boolean) =>
  blog && purpose !== "retitle" ? t("블로그 글 소개") : purpose === "introduction" ? t("서비스 소개") : t("변경사항 소개");
