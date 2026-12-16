
import { describe, expect, it, vi } from "vitest";

vi.mock("../db/pool", () => ({
  query: vi.fn(async (sql: string) => {
    const normalized = sql
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

    // Quiz ownership query
    if (
      normalized.includes("from quiz_results") &&
      normalized.includes("where quiz_id")
    ) {
      return [
        {
          quiz_id: "quiz1",
          student_id: "user1",
          skill_id: "skill1",
          score: 0,
          verified_level: null,
          quiz_mode: "initial",
          quiz_level: 2,
          submitted_at: null,
          path_id: null,
          topic: null,
        },
      ];
    }

    // Quiz answer key
    if (normalized.includes("from quiz_questions")) {
      return [
        {
          question_id: "q1",
          correct_option: 0,
          explanation: "",
        },
      ];
    }

    // Simulate another request claiming the quiz first
    if (normalized.startsWith("update quiz_results")) {
      return [];
    }

    return [];
  }),

  withTransaction: async (
    callback: (client: unknown) => Promise<unknown>,
  ) => callback({}),
}));

import { submitQuiz } from "../modules/quiz/quiz.service";

describe("quiz submission", () => {
  it("rejects a quiz already submitted by another request", async () => {
    await expect(
      submitQuiz("user1", "quiz1", [
        {
          questionId: "q1",
          selectedOption: 0,
        },
      ]),
    ).rejects.toThrow("already been submitted");
  });
});
