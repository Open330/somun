import { and, eq } from "drizzle-orm";
import { readmeBased } from "../core/condition-review.js";
import { framingText, FACTS_SCHEMA, FACTS_SYSTEM, factsPrompt, introFactsHash, introFactsSource, verifyFacts, type IntroFacts } from "../core/intro-facts.js";
import { blogHost } from "../shared/blog.js";
import { disputedFor } from "./learning.js";
import { storyEvidence } from "./pipeline.js";
import { allowedStory, STORY_SCHEMA, STORY_SYSTEM, storyHash, storyPrompt, storySource, sameLanguage, storyTopics, UNNAMED_CHANGE, verifyStory, type Story } from "../core/story.js";
import type { RetellInput } from "../core/retell.js";
import { draftLintFacts } from "../core/lint.js";
import { draftPurposeOf, instructionOf } from "../core/prompts.js";
import { schema } from "../infra/db/index.js";
import type { LlmResult } from "../infra/llm/providers.js";
import type { Evidence, Job } from "../shared/types.js";
import type { AppContext } from "./context.js";
import { emit } from "./context.js";
import { getProfile } from "./profiles.js";

type Call = (user: string, schemaJson?: string, system?: string) => Promise<LlmResult>;

/** 사실 힌트를 붙이는가: 서버에서 도는 X·Threads 첫 소개, 편집 지시 없음, README 근거 있음. */
export function introFactsEligible(ctx: AppContext, ownerId: string, job: Job): boolean {
  if (ctx.env.introPipeline === false || job.kind !== "draft" || !["x", "threads"].includes(job.channel ?? "") || job.sourceExcerpt) return false;
  if (draftPurposeOf(null, job.user) !== "introduction" || instructionOf(job.user, job)?.trim()) return false;
  const row = ctx.db.select({ evidence: schema.candidates.evidence }).from(schema.candidates).where(and(eq(schema.candidates.id, job.candidateId), eq(schema.candidates.ownerId, ownerId))).get();
  return Boolean(row && readmeBased(row.evidence as Evidence));
}


/**
 * 첫 소개 생성에 덧붙일 사실 힌트. 원문에서 사실을 뽑아(인용 문자열 검증) 필수 전제어·핵심 동작·문제 인용을 원래 소개 프롬프트에 붙인다.
 * 사실 추출은 한 번만 하고 같은 원문의 한국어·영어 초안이 공유한다(글감 근거에 저장).
 * 후보 여러 개 + 쌍 비교 구조는 고정 측정에서 오히려 나빴다(3회 평균 3.3/10 대 기준선 5.0/10, flash-lite 쌍 비교 정확도 55%).
 * 그래서 문장은 기존 생성·보정·비평 경로가 쓰고, 여기서는 그 경로가 놓치던 전제어(고정 점검표 C3)와 사실 관계만 보탠다.
 */
export async function introFactsHint(ctx: AppContext, ownerId: string, job: Job, call: Call): Promise<string> {
  const row = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.id, job.candidateId), eq(schema.candidates.ownerId, ownerId))).get();
  if (!row) return "";
  const ev = row.evidence as Evidence;
  const profile = getProfile(ctx, ownerId, row.repo)?.profile;
  const name = draftLintFacts({ title: row.title, type: row.type, evidence: ev }, profile, "introduction").publicName ?? row.repo.split("/").at(-1)!;
  const source = introFactsSource(ev);
  const hash = introFactsHash(name, ev);
  let facts: IntroFacts | undefined = ev.introFacts?.hash === hash ? ev.introFacts.facts : undefined;
  const cached = Boolean(facts);
  if (!facts) {
    const r = await call(factsPrompt(name, source), JSON.stringify(FACTS_SCHEMA), FACTS_SYSTEM);
    facts = verifyFacts(r.json, source, framingText({ description: ev.description, homepage: ev.homepageSource?.status === "ok" ? ev.homepageSource.text : undefined, readme: ev.readmeForChecks || ev.readmeExcerpt }));
    const fresh = ctx.db.select({ evidence: schema.candidates.evidence }).from(schema.candidates).where(eq(schema.candidates.id, row.id)).get();
    ctx.db.update(schema.candidates).set({ evidence: { ...(fresh?.evidence as Evidence), introFacts: { hash, facts } } as Record<string, unknown> }).where(eq(schema.candidates.id, row.id)).run();
    emit(ctx, ownerId, { resource: "candidates", id: row.id });
  }
  ctx.log.info({ jobId: job.id, prerequisites: facts.prerequisites.map((p) => p.term), actions: facts.actions.length, cached }, "introduction facts");
  return [
    facts.prerequisites.length ? `## Required words\nName where the product works using these words from the source: ${facts.prerequisites.map((p) => p.term).join(", ")}. Say it as the place it works, not as an installation requirement.` : "",
    facts.actions[0] ? `## Core (must be conveyed in full)\n"${facts.actions[0].quote}"` : "",
    facts.problem ? `## Problem as the source states it (if you use it, keep every place and relation as written; do not merge separate places into one)\n"${facts.problem.quote}"` : "",
    "## Source priority\nIf the repository description and the README or homepage disagree, follow the README and homepage; the description may be outdated.",
  ].filter(Boolean).map((block) => `\n\n${block}`).join("");
}

/** 이야기를 붙이는가: 서버에서 도는 제품 첫 소개, 편집 지시 없음. 승인 문장이 글 전부인 X·Threads와 블로그 글은 뺀다. */
export function storyEligible(ctx: AppContext, ownerId: string, job: Job): boolean {
  if (ctx.env.introPipeline === false || job.kind !== "draft" || job.sourceExcerpt) return false;
  if (draftPurposeOf(null, job.user) !== "introduction" || instructionOf(job.user, job)?.trim()) return false;
  if (job.approvedLine && ["x", "threads"].includes(job.channel ?? "")) return false;
  const row = ctx.db.select({ repo: schema.candidates.repo, evidence: schema.candidates.evidence }).from(schema.candidates).where(and(eq(schema.candidates.id, job.candidateId), eq(schema.candidates.ownerId, ownerId))).get();
  return Boolean(row && blogHost(row.repo) === undefined && readmeBased(row.evidence as Evidence));
}

/** 계기·배운 점·잰 값의 원문 인용. 같은 원문이면 채널과 언어가 달라도 한 번만 찾는다(글감 근거에 저장). */
export async function introStory(ctx: AppContext, ownerId: string, job: Job, call: Call): Promise<Story> {
  const row = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.id, job.candidateId), eq(schema.candidates.ownerId, ownerId))).get();
  if (!row) return {};
  const ev = storyEvidence(ctx, ownerId, row);
  const hash = storyHash(ev);
  const profile = getProfile(ctx, ownerId, row.repo)?.profile;
  // 금지 목록은 원문과 따로 바뀌므로 저장한 이야기에도 매번 적용한다.
  const terms = [...(profile?.unreleased ?? []), ...(profile?.avoid ?? [])];
  const allowed = (story: Story) => {
    const disputed = disputedFor(ctx, ownerId, row.repo), kept = allowedStory(story, { terms, disputed }), topics = storyTopics(kept, ev);
    // 제목이 공개하지 않은 기능이거나 작성자가 틀렸다고 표시한 변경이면 거기서 온 이야기도 쓰지 않는다.
    // 제목과 틀림 표시의 언어가 다르면 비교할 수 없다. 인용은 위에서 따로 걸렀으므로 제목만으로 이야기를 버리지 않는다.
    const named = Object.fromEntries(Object.entries(topics).filter(([, title]) => title !== UNNAMED_CHANGE));
    const shown = Object.fromEntries(Object.entries(named).filter(([, title]) => "origin" in allowedStory({ origin: title }, { terms, disputed: disputed.filter((d) => sameLanguage(title, d)) })));
    return Object.fromEntries(Object.entries(kept).filter(([kind]) => !(kind in named) || kind in shown)) as Story;
  };
  if (ev.story?.hash === hash) return allowed(ev.story.story);
  const source = storySource(ev);
  const r = await call(storyPrompt(row.repo.split("/").at(-1)!, source), JSON.stringify(STORY_SCHEMA), STORY_SYSTEM);
  const story = verifyStory(r.json, source, ev.description);
  const fresh = ctx.db.select({ evidence: schema.candidates.evidence }).from(schema.candidates).where(eq(schema.candidates.id, row.id)).get();
  ctx.db.update(schema.candidates).set({ evidence: { ...(fresh?.evidence as Evidence), story: { hash, story } } as Record<string, unknown> }).where(eq(schema.candidates.id, row.id)).run();
  emit(ctx, ownerId, { resource: "candidates", id: row.id });
  ctx.log.info({ jobId: job.id, found: Object.keys(story) }, "introduction story");
  return allowed(story);
}

/** 다시 쓰기에 넘길 자료: 제품 이름, 저장소 설명과 README, 이야기가 나온 변경의 제목, 쓰면 안 되는 내용(원래 초안 요청과 같은 목록). */
export function retellMaterial(ctx: AppContext, ownerId: string, job: Job, story: Story): Pick<RetellInput, "name" | "about" | "topics" | "never" | "notYet" | "required"> | undefined {
  const row = ctx.db.select().from(schema.candidates).where(and(eq(schema.candidates.id, job.candidateId), eq(schema.candidates.ownerId, ownerId))).get();
  if (!row) return undefined;
  const ev = storyEvidence(ctx, ownerId, row), profile = getProfile(ctx, ownerId, row.repo)?.profile;
  const facts = draftLintFacts({ title: row.title, type: row.type, evidence: ev }, profile, "introduction");
  return {
    name: facts.publicName ?? row.repo.split("/").at(-1)!, required: facts.prerequisites, topics: storyTopics(story, ev),
    about: [ev.description ? `Description: ${ev.description}` : "", `README:\n${(ev.readmeForChecks || ev.readmeExcerpt || "").slice(0, 8000)}`].filter(Boolean).join("\n\n"),
    never: [...(profile?.unreleased ?? []), ...(profile?.avoid ?? []), ...disputedFor(ctx, ownerId, row.repo)],
    // README의 절 제목 그대로라 제품 이름이 든 큰 제목("# mealbox (alpha)")도 있다. 말하지 말라는 목록에 넣으면 제품 소개를 쓸 수 없다.
    notYet: ev.experimental,
  };
}
