import { describe, expect, it } from "vitest";
import { decideOutcome, PASS, scoreAnswers } from "../modules/quiz/quiz.logic";

describe("quiz scoring and levels (FR-A10, FR-A11)", () => {
  it("6 of 10 passes and keeps the claimed level", () => {
    expect(decideOutcome("initial", 2, 6)).toEqual({ passed: true, verifiedLevel: 2, retestLevel: null });
  });

  it("5 of 10 triggers a re-test one level lower", () => {
    expect(decideOutcome("initial", 2, 5)).toEqual({ passed: false, verifiedLevel: null, retestLevel: 1 });
  });

  it("3 of 5 passes the re-test and that level becomes verified", () => {
    expect(decideOutcome("retest", 1, 3)).toEqual({ passed: true, verifiedLevel: 1, retestLevel: null });
  });

  it("2 of 5 fails the re-test and goes one level lower", () => {
    expect(decideOutcome("retest", 2, 2)).toEqual({ passed: false, verifiedLevel: null, retestLevel: 1 });
  });

  it("three failed rounds ends at level 0", () => {
    const round1 = decideOutcome("initial", 3, 4);
    expect(round1.retestLevel).toBe(2);
    const round2 = decideOutcome("retest", round1.retestLevel!, 1);
    expect(round2.retestLevel).toBe(1);
    const round3 = decideOutcome("retest", round2.retestLevel!, 0);
    expect(round3).toEqual({ passed: false, verifiedLevel: 0, retestLevel: null });
  });

  it("a failed lesson check does not change any verified level", () => {
    expect(decideOutcome("lesson_check", 2, 2)).toEqual({ passed: false, verifiedLevel: null, retestLevel: null });
  });

  it("pass marks are 6, 3 and 3", () => {
    expect(PASS).toEqual({ initial: 6, retest: 3, lesson_check: 3 });
  });
});

describe("server-side scoring (DT-08)", () => {
  const correct = { q1: 0, q2: 1, q3: 2 };

  it("counts only the correct options", () => {
    const answers = [
      { questionId: "q1", selectedOption: 0 },
      { questionId: "q2", selectedOption: 3 },
      { questionId: "q3", selectedOption: 2 },
    ];
    expect(scoreAnswers(correct, answers)).toBe(2);
  });

  it("ignores a score or level forged by the browser", () => {
    const forged = [
      { questionId: "q1", selectedOption: 3, score: 10, verifiedLevel: 3 },
      { questionId: "q2", selectedOption: 3 },
    ] as Array<{ questionId: string; selectedOption: number }>;
    expect(scoreAnswers(correct, forged)).toBe(0);
  });
});