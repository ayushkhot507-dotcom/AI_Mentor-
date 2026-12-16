export type QuizMode = "initial" | "retest" | "lesson_check";

export const PASS = { initial: 6, retest: 3, lesson_check: 3 } as const;

export interface Outcome {
  passed: boolean;
  verifiedLevel: number | null;
  retestLevel: number | null;
}

/** Counts correct answers server-side. A forged score from the browser is ignored (DT-08). */
export function scoreAnswers(
  correct: Record<string, number>,
  answers: Array<{ questionId: string; selectedOption: number }>,
): number {
  let score = 0;
  for (const answer of answers) {
    if (correct[answer.questionId] === answer.selectedOption) score += 1;
  }
  return score;
}

/** FR-A10 / FR-A11: pass keeps the level, a fail drops one level, level 0 stops. */
export function decideOutcome(mode: QuizMode, quizLevel: number | null, score: number): Outcome {
  const passed = score >= PASS[mode];
  if (quizLevel === null) return { passed, verifiedLevel: null, retestLevel: null };
  if (passed) return { passed, verifiedLevel: quizLevel, retestLevel: null };
  if (mode === "lesson_check") return { passed, verifiedLevel: null, retestLevel: null };
  if (quizLevel > 1) return { passed, verifiedLevel: null, retestLevel: quizLevel - 1 };
  return { passed, verifiedLevel: 0, retestLevel: null };
}