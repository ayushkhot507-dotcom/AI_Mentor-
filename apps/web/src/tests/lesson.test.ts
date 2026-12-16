import { describe, expect, it } from "vitest";
import { ApiClientError } from "../api/client";
import {
  CHECK_STEP, LESSON_PARTS, answeredCount, clampStep, describeLessonError, isCompleteLesson,
  isNotImplemented, isValidCheck, lessonProgress, lessonQuery, normalizeOutcome, resultFeedback, toSubmission,
} from "../lib/lesson";
import { previewCheck, previewLesson, previewScore } from "../lib/lessonPreview";

describe("lesson structure", () => {
  it("has the five parts in the required order, then the check", () => {
    expect(LESSON_PARTS.map((p) => p.key)).toEqual(["objectives", "explanation", "codeExamples", "practice", "summary"]);
    expect(CHECK_STEP).toBe(5);
  });
  it("clamps navigation to the available steps", () => {
    expect(clampStep(-3)).toBe(0);
    expect(clampStep(99)).toBe(5);
    expect(clampStep(Number.NaN)).toBe(0);
  });
  it("reports progress from the step reached and 100 once the check is passed", () => {
    expect(lessonProgress(0, false)).toBe(0);
    expect(lessonProgress(3, false)).toBe(50);
    expect(lessonProgress(5, false)).toBe(83);
    expect(lessonProgress(5, true)).toBe(100);
  });
  it("rejects a lesson that lacks one of its five parts", () => {
    const { content } = previewLesson("x");
    expect(isCompleteLesson(content)).toBe(true);
    expect(isCompleteLesson({ ...content, practice: "  " })).toBe(false);
    expect(isCompleteLesson(undefined)).toBe(false);
  });
});

describe("knowledge check", () => {
  it("only accepts a delivery of exactly five questions", () => {
    const check = previewCheck();
    expect(isValidCheck(check)).toBe(true);
    expect(isValidCheck({ ...check, questions: check.questions.slice(0, 4) })).toBe(false);
    expect(isValidCheck(null)).toBe(false);
  });
  it("counts answers and builds the submission from the delivered questions only", () => {
    const check = previewCheck();
    const answers = { [check.questions[0].questionId]: 0, [check.questions[1].questionId]: 2, stray: 1 };
    expect(answeredCount(answers, check)).toBe(2);
    expect(toSubmission(answers, check)).toEqual([
      { questionId: check.questions[0].questionId, selectedOption: 0 },
      { questionId: check.questions[1].questionId, selectedOption: 2 },
    ]);
  });
  it("scores the preview check on the module's own key and passes at three", () => {
    const check = previewCheck();
    const pick = (opts: number[]) => check.questions.map((q, i) => ({ questionId: q.questionId, selectedOption: opts[i] }));
    expect(previewScore(check.quizId!, pick([1, 2, 0, 1, 2]))).toEqual({ score: 5, questionCount: 5, passed: true });
    expect(previewScore(check.quizId!, pick([1, 2, 0, 0, 0])).passed).toBe(true);
    expect(previewScore(check.quizId!, pick([0, 0, 1, 0, 0])).passed).toBe(false);
  });
  it("gives pass and retry feedback", () => {
    expect(resultFeedback({ score: 5, questionCount: 5, passed: true }).title).toBe("Perfect score");
    expect(resultFeedback({ score: 3, questionCount: 5, passed: true }).tone).toBe("pass");
    expect(resultFeedback({ score: 1, questionCount: 5, passed: false }).tone).toBe("retry");
  });
});

describe("error handling", () => {
  it("shows the mandated copy for 503 and other retryable failures", () => {
    for (const status of [503, 502, 500, 0]) {
      expect(describeLessonError(new ApiClientError(status, "X", "boom"))).toEqual({ message: "Try again in a moment", retryable: true });
    }
  });
  it("tells the learner how long to wait after a 429", () => {
    const wait = describeLessonError(new ApiClientError(429, "TOO_MANY_REQUESTS", "limit", [{ retryAfterSeconds: 125 }]));
    expect(wait.retryAfterSeconds).toBe(125);
    expect(wait.message).toContain("3 minutes");
    expect(describeLessonError(new ApiClientError(429, "TOO_MANY_REQUESTS", "limit", [{ retryAfterSeconds: 40 }])).message).toContain("40 seconds");
    expect(describeLessonError(new ApiClientError(429, "TOO_MANY_REQUESTS", "limit")).message).toContain("a few minutes");
  });
  it("does not offer retry for client errors, and treats 501 as not implemented", () => {
    expect(describeLessonError(new ApiClientError(404, "NOT_FOUND", "gone"))).toEqual({ message: "gone", retryable: false });
    expect(describeLessonError(new ApiClientError(401, "UNAUTHORIZED", "x")).retryable).toBe(false);
    expect(isNotImplemented(new ApiClientError(501, "NOT_IMPLEMENTED", "x"))).toBe(true);
    expect(isNotImplemented(new ApiClientError(503, "X", "x"))).toBe(false);
  });
});

describe("API shape tolerance", () => {
  it("builds the skill, topic and level query the lesson routes read", () => {
    expect(lessonQuery("http_basics", "Requests & Responses", 2)).toBe("?skillKey=http_basics&topic=Requests+%26+Responses&level=2");
    expect(lessonQuery("x", undefined, undefined)).toBe("?skillKey=x&level=1");
    expect(lessonQuery("x", "t", 9)).toContain("level=1");
  });
  it("reads both outcome shapes and rejects malformed ones", () => {
    expect(normalizeOutcome({ score: 4, questionCount: 5, passed: true })).toEqual({ score: 4, questionCount: 5, passed: true });
    expect(normalizeOutcome({ score: 2, total: 5, passed: false, topicDone: false })).toEqual({ score: 2, questionCount: 5, passed: false });
    expect(() => normalizeOutcome({ score: "x" })).toThrow();
  });
  it("accepts a check delivered without a quizId", () => {
    const check = { questions: previewCheck().questions };
    expect(isValidCheck(check)).toBe(true);
  });
});
