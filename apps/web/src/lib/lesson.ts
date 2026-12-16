import type { Lesson } from "@ai-mentor/shared";
import { ApiClientError } from "../api/client";

/** The five lesson parts, in the order the content contract requires (FR-C lesson content). */
export const LESSON_PARTS = [
  { key: "objectives", label: "Learning objectives", short: "Objectives" },
  { key: "explanation", label: "Explanation", short: "Explanation" },
  { key: "codeExamples", label: "Code examples", short: "Examples" },
  { key: "practice", label: "Practice", short: "Practice" },
  { key: "summary", label: "Key takeaways", short: "Takeaways" },
] as const;

export type LessonPartKey = (typeof LESSON_PARTS)[number]["key"];

/** Steps 0-4 are the lesson parts; step 5 is the knowledge check. */
export const CHECK_STEP = LESSON_PARTS.length;
export const LAST_STEP = CHECK_STEP;
export const CHECK_QUESTION_COUNT = 5;

export interface CheckQuestion { questionId: string; prompt: string; options: string[] }
/** quizId is present when the server stores the check as a quiz; absent when it scores through the lesson route. */
export interface CheckDelivery { quizId?: string; questions: CheckQuestion[] }
export interface CheckOutcome { score: number; questionCount: number; passed: boolean }
export type LessonContent = Lesson["content"];

/** Query string the lesson and check routes read: skill, topic and level (0-3). */
export function lessonQuery(skillKey: string, topic: string | undefined, level: number | undefined): string {
  const params = new URLSearchParams({ skillKey });
  if (topic) params.set("topic", topic);
  const safeLevel = Number.isInteger(level) && level! >= 0 && level! <= 3 ? level! : 1;
  params.set("level", String(safeLevel));
  return `?${params.toString()}`;
}

/** Accepts both outcome shapes the API may return (questionCount or total). */
export function normalizeOutcome(raw: unknown): CheckOutcome {
  const r = (raw ?? {}) as { score?: unknown; questionCount?: unknown; total?: unknown; passed?: unknown };
  const score = Number(r.score);
  const count = Number(r.questionCount ?? r.total ?? CHECK_QUESTION_COUNT);
  if (!Number.isFinite(score) || !Number.isFinite(count) || typeof r.passed !== "boolean") {
    throw new Error("We couldn't read your result. Please try again.");
  }
  return { score, questionCount: count, passed: r.passed };
}

export function clampStep(step: number): number {
  if (!Number.isFinite(step)) return 0;
  return Math.min(LAST_STEP, Math.max(0, Math.trunc(step)));
}

/** Whole-number percentage of the six steps the learner has reached (1 of 6 on arrival). */
export function lessonProgress(step: number, checkPassed: boolean): number {
  if (checkPassed) return 100;
  return Math.floor((clampStep(step) / (LAST_STEP + 1)) * 100);
}

export function isCompleteLesson(content: Partial<LessonContent> | undefined): content is LessonContent {
  return !!content && LESSON_PARTS.every(({ key }) => typeof content[key] === "string" && content[key]!.trim().length > 0);
}

/** Only complete five-question checks are shown; anything else is treated as a failed generation. */
export function isValidCheck(check: CheckDelivery | undefined | null): check is CheckDelivery {
  return !!check && check.questions?.length === CHECK_QUESTION_COUNT
    && check.questions.every((q) => q.options.length >= 2);
}

export function answeredCount(answers: Record<string, number>, check: CheckDelivery): number {
  return check.questions.filter((q) => Number.isInteger(answers[q.questionId])).length;
}

export function toSubmission(answers: Record<string, number>, check: CheckDelivery) {
  return check.questions
    .filter((q) => Number.isInteger(answers[q.questionId]))
    .map((q) => ({ questionId: q.questionId, selectedOption: answers[q.questionId] }));
}

export interface FriendlyError {
  message: string;
  /** True when trying the same request again can succeed (503, 5xx, network, 429 after waiting). */
  retryable: boolean;
  /** Seconds to wait before retrying; set only for 429. */
  retryAfterSeconds?: number;
}

function retryAfterFrom(details: unknown[]): number | undefined {
  for (const detail of details) {
    const value = (detail as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.ceil(value);
  }
  return undefined;
}

export function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** Maps any thrown value to the copy the lesson page shows (503 and 429 wording is mandated). */
export function describeLessonError(error: unknown, fallback = "Something went wrong. Please try again."): FriendlyError {
  if (error instanceof ApiClientError) {
    if (error.status === 429) {
      const wait = retryAfterFrom(error.details);
      return {
        message: wait
          ? `You've reached the AI request limit. Please wait ${formatWait(wait)} before trying again. Your progress is saved.`
          : "You've reached the AI request limit. Please wait a few minutes before trying again. Your progress is saved.",
        retryable: true,
        retryAfterSeconds: wait,
      };
    }
    if (error.status === 503 || error.status === 0 || (error.status >= 500 && error.status !== 501)) {
      return { message: "Try again in a moment", retryable: true };
    }
    if (error.status === 401) return { message: "Your session has ended. Sign in again to continue.", retryable: false };
    if (error.status === 422) return { message: "We couldn't build this part just now. Try again in a moment.", retryable: true };
    return { message: error.message || fallback, retryable: false };
  }
  return { message: error instanceof Error && error.message ? error.message : fallback, retryable: false };
}

/** 501 means the endpoint is scaffolded but not merged yet; the page then shows preview content. */
export function isNotImplemented(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 501;
}

export function resultFeedback(outcome: CheckOutcome): { title: string; body: string; tone: "pass" | "retry" } {
  const { score, questionCount, passed } = outcome;
  if (passed) {
    return {
      tone: "pass",
      title: score === questionCount ? "Perfect score" : "Check passed",
      body: `You answered ${score} of ${questionCount} correctly. Nice work on this topic.`,
    };
  }
  return {
    tone: "retry",
    title: "Not quite there yet",
    body: `You answered ${score} of ${questionCount} correctly. Review the lesson, then retake the check when you're ready.`,
  };
}
