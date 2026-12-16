import { describe, expect, it, vi } from "vitest";
import {
  assertPathOwner,
  generateLessonCheckQuestions,
  getTopicOutline,
  markTopicCompleteById,
  submitLessonCheck,
  validateLessonContent,
  validateOutlineTopics,
} from "../modules/learning/content.service";

vi.mock("../ai/client", () => ({
  generate: vi.fn(),
}));

describe("content.service unit tests", () => {
  it("validates outline topics count (4 to 6)", () => {
    expect(validateOutlineTopics([" A ", "B", "C", "D"])).toEqual(["A", "B", "C", "D"]);
    expect(() => validateOutlineTopics(["Only", "Two"])).toThrow();
    expect(() => validateOutlineTopics(["1", "2", "3", "4", "5", "6", "7"])).toThrow();
  });

  it("validates required lesson content sections", () => {
    const valid = validateLessonContent({
      objectives: "Learn basics",
      explanation: "Clear explanation",
      codeExamples: "const x = 1;",
      practice: "Try changing x",
      summary: "Recap",
    });
    expect(valid.objectives).toBe("Learn basics");
    expect(() => validateLessonContent({ objectives: "Missing fields" })).toThrow();
  });

  it("enforces path ownership (404 when missing, 403 when not owner)", async () => {
    const missingDb = {
      query: vi.fn().mockResolvedValue({ rows: [] }),
    };
    await expect(
      assertPathOwner(missingDb, "student-1", "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({ status: 404 });

    const otherOwnerDb = {
      query: vi.fn().mockResolvedValue({ rows: [{ student_id: "other-student" }] }),
    };
    await expect(
      assertPathOwner(otherOwnerDb, "student-1", "11111111-1111-4111-8111-111111111111"),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("generates 5 lesson check questions and scores pass (>=3) vs fail (<3)", async () => {
    const { generate } = await import("../ai/client");
    vi.mocked(generate).mockResolvedValueOnce({
      success: true,
      data: {
        questions: [
          { questionId: "q1", prompt: "Q1?", options: ["a", "b", "c", "d"], correct_index: 0 },
          { questionId: "q2", prompt: "Q2?", options: ["a", "b", "c", "d"], correct_index: 1 },
          { questionId: "q3", prompt: "Q3?", options: ["a", "b", "c", "d"], correct_index: 2 },
          { questionId: "q4", prompt: "Q4?", options: ["a", "b", "c", "d"], correct_index: 3 },
          { questionId: "q5", prompt: "Q5?", options: ["a", "b", "c", "d"], correct_index: 0 },
        ],
      },
    });

    const ownerDb = {
      query: vi.fn().mockResolvedValue({ rows: [{ student_id: "student-1" }] }),
    };
    const pathId = "11111111-1111-4111-8111-111111111111";

    const { questions, answerKey } = await generateLessonCheckQuestions(
      ownerDb,
      "student-1",
      pathId,
      { skillKey: "ts", topic: "Types", level: 1 },
    );
    expect(questions).toHaveLength(5);

    const failResult = await submitLessonCheck(
      ownerDb,
      "student-1",
      pathId,
      "Types",
      {
        answers: [
          { questionId: "q1", selectedOption: 0 },
          { questionId: "q2", selectedOption: 1 },
          { questionId: "q3", selectedOption: 0 },
        ],
      },
      answerKey,
    );
    expect(failResult.score).toBe(2);
    expect(failResult.passed).toBe(false);
    expect(failResult.topicDone).toBe(false);

    const passResult = await submitLessonCheck(
      ownerDb,
      "student-1",
      pathId,
      "Types",
      {
        answers: [
          { questionId: "q1", selectedOption: 0 },
          { questionId: "q2", selectedOption: 1 },
          { questionId: "q3", selectedOption: 2 },
        ],
      },
      answerKey,
    );
    expect(passResult.score).toBe(3);
    expect(passResult.passed).toBe(true);
    expect(passResult.topicDone).toBe(true);
  });

  it("ignores forged client score and client-supplied answer keys", async () => {
    const { generate } = await import("../ai/client");
    vi.mocked(generate).mockResolvedValueOnce({
      success: true,
      data: {
        questions: [
          { questionId: "q1", prompt: "Q1?", options: ["a", "b", "c", "d"], correct_index: 0 },
          { questionId: "q2", prompt: "Q2?", options: ["a", "b", "c", "d"], correct_index: 1 },
          { questionId: "q3", prompt: "Q3?", options: ["a", "b", "c", "d"], correct_index: 2 },
          { questionId: "q4", prompt: "Q4?", options: ["a", "b", "c", "d"], correct_index: 3 },
          { questionId: "q5", prompt: "Q5?", options: ["a", "b", "c", "d"], correct_index: 0 },
        ],
      },
    });

    const ownerDb = {
      query: vi.fn().mockResolvedValue({ rows: [{ student_id: "student-1" }] }),
    };
    const pathId = "11111111-1111-4111-8111-111111111111";

    const { answerKey } = await generateLessonCheckQuestions(
      ownerDb,
      "student-1",
      pathId,
      { skillKey: "ts", topic: "Types", level: 1 },
    );

    const forgedResult = await submitLessonCheck(
      ownerDb,
      "student-1",
      pathId,
      "Types",
      {
        score: 5,
        answers: [{ questionId: "q1", selectedOption: 3 }],
        questions: [
          { questionId: "q1", prompt: "Q1?", options: ["a", "b", "c", "d"], correctOption: 3 },
        ],
      },
      answerKey,
    );

    expect(forgedResult.score).toBe(0);
    expect(forgedResult.passed).toBe(false);
    expect(forgedResult.topicDone).toBe(false);
  });

  it("marks topic complete by progressId for owner", async () => {
    const db = {
      query: vi
        .fn()
        .mockResolvedValueOnce({
          rows: [
            {
              progress_id: "22222222-2222-4222-8222-222222222222",
              path_id: "11111111-1111-4111-8111-111111111111",
              topic: "Closures",
              student_id: "student-1",
            },
          ],
        })
        .mockResolvedValueOnce({ rows: [] }),
    };

    const res = await markTopicCompleteById(
      db,
      "student-1",
      "22222222-2222-4222-8222-222222222222",
    );
    expect(res).toEqual({
      progressId: "22222222-2222-4222-8222-222222222222",
      pathId: "11111111-1111-4111-8111-111111111111",
      topic: "Closures",
      done: true,
    });
  });

  it("rejects unsafe commands and unapproved external links in lesson content", () => {
    const baseLesson = {
      objectives: "Understand safe shell commands",
      explanation: "Review command safety before running in terminal.",
      codeExamples: "console.log('safe example');",
      practice: "Run a safe command",
      summary: "Always inspect commands and links.",
    };

    expect(() =>
      validateLessonContent({
        ...baseLesson,
        codeExamples: "rm -rf /",
      }),
    ).toThrow(/unsafe command/i);

    expect(() =>
      validateLessonContent({
        ...baseLesson,
        explanation: "See https://evil-example.com/guide for details.",
      }),
    ).toThrow(/unapproved external link/i);
  });

  it("retries once when outline topic count is outside 4 to 6 and throws 'Try again in a moment' if retry also fails", async () => {
    const { generate } = await import("../ai/client");
    const pathId = "11111111-1111-4111-8111-111111111111";

    vi.mocked(generate)
      .mockResolvedValueOnce({ success: true, data: { topics: ["Only One", "Two"] } })
      .mockResolvedValueOnce({ success: true, data: { topics: ["Topic 1", "Topic 2", "Topic 3", "Topic 4"] } });

    const dbSuccess = {
      query: vi
        .fn()
        .mockResolvedValueOnce({ rows: [{ student_id: "student-1" }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [
            {
              outline_id: "33333333-3333-4333-8333-333333333333",
              skill_key: "ts",
              verified_level: 1,
              topics: ["Topic 1", "Topic 2", "Topic 3", "Topic 4"],
              prompt_version: "v1",
            },
          ],
        }),
    };

    const outline = await getTopicOutline(dbSuccess, "student-1", pathId, "ts", 1);
    expect(outline.topics).toEqual(["Topic 1", "Topic 2", "Topic 3", "Topic 4"]);

    vi.mocked(generate)
      .mockResolvedValueOnce({ success: true, data: { topics: ["Too Few"] } })
      .mockResolvedValueOnce({ success: true, data: { topics: ["1", "2", "3", "4", "5", "6", "7"] } });

    const dbFail = {
      query: vi
        .fn()
        .mockResolvedValueOnce({ rows: [{ student_id: "student-1" }] })
        .mockResolvedValueOnce({ rows: [] }),
    };

    await expect(getTopicOutline(dbFail, "student-1", pathId, "ts", 1)).rejects.toMatchObject({
      status: 503,
      message: "Try again in a moment",
    });
  });
});