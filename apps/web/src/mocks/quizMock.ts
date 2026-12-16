
/**
 * Mock quiz data for building the page before the quiz endpoints merge.
 * Open /quiz/demo to use it. The mock holds no answer key: the browser never does (DT-08),
 * so the outcome below is fixed and ignores what you pick.
 */
export const MOCK_QUIZ_ID = "demo";

export const mockDelivery = {
  quizId: MOCK_QUIZ_ID,
  skillKey: "python_basics",
  mode: "initial" as const,
  level: 2,
  questionCount: 10,
  questions: Array.from({ length: 10 }, (_, i) => ({
    questionId: `q${i + 1}`,
    prompt: `Sample question ${i + 1}: which option is correct?`,
    options: ["Option A", "Option B", "Option C", "Option D"],
  })),
};

export const mockOutcome = {
  score: 7,
  questionCount: 10,
  passed: true,
  verifiedLevel: 2,
  retestLevel: null,
};
