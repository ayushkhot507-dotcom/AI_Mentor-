import type { Lesson } from "@ai-mentor/shared";
import type { CheckDelivery, CheckOutcome } from "./lesson";

/**
 * Preview content used only while GET /path/:pathId/lessons/:lessonId and the check
 * endpoints still answer 501 NOT_IMPLEMENTED. It never leaves the browser tab and the
 * answer key lives in this module, not in browser storage. Once the real routes are
 * merged the page uses them automatically and this file can be deleted.
 */
export function previewLesson(skillKey: string, topic?: string): Lesson {
  return {
    lessonId: `preview-${skillKey}`,
    skillKey,
    topic: topic ?? "How HTTP requests and responses work",
    verifiedLevel: 1,
    promptVersion: "preview",
    content: {
      objectives: [
        "By the end of this lesson you will be able to:",
        "• Describe what a client sends in an HTTP request and what a server returns.",
        "• Choose the right method (GET, POST, PUT, DELETE) for a given action.",
        "• Read a status code and decide what your code should do next.",
      ].join("\n"),
      explanation: [
        "Every web page, API call and form submission is a conversation between a client (your browser or app) and a server. The client sends a request; the server sends back a response. Neither side remembers the other between conversations unless you add something, such as a token, to carry that context.",
        "A request has four parts: a method that says what you want to do, a URL that says where, headers that carry metadata such as the content type or a login token, and an optional body that carries data. A response has a status code, headers and usually a body.",
        "Status codes are grouped by their first digit. 2xx means success, 4xx means the request was wrong or not allowed, and 5xx means the server failed. Knowing the group tells you whether retrying can help: a 503 may succeed a moment later, a 404 will not.",
      ].join("\n\n"),
      codeExamples: [
        "// A GET request that reads data and handles failure",
        "async function loadCourse(id) {",
        "  const res = await fetch(`/api/v1/courses/${id}`, {",
        "    headers: { Authorization: `Bearer ${token}` },",
        "  });",
        "  if (!res.ok) throw new Error(`Request failed: ${res.status}`);",
        "  return res.json();",
        "}",
        "",
        "// A POST request that sends JSON",
        "await fetch('/api/v1/notes', {",
        "  method: 'POST',",
        "  headers: { 'Content-Type': 'application/json' },",
        "  body: JSON.stringify({ title: 'HTTP basics' }),",
        "});",
      ].join("\n"),
      practice: [
        "Try these in your own editor or the browser console:",
        "1. Write a function that calls any public JSON API and logs the status code.",
        "2. Change the URL to one that does not exist and note which status code comes back.",
        "3. Wrap the call so a 5xx response is retried once after one second, but a 4xx response is not.",
      ].join("\n"),
      summary: [
        "• A request is method + URL + headers + optional body; a response is status + headers + body.",
        "• Use GET to read and POST to create. Reads should never change data.",
        "• 2xx succeeded, 4xx is a client mistake (do not retry blindly), 5xx is a server problem (retry may help).",
      ].join("\n"),
    },
  };
}

interface PreviewQuestion { prompt: string; options: string[]; answer: number }

const QUESTIONS: PreviewQuestion[] = [
  { prompt: "Which part of an HTTP request tells the server what action the client wants?", options: ["The status code", "The method", "The response body", "The cookie"], answer: 1 },
  { prompt: "A server answers with status 503. What is the most sensible next step?", options: ["Assume the URL is wrong", "Delete the request body", "Wait briefly and try the same request again", "Switch the method to DELETE"], answer: 2 },
  { prompt: "Which method should you use to read data without changing anything?", options: ["GET", "POST", "PUT", "DELETE"], answer: 0 },
  { prompt: "What does a 404 status code usually mean?", options: ["The server crashed", "The resource was not found", "The request succeeded", "You are being rate limited"], answer: 1 },
  { prompt: "Where does a login token normally travel in an API request?", options: ["In the URL path", "In the status line", "In a request header", "In the response body"], answer: 2 },
];

let previewCounter = 0;
const keys = new Map<string, number[]>();

export function previewCheck(): CheckDelivery {
  const quizId = `preview-quiz-${++previewCounter}`;
  keys.set(quizId, QUESTIONS.map((q) => q.answer));
  return {
    quizId,
    questions: QUESTIONS.map((q, i) => ({ questionId: `${quizId}-q${i + 1}`, prompt: q.prompt, options: q.options })),
  };
}

export function previewScore(quizId: string, answers: Array<{ questionId: string; selectedOption: number }>): CheckOutcome {
  const key = keys.get(quizId) ?? [];
  const score = key.reduce((sum, correct, i) => {
    const given = answers.find((a) => a.questionId === `${quizId}-q${i + 1}`);
    return sum + (given?.selectedOption === correct ? 1 : 0);
  }, 0);
  return { score, questionCount: key.length, passed: score >= 3 };
}
