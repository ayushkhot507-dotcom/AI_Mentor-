import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { apiFetch } from "../api/client";
import { AsyncState } from "../components/AsyncState";
import { ArrowRight, Check, Shield } from "../components/Icons";
import { friendlyError } from "../lib/friendlyError";
import { MOCK_QUIZ_ID, mockDelivery, mockOutcome } from "../mocks/quizMock";

interface Question { questionId: string; prompt: string; options: string[] }
interface Delivery {
  quizId: string;
  skillKey: string;
  mode: "initial" | "retest" | "lesson_check";
  level: number | null;
  questionCount: number;
  questions: Question[];
}
interface Outcome {
  score: number;
  questionCount: number;
  passed: boolean;
  verifiedLevel: number | null;
  retestLevel: number | null;
}

/** One question at a time; answer keys are never sent to the browser (FR-A09, DT-08). */
export function QuizPage() {
  const { quizId } = useParams();
  const navigate = useNavigate();
  const useMock = quizId === MOCK_QUIZ_ID; // open /quiz/demo until the quiz endpoints merge
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [current, setCurrent] = useState(0);
  const [submitError, setSubmitError] = useState("");
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["quiz", quizId],
    queryFn: () => (useMock ? Promise.resolve<Delivery>(mockDelivery) : apiFetch<Delivery>(`/quiz/${quizId}`)),
  });

  const submit = useMutation({
    mutationFn: () => {
      setSubmitError("");
      if (useMock) return Promise.resolve<Outcome>(mockOutcome);
      return apiFetch<Outcome>(`/quiz/${quizId}/submit`, {
        method: "POST",
        body: JSON.stringify({ answers: Object.entries(answers).map(([questionId, selectedOption]) => ({ questionId, selectedOption })) }),
      });
    },
    onError: (cause) => setSubmitError(friendlyError(cause, "We couldn't score that. Try again.")),
  });

  const retest = useMutation({
    mutationFn: (level: number) => {
      setSubmitError("");
      return apiFetch<Delivery>("/quiz/generate", {
        method: "POST",
        body: JSON.stringify({ skillKey: data!.skillKey, level: Math.max(1, level), mode: "retest" }),
      });
    },
    onSuccess: (quiz) => {
      setAnswers({});
      setCurrent(0);
      submit.reset();
      navigate(`/quiz/${quiz.quizId}`);
    },
    onError: (cause) => setSubmitError(friendlyError(cause, "We couldn't start a re-test.")),
  });

  const outcome = submit.data;
  const answered = Object.keys(answers).length;
  const total = data?.questionCount ?? 0;
  const question = data?.questions[current];
  const isLast = data ? current === data.questions.length - 1 : false;

  return (
    <div className="page quiz-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Skill check</p>
          <h1>{outcome ? (outcome.passed ? "Level confirmed." : "Let's find your starting point.") : "Prove it, don't just claim it."}</h1>
          <p className="page-lead">
            {outcome
              ? "Only a quiz changes a verified level. Nothing you've saved is lost."
              : `Six of ten correct keeps the level. ${data?.mode === "retest" ? "Three of five passes a re-test." : "A lower score simply finds a better starting point."}`}
          </p>
        </div>
        <span className="pill pill--accent"><Shield size={16} /> Answers stay on the server</span>
      </header>

      <section className="surface quiz-surface">
        <AsyncState loading={isPending} error={error} onRetry={() => void refetch()}>
          {data && question && !outcome && (
            <>
              <div className="surface__head">
                <p className="surface__label">{data.mode === "retest" ? "Re-test" : "Skill quiz"} · {data.skillKey.replaceAll("_", " ")}</p>
                <span className="pill">Question {current + 1} of {total} · {answered} answered</span>
              </div>
              {submitError && <p className="form-error" role="alert">{submitError}</p>}
              <fieldset key={question.questionId} className="quiz-step">
                <legend><span>{current + 1}</span> {question.prompt}</legend>
                <div className="option-grid">
                  {question.options.map((option, optionIndex) => (
                    <label key={`${question.questionId}-${optionIndex}`} className={answers[question.questionId] === optionIndex ? "is-selected" : ""}>
                      <input type="radio" name={question.questionId} checked={answers[question.questionId] === optionIndex}
                        onChange={() => setAnswers((existing) => ({ ...existing, [question.questionId]: optionIndex }))} />
                      <span>{option}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="onboarding-actions">
                <button type="button" className="button button--quiet" disabled={current === 0}
                  onClick={() => setCurrent((index) => index - 1)}>Back</button>
                {isLast ? (
                  <button type="button" className="button" disabled={answered < total || submit.isPending}
                    onClick={() => submit.mutate()}>
                    {submit.isPending ? "Scoring…" : <>Submit answers <ArrowRight size={17} /></>}
                  </button>
                ) : (
                  <button type="button" className="button" disabled={answers[question.questionId] === undefined}
                    onClick={() => setCurrent((index) => index + 1)}>
                    Next <ArrowRight size={17} />
                  </button>
                )}
              </div>
            </>
          )}

          {outcome && (
            <div className="result-card">
              <div className={`result-card__badge${outcome.passed ? " is-pass" : ""}`}>{outcome.passed ? <Check size={26} /> : "↺"}</div>
              <h2>{outcome.score} out of {outcome.questionCount} correct</h2>
              <p className="muted">
                {outcome.passed
                  ? `Verified level is now ${outcome.verifiedLevel}.`
                  : "That's okay — a lower level is a better place to begin."}
              </p>
              {submitError && <p className="form-error" role="alert">{submitError}</p>}
              <div className="onboarding-actions">
                {outcome.passed ? (
                  <Link className="button" to="/dashboard">Back to dashboard <ArrowRight size={17} /></Link>
                ) : outcome.retestLevel !== null ? (
                  <button type="button" className="button" disabled={retest.isPending}
                    onClick={() => retest.mutate(outcome.retestLevel!)}>
                    {retest.isPending ? "Starting…" : <>Try level {Math.max(1, outcome.retestLevel)} re-test <ArrowRight size={17} /></>}
                  </button>
                ) : null}
                <Link className="button button--quiet" to="/dashboard">See my path</Link>
              </div>
            </div>
          )}
        </AsyncState>
      </section>
    </div>
  );
}