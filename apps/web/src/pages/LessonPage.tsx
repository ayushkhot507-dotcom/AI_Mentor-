import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type { Lesson, TopicOutline } from "@ai-mentor/shared";
import { apiFetch } from "../api/client";
import { useDashboard } from "../api/queries";
import { AsyncState } from "../components/AsyncState";
import { ArrowRight, Book, Check, Chevron } from "../components/Icons";
import { TutorCard } from "../components/TutorCard";
import {
  CHECK_STEP, LAST_STEP, LESSON_PARTS, answeredCount, clampStep, describeLessonError, isCompleteLesson,
  isNotImplemented, isValidCheck, lessonProgress, lessonQuery as buildLessonQuery, normalizeOutcome, resultFeedback, toSubmission,
  type CheckDelivery, type CheckOutcome, type FriendlyError,
} from "../lib/lesson";
import { previewCheck, previewLesson, previewScore } from "../lib/lessonPreview";

interface LoadedLesson { lesson: Lesson; preview: boolean }
interface LoadedOutline { outline: TopicOutline; preview: boolean }

/** Plain-text lesson content: blank lines split paragraphs; "•", "-" and "1." lines become lists. */
function LessonText({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/);
  return (
    <>
      {blocks.map((block, bi) => {
        const lines = block.split("\n").filter((line) => line.trim());
        const bullet = /^\s*[•\-*]\s+/;
        const numbered = /^\s*\d+[.)]\s+/;
        const listLines = lines.filter((line) => bullet.test(line) || numbered.test(line));
        if (listLines.length === 0) return <p key={bi}>{lines.join(" ")}</p>;
        const lead = lines.filter((line) => !bullet.test(line) && !numbered.test(line));
        const ordered = listLines.every((line) => numbered.test(line));
        const items = listLines.map((line, li) => <li key={li}>{line.replace(bullet, "").replace(numbered, "")}</li>);
        return (
          <div key={bi}>
            {lead.length > 0 && <p>{lead.join(" ")}</p>}
            {ordered ? <ol className="lp-list">{items}</ol> : <ul className="lp-list">{items}</ul>}
          </div>
        );
      })}
    </>
  );
}

function ErrorNotice({ error, onRetry, waiting }: { error: FriendlyError; onRetry?: () => void; waiting?: number }) {
  return (
    <div className="lp-notice lp-notice--error" role="alert">
      <div>
        <strong>{error.message}</strong>
        {waiting ? <span> Available again in {waiting}s.</span> : null}
      </div>
      {error.retryable && onRetry && (
        <button type="button" className="button button--small button--outline" onClick={onRetry} disabled={!!waiting}>Try again</button>
      )}
    </div>
  );
}

function safeGet(key: string): string {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}
function safeSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage disabled: the note simply isn't kept */ }
}

/** Counts down from the 429 wait time so the retry button re-enables itself. */
function useCountdown(seconds: number | undefined): number {
  const [left, setLeft] = useState(seconds ?? 0);
  useEffect(() => {
    setLeft(seconds ?? 0);
    if (!seconds) return;
    const timer = window.setInterval(() => setLeft((value) => (value <= 1 ? (window.clearInterval(timer), 0) : value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [seconds]);
  return left;
}

export function LessonPage() {
  const { pathId, lessonId = "" } = useParams();
  // Remount lesson-local state when the learner changes lessons. This prevents
  // the previous lesson's note/bookmark from being written under the new key.
  return <LessonPageContent key={String(pathId ?? "") + ":" + lessonId} pathId={pathId} lessonId={lessonId} />;
}

function LessonPageContent({ pathId, lessonId }: { pathId: string | undefined; lessonId: string }) {
  const [params, setParams] = useSearchParams();
  const topic = params.get("topic") ?? undefined;
  const client = useQueryClient();
  const dash = useDashboard(pathId);

  const [step, setStep] = useState(0);
  const [visited, setVisited] = useState<Set<number>>(() => new Set([0]));
  // Answers live only in component state. They are never written to localStorage or sessionStorage.
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [check, setCheck] = useState<CheckDelivery | null>(null);
  const [outcome, setOutcome] = useState<CheckOutcome | null>(null);
  const [actionError, setActionError] = useState<FriendlyError | null>(null);
  const [lastAction, setLastAction] = useState<"start" | "submit" | null>(null);
  const stage = useRef<HTMLElement>(null);
  // Personal notes and the bookmark flag are the learner's own and stay on this device. Quiz answers never go here.
  const [note, setNote] = useState(() => safeGet(`note:${lessonId}`));
  const [bookmarked, setBookmarked] = useState(() => safeGet(`bookmark:${lessonId}`) === "1");

  const skillLevel = dash.data?.skills.find((skill) => skill.skillKey === lessonId)?.verifiedLevel;
  const outlineQuery = useQuery<LoadedOutline>({
    queryKey: ["lesson-outline", pathId, lessonId, skillLevel],
    enabled: !dash.isPending && !!pathId && !!lessonId,
    retry: false,
    queryFn: async () => {
      try {
        const outline = await apiFetch<TopicOutline>(
          `/path/${pathId}/items/${encodeURIComponent(lessonId)}/outline${buildLessonQuery(lessonId, undefined, skillLevel)}`,
        );
        if (!Array.isArray(outline?.topics) || outline.topics.length < 1) {
          throw new Error("The lesson outline is empty. Please try again.");
        }
        return { outline, preview: false };
      } catch (cause) {
        if (isNotImplemented(cause)) {
          return {
            outline: {
              outlineId: `preview-outline-${lessonId}`,
              skillKey: lessonId,
              verifiedLevel: (skillLevel ?? 1) as TopicOutline["verifiedLevel"],
              topics: topic
                ? [topic, "Core concepts", "Practical examples", "Practice and application"]
                : ["Introduction", "Core concepts", "Practical examples", "Practice and application"],
              promptVersion: "preview",
            },
            preview: true,
          };
        }
        throw cause;
      }
    },
  });
  const selectedTopic = outlineQuery.data?.outline.topics.includes(topic ?? "")
    ? topic
    : outlineQuery.data?.outline.topics[0];
  const lessonQuery = useQuery<LoadedLesson>({
    queryKey: ["lesson", pathId, lessonId, selectedTopic, skillLevel],
    enabled: !!outlineQuery.data && !!selectedTopic,
    retry: false,
    queryFn: async () => {
      const path = `/path/${pathId}/lessons/${encodeURIComponent(lessonId)}${buildLessonQuery(lessonId, selectedTopic, skillLevel)}`;
      try {
        const lesson = await apiFetch<Lesson>(path);
        if (!isCompleteLesson(lesson?.content)) throw new Error("This lesson is missing one of its five parts.");
        return { lesson, preview: false };
      } catch (cause) {
        if (isNotImplemented(cause)) return { lesson: previewLesson(lessonId, selectedTopic), preview: true };
        throw cause;
      }
    },
  });

  const loaded = lessonQuery.data;
  const preview = (loaded?.preview ?? false) || (outlineQuery.data?.preview ?? false);
  const outlineError = outlineQuery.error ? describeLessonError(outlineQuery.error) : null;
  const lessonError = lessonQuery.error ? describeLessonError(lessonQuery.error) : null;
  const lessonWait = useCountdown((outlineError ?? lessonError)?.retryAfterSeconds);
  const actionWait = useCountdown(actionError?.retryAfterSeconds);

  useEffect(() => { safeSet(`note:${lessonId}`, note); }, [note, lessonId]);
  useEffect(() => { safeSet(`bookmark:${lessonId}`, bookmarked ? "1" : "0"); }, [bookmarked, lessonId]);

  // A different lesson starts from the beginning with a clean check.
  useEffect(() => {
    setStep(0); setVisited(new Set([0])); setAnswers({}); setCheck(null); setOutcome(null); setActionError(null);
  }, [pathId, lessonId, topic]);

  const goTo = (next: number) => {
    const target = clampStep(next);
    setStep(target);
    setVisited((current) => new Set(current).add(target));
    setActionError(null);
    window.requestAnimationFrame(() => stage.current?.focus({ preventScroll: false }));
  };

  const startCheck = useMutation({
    mutationFn: async (): Promise<CheckDelivery> => {
      if (preview) return previewCheck();
      const query = buildLessonQuery(lessonId, loaded?.lesson.topic ?? selectedTopic, skillLevel);
      return apiFetch<CheckDelivery>(`/path/${pathId}/lessons/${encodeURIComponent(lessonId)}/check${query}`);
    },
    onSuccess: (delivery) => {
      if (!isValidCheck(delivery)) {
        setActionError({ message: "The knowledge check came back incomplete. Try again in a moment", retryable: true });
        return;
      }
      setCheck(delivery); setAnswers({}); setOutcome(null); setActionError(null);
    },
    onError: (cause) => { setLastAction("start"); setActionError(describeLessonError(cause, "We couldn't start the knowledge check.")); },
  });

  const submitCheck = useMutation({
    mutationFn: async (): Promise<CheckOutcome> => {
      const payload = toSubmission(answers, check!);
      if (preview) return previewScore(check!.quizId ?? "", payload);
      // A stored quiz is scored by the quiz route; otherwise the lesson route scores the check.
      const raw = check!.quizId
        ? await apiFetch<unknown>(`/quiz/${check!.quizId}/submit`, { method: "POST", body: JSON.stringify({ answers: payload }) })
        : await apiFetch<unknown>(`/path/${pathId}/lessons/${encodeURIComponent(lessonId)}/check`, {
            method: "POST", body: JSON.stringify({ topic: loaded?.lesson.topic ?? topic, answers: payload }),
          });
      return normalizeOutcome(raw);
    },
    onSuccess: (result) => {
      setOutcome(result); setActionError(null);
      if (!preview) void client.invalidateQueries({ queryKey: ["dashboard"] });
      window.requestAnimationFrame(() => stage.current?.focus());
    },
    onError: (cause) => { setLastAction("submit"); setActionError(describeLessonError(cause, "We couldn't score your answers.")); },
  });

  const retake = () => { setCheck(null); setAnswers({}); setOutcome(null); setActionError(null); startCheck.mutate(); };
  const retryAction = () => (lastAction === "submit" ? submitCheck.mutate() : startCheck.mutate());

  const items = dash.data?.items ?? [];
  const index = items.findIndex((item) => item.skillKey === lessonId);
  const currentItem = index >= 0 ? items[index] : null;
  const previousLesson = index > 0 ? items[index - 1] : null;
  const nextLesson = index >= 0 && index < items.length - 1 ? items[index + 1] : null;
  const lessonHref = (skillKey: string) => `/path/${pathId}/lessons/${encodeURIComponent(skillKey)}`;

  const passed = !!outcome?.passed;
  const percent = lessonProgress(step, passed);
  const skillTitle = (currentItem?.skillName ?? lessonId.replaceAll("_", " ")) || "Lesson";
  const feedback = outcome ? resultFeedback(outcome) : null;
  const answered = check ? answeredCount(answers, check) : 0;
  const content = loaded?.lesson.content;

  const stepsMeta = useMemo(() => [
    ...LESSON_PARTS.map((part, i) => ({ id: i, label: part.label })),
    { id: CHECK_STEP, label: "Knowledge check" },
  ], []);

  let body: ReactNode = null;
  if (loaded && content) {
    if (step < CHECK_STEP) {
      const part = LESSON_PARTS[step];
      body = (
        <div className="lp-part">
          <p className="lp-kicker">Part {step + 1} of {LESSON_PARTS.length}</p>
          <h2 id="lp-step-title">{part.label}</h2>
          {part.key === "codeExamples"
            ? <pre className="lp-code" tabIndex={0} aria-label="Code examples"><code>{content.codeExamples}</code></pre>
            : <div className="lp-prose"><LessonText text={content[part.key]} /></div>}
        </div>
      );
    } else if (outcome && feedback) {
      body = (
        <div className="lp-part">
          <p className="lp-kicker">Knowledge check · Result</p>
          <h2 id="lp-step-title">{feedback.title}</h2>
          <div className={`lp-result lp-result--${feedback.tone}`} role="status">
            <div className="lp-score"><strong>{outcome.score}</strong><span>/ {outcome.questionCount}</span></div>
            <div>
              <p>{feedback.body}</p>
              {passed && !preview && <p className="lp-result__note"><Check size={14} /> Progress saved to your path.</p>}
            </div>
          </div>
          <div className="lp-actions">
            <button type="button" className="button button--outline button--small" onClick={() => goTo(0)}>Back to lesson</button>
            {!passed && <button type="button" className="button button--small" onClick={retake} disabled={startCheck.isPending}>Retake check</button>}
            {passed && (nextLesson
              ? <Link className="button button--small" to={lessonHref(nextLesson.skillKey)}>Next lesson <ArrowRight size={15} /></Link>
              : <Link className="button button--small" to="/dashboard">Back to dashboard <ArrowRight size={15} /></Link>)}
          </div>
        </div>
      );
    } else if (!check) {
      body = (
        <div className="lp-part">
          <p className="lp-kicker">Step {CHECK_STEP + 1} of {LAST_STEP + 1}</p>
          <h2 id="lp-step-title">Knowledge check</h2>
          <p className="lp-lead">Five multiple-choice questions on this topic. Answer all five to submit; three correct marks the topic complete. You can reread any part first.</p>
          <div className="lp-actions">
            <button type="button" className="button button--small" onClick={() => startCheck.mutate()} disabled={startCheck.isPending}>
              {startCheck.isPending ? "Preparing questions…" : "Start the check"}
            </button>
          </div>
        </div>
      );
    } else {
      body = (
        <form className="lp-part" onSubmit={(event) => { event.preventDefault(); if (answered === check.questions.length && !submitCheck.isPending) submitCheck.mutate(); }}>
          <p className="lp-kicker">Knowledge check · {answered} of {check.questions.length} answered</p>
          <h2 id="lp-step-title">Test what you learned</h2>
          <ol className="lp-questions">
            {check.questions.map((question, qi) => (
              <li key={question.questionId} className="lp-question">
                <fieldset>
                  <legend><span className="lp-qnum">{qi + 1}</span>{question.prompt}</legend>
                  <div className="lp-options">
                    {question.options.map((option, oi) => (
                      <label key={oi} className={answers[question.questionId] === oi ? "is-selected" : ""}>
                        <input type="radio" name={question.questionId} checked={answers[question.questionId] === oi}
                          onChange={() => setAnswers((current) => ({ ...current, [question.questionId]: oi }))} />
                        <span className="lp-letter" aria-hidden="true">{String.fromCharCode(65 + oi)}</span>
                        <span>{option}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </li>
            ))}
          </ol>
          <div className="lp-actions">
            <button type="submit" className="button button--small" disabled={answered < check.questions.length || submitCheck.isPending}>
              {submitCheck.isPending ? "Scoring…" : "Submit answers"}
            </button>
            {answered < check.questions.length && <span className="lp-hint">{check.questions.length - answered} left to answer</span>}
          </div>
        </form>
      );
    }
  }

  const onCheckStep = step === CHECK_STEP;
  return (
    <div className="page lp">
      <nav className="lp-crumbs" aria-label="Breadcrumb">
        <Link to="/dashboard">Dashboard</Link><Chevron size={14} />
        <span>{dash.data?.role ?? "Learning path"}</span><Chevron size={14} />
        <span aria-current="page">{skillTitle}</span>
      </nav>

      <header className="lp-head">
        <div>
          <p className="eyebrow">{loaded ? `${loaded.lesson.topic} · Level ${loaded.lesson.verifiedLevel}` : "Lesson"}</p>
          <h1>{skillTitle}</h1>
        </div>
        <div className="lp-progress" role="group" aria-label="Lesson progress">
          <div className="lp-progress__row"><span>Lesson progress</span><strong>{percent}%</strong></div>
          <div className="lp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Lesson progress">
            <span style={{ width: `${percent}%` }} />
          </div>
        </div>
      </header>

      {preview && (
        <p className="lp-notice lp-notice--info" role="note">
          Preview lesson: the lesson service isn't switched on for this account yet. This sample shows the full lesson flow, and your result isn't saved.
        </p>
      )}

      <div className="lp-layout">
        <aside className="lp-outline surface" aria-label="Lesson outline">
          <p className="surface__label"><Book size={15} /> Lesson outline</p>
          {outlineQuery.data && (
            <>
              <p className="surface__label lp-modules-label">Topics</p>
              <ol className="lp-modules lp-topic-list">
                {outlineQuery.data.outline.topics.map((topicName) => (
                  <li key={topicName} className={topicName === selectedTopic ? "is-current" : ""}>
                    <button type="button" onClick={() => setParams({ topic: topicName })} aria-current={topicName === selectedTopic ? "page" : undefined}>
                      <span>{topicName}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </>
          )}
          <p className="surface__label lp-modules-label">Lesson parts</p>
          <ol className="lp-steps">
            {stepsMeta.map(({ id, label }) => {
              const done = id < CHECK_STEP ? visited.has(id) && id !== step : passed;
              return (
                <li key={id}>
                  <button type="button" className={`${id === step ? "is-current" : ""} ${done ? "is-done" : ""}`}
                    aria-current={id === step ? "step" : undefined} disabled={!loaded} onClick={() => goTo(id)}>
                    <span className="lp-dot" aria-hidden="true">{done ? <Check size={13} /> : id + 1}</span>
                    <span>{label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          {items.length > 0 && (
            <>
              <p className="surface__label lp-modules-label">In this path</p>
              <ol className="lp-modules">
                {items.map((item) => (
                  <li key={item.skillKey} className={`${item.skillKey === lessonId ? "is-current" : ""} ${item.finished ? "is-finished" : ""}`}>
                    <Link to={lessonHref(item.skillKey)} aria-current={item.skillKey === lessonId ? "page" : undefined}>
                      <span>{item.skillName}</span>
                      <small>{item.finished ? "Complete" : `${item.topicsDone}/${item.topicsTotal ?? "–"} topics`}</small>
                    </Link>
                  </li>
                ))}
              </ol>
            </>
          )}
        </aside>

        <main className="lp-stage surface" ref={stage} tabIndex={-1} aria-labelledby="lp-step-title">
          <AsyncState loading={outlineQuery.isPending || lessonQuery.isPending} error={outlineError || lessonError ? null : (outlineQuery.error ?? lessonQuery.error)} onRetry={() => void (outlineQuery.error ? outlineQuery.refetch() : lessonQuery.refetch())}>
            {outlineError && !outlineQuery.data && <ErrorNotice error={outlineError} waiting={lessonWait} onRetry={() => void outlineQuery.refetch()} />}
            {lessonError && !loaded && <ErrorNotice error={lessonError} waiting={lessonWait} onRetry={() => void lessonQuery.refetch()} />}
            {loaded && (
              <>
                {actionError && <ErrorNotice error={actionError} waiting={actionWait} onRetry={retryAction} />}
                {body}
                <div className="lp-nav">
                  <button type="button" className="button button--quiet button--small" onClick={() => goTo(step - 1)} disabled={step === 0}>
                    ← Previous
                  </button>
                  <span className="lp-nav__count" aria-live="polite">{step + 1} / {LAST_STEP + 1}</span>
                  {onCheckStep
                    ? (previousLesson
                        ? <Link className="button button--quiet button--small" to={lessonHref(previousLesson.skillKey)}>Previous lesson</Link>
                        : <span />)
                    : <button type="button" className="button button--small" onClick={() => goTo(step + 1)}>
                        {step === CHECK_STEP - 1 ? "Go to check" : "Next"} <ArrowRight size={15} />
                      </button>}
                </div>
              </>
            )}
          </AsyncState>
        </main>

        <aside className="lp-side" aria-label="AI tutor">
          <TutorCard skillKey={lessonId} level={loaded?.lesson.verifiedLevel} topic={loaded?.lesson.topic} compact />
          <section className="surface lp-notes">
            <p className="surface__label">My notes</p>
            <textarea className="note-box" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Write a note. It stays on this device." aria-label="Lesson notes" />
            <button type="button" className="button button--small button--quiet" aria-pressed={bookmarked} onClick={() => setBookmarked((v) => !v)}>
              {bookmarked ? "★ Bookmarked" : "☆ Bookmark this lesson"}
            </button>
          </section>
        </aside>
      </div>
    </div>
  );
}
