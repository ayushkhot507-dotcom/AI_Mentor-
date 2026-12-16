import crypto from "node:crypto";
import type { Level, Lesson, TopicOutline } from "@ai-mentor/shared";
import type { Pool } from "pg";
import { z } from "zod";
import { generate } from "../../ai/client";
import { env } from "../../config/env";
import { badRequest, forbidden, notFound, unavailable, unprocessable } from "../../errors";
import { pathIdSchema } from "../dashboard/dashboard.schema";

type Db = Pick<Pool, "query">;

export interface LessonCheckQuestion {
  questionId: string;
  prompt: string;
  options: string[];
}

export interface ScoredLessonCheckQuestion extends LessonCheckQuestion {
  correctOption: number;
}

const uuidSchema = z.string().uuid();

const lessonContentSchema = z.object({
  objectives: z.string().trim().min(1),
  explanation: z.string().trim().min(1),
  codeExamples: z.string().trim().min(1),
  practice: z.string().trim().min(1),
  summary: z.string().trim().min(1),
});

const checkAnswerItemSchema = z.object({
  questionId: z.string().min(1),
  selectedOption: z.number().int().min(0).max(3),
});

const checkSubmissionSchema = z.object({
  topic: z.string().min(1).optional(),
  answers: z.array(checkAnswerItemSchema).min(1).max(5),
});

export function validateOutlineTopics(topics: unknown): string[] {
  if (!Array.isArray(topics)) {
    throw unprocessable("Outline topics must be an array");
  }
  const cleaned = topics
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);

  if (cleaned.length < 4 || cleaned.length > 6) {
    throw unprocessable("Outline must contain between 4 and 6 topics");
  }
  return cleaned;
}

const DANGEROUS_COMMAND_PATTERNS = [
  /rm\s+-rf\s+\//i,
  /\bmkfs(\.\w+)?\b/i,
  /\bdd\s+if=/i,
];

const APPROVED_LINK_HOSTS = new Set([
  "developer.mozilla.org",
  "docs.python.org",
  "nodejs.org",
  "typescriptlang.org",
  "react.dev",
  "postgresql.org",
  "github.com",
]);

function assertSafeLessonContent(content: Lesson["content"]): void {
  const joined = Object.values(content).join("\n");
  for (const pattern of DANGEROUS_COMMAND_PATTERNS) {
    if (pattern.test(joined)) {
      throw unprocessable("Lesson contains unsafe command");
    }
  }

  const urls = joined.match(/https?:\/\/[^\s)\]]+/gi) ?? [];
  for (const rawUrl of urls) {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
      if (!APPROVED_LINK_HOSTS.has(host)) {
        throw unprocessable("Lesson contains unapproved external link");
      }
    } catch (err) {
      if (err && typeof err === "object" && "status" in err) {
        throw err;
      }
      throw unprocessable("Lesson contains invalid external link");
    }
  }
}

export function validateLessonContent(content: unknown): Lesson["content"] {
  const parsed = lessonContentSchema.safeParse(content);
  if (!parsed.success) {
    throw unprocessable("Lesson must contain objectives, explanation, codeExamples, practice, and summary");
  }
  assertSafeLessonContent(parsed.data);
  return parsed.data;
}

export async function assertPathOwner(db: Db, studentId: string, pathId: string): Promise<void> {
  if (!pathIdSchema.safeParse(pathId).success) {
    throw notFound("Path not found");
  }
  const { rows } = await db.query<{ student_id: string }>(
    "SELECT student_id FROM learning_path WHERE path_id = $1",
    [pathId],
  );
  if (!rows[0]) {
    throw notFound("Path not found");
  }
  if (rows[0].student_id !== studentId) {
    throw forbidden();
  }
}

export async function getTopicOutline(
  db: Db,
  studentId: string,
  pathId: string,
  skillKey: string,
  level: Level,
): Promise<TopicOutline> {
  await assertPathOwner(db, studentId, pathId);
  const cleanSkill = skillKey.trim();
  if (!cleanSkill) throw badRequest("Skill key is required");

  const promptVersion = env.promptVersion;
  const cached = await db.query<{
    outline_id: string;
    skill_key: string;
    verified_level: Level;
    topics: unknown;
    prompt_version: string;
  }>(
    `SELECT outline_id, skill_key, verified_level, topics, prompt_version
       FROM topic_outlines
      WHERE skill_key = $1 AND verified_level = $2 AND prompt_version = $3
      LIMIT 1`,
    [cleanSkill, level, promptVersion],
  );

  if (cached.rows[0]) {
    const row = cached.rows[0];
    return {
      outlineId: row.outline_id,
      skillKey: row.skill_key,
      verifiedLevel: row.verified_level,
      topics: validateOutlineTopics(row.topics),
      promptVersion: row.prompt_version,
    };
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      // The AI service wraps every answer: { success, data: { ... }, prompt_version, provider }.
      const response = await generate<{ data?: { topics?: unknown } }>("outline", {
        task: "outline",
        skillKey: cleanSkill,
        level,
        promptVersion,
      });
      const topics = validateOutlineTopics(response.data?.topics);

      const inserted = await db.query<{
        outline_id: string;
        skill_key: string;
        verified_level: Level;
        topics: unknown;
        prompt_version: string;
      }>(
        `INSERT INTO topic_outlines (skill_key, verified_level, topics, prompt_version)
         VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (skill_key, verified_level, prompt_version)
         DO UPDATE SET topics = EXCLUDED.topics
         RETURNING outline_id, skill_key, verified_level, topics, prompt_version`,
        [cleanSkill, level, JSON.stringify(topics), promptVersion],
      );

      const saved = inserted.rows[0];
      return {
        outlineId: saved.outline_id,
        skillKey: saved.skill_key,
        verifiedLevel: saved.verified_level,
        topics: validateOutlineTopics(saved.topics),
        promptVersion: saved.prompt_version,
      };
    } catch (err) {
      lastError = err;
    }
  }

  if (lastError) {
    throw unavailable("Try again in a moment", "ai");
  }
  throw unavailable("Try again in a moment", "ai");
}

export async function getTopicLesson(
  db: Db,
  studentId: string,
  pathId: string,
  params: { skillKey: string; topic: string; level: Level },
): Promise<Lesson> {
  await assertPathOwner(db, studentId, pathId);
  const cleanSkill = params.skillKey.trim();
  const cleanTopic = params.topic.trim();
  if (!cleanSkill || !cleanTopic) {
    throw badRequest("Skill key and topic are required");
  }

  const promptVersion = env.promptVersion;
  const cached = await db.query<{
    lesson_id: string;
    skill_key: string;
    topic: string;
    verified_level: Level;
    content: unknown;
    prompt_version: string;
  }>(
    `SELECT lesson_id, skill_key, topic, verified_level, content, prompt_version
       FROM lessons
      WHERE skill_key = $1 AND topic = $2 AND verified_level = $3 AND prompt_version = $4
      LIMIT 1`,
    [cleanSkill, cleanTopic, params.level, promptVersion],
  );

  if (cached.rows[0]) {
    const row = cached.rows[0];
    return {
      lessonId: row.lesson_id,
      skillKey: row.skill_key,
      topic: row.topic,
      verifiedLevel: row.verified_level,
      content: validateLessonContent(row.content),
      promptVersion: row.prompt_version,
    };
  }

  try {
    const raw = await generate<{ data?: { content?: unknown } }>("lesson", {
      task: "lesson",
      skillKey: cleanSkill,
      level: params.level,
      topic: cleanTopic,
      promptVersion,
    });
    // The AI service speaks snake_case (code_examples); the API and the web app use codeExamples.
    const aiContent = raw.data?.content as Record<string, unknown> | undefined;
    const content = validateLessonContent(
      aiContent && { ...aiContent, codeExamples: aiContent.codeExamples ?? aiContent.code_examples },
    );

    const inserted = await db.query<{
      lesson_id: string;
      skill_key: string;
      topic: string;
      verified_level: Level;
      content: unknown;
      prompt_version: string;
    }>(
      `INSERT INTO lessons (skill_key, topic, verified_level, content, prompt_version)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (skill_key, topic, verified_level, prompt_version)
       DO UPDATE SET content = EXCLUDED.content
       RETURNING lesson_id, skill_key, topic, verified_level, content, prompt_version`,
      [cleanSkill, cleanTopic, params.level, JSON.stringify(content), promptVersion],
    );

    const saved = inserted.rows[0];
    return {
      lessonId: saved.lesson_id,
      skillKey: saved.skill_key,
      topic: saved.topic,
      verifiedLevel: saved.verified_level,
      content: validateLessonContent(saved.content),
      promptVersion: saved.prompt_version,
    };
  } catch {
    throw unavailable("Try again in a moment", "ai");
  }
}

export async function generateLessonCheckQuestions(
  db: Db,
  studentId: string,
  pathId: string,
  params: { skillKey: string; topic: string; level: Level; seedSalt?: string },
): Promise<{ questions: LessonCheckQuestion[]; answerKey: Map<string, number> }> {
  await assertPathOwner(db, studentId, pathId);
  const cleanSkill = params.skillKey.trim();
  const cleanTopic = params.topic.trim();
  if (!cleanSkill || !cleanTopic) {
    throw badRequest("Skill key and topic are required");
  }

  let rawQuestions: unknown;
  try {
    const res = await generate<{ data?: { questions?: unknown } }>("lesson_check", {
      task: "lesson_check",
      skillKey: cleanSkill,
      level: params.level,
      topic: `${cleanTopic}${params.seedSalt ? ` [${params.seedSalt}]` : ""}`,
      promptVersion: env.promptVersion,
    });
    rawQuestions = res.data?.questions;
  } catch {
    throw unavailable("Try again in a moment", "ai");
  }

  const parsedList = z
    .array(
      z.object({
        questionId: z.string().optional(),
        prompt: z.string().trim().min(1),
        options: z.array(z.string().trim().min(1)).length(4),
        correct_index: z.number().int().min(0).max(3), // the AI service field name
      }),
    )
    .length(5)
    .safeParse(rawQuestions);

  if (!parsedList.success) {
    throw unprocessable("Lesson check must contain exactly 5 valid questions");
  }

  const questions: LessonCheckQuestion[] = [];
  const answerKey = new Map<string, number>();

  for (const item of parsedList.data) {
    const qid = item.questionId || crypto.randomUUID();
    questions.push({
      questionId: qid,
      prompt: item.prompt,
      options: item.options,
    });
    answerKey.set(qid, item.correct_index);
  }

  return { questions, answerKey };
}

export async function submitLessonCheck(
  db: Db,
  studentId: string,
  pathId: string,
  topic: string,
  body: unknown,
  expectedAnswers?: Map<string, number>,
): Promise<{
  score: number;
  total: number;
  passed: boolean;
  topicDone: boolean;
  progressUnchanged: true;
}> {
  await assertPathOwner(db, studentId, pathId);
  const cleanTopic = topic.trim();
  if (!cleanTopic) throw badRequest("Topic is required");

  // Ignore any forged top-level score or client-supplied answer key/questions.
  const parsed = checkSubmissionSchema.safeParse(body);
  if (!parsed.success) {
    throw badRequest("Invalid lesson check submission payload");
  }

  if (!expectedAnswers || expectedAnswers.size === 0) {
    throw badRequest("Active lesson check session not found; request check questions first");
  }

  const answerById = new Map<string, number>();
  for (const ans of parsed.data.answers) {
    if (!expectedAnswers.has(ans.questionId)) {
      throw badRequest("Answer references an unknown question");
    }
    answerById.set(ans.questionId, ans.selectedOption);
  }

  let correctCount = 0;
  for (const [questionId, correctOption] of expectedAnswers.entries()) {
    if (answerById.get(questionId) === correctOption) {
      correctCount += 1;
    }
  }

  const passed = correctCount >= 3;
  let topicDone = false;

  if (passed) {
    await db.query(
      `INSERT INTO topic_progress (path_id, topic, done)
       VALUES ($1, $2, true)
       ON CONFLICT (path_id, topic)
       DO UPDATE SET done = true`,
      [pathId, cleanTopic],
    );
    topicDone = true;
  }

  return {
    score: correctCount,
    total: expectedAnswers.size,
    passed,
    topicDone,
    progressUnchanged: true,
  };
}

export async function markTopicCompleteById(
  db: Db,
  studentId: string,
  progressId: string,
): Promise<{ progressId: string; pathId: string; topic: string; done: true }> {
  if (!uuidSchema.safeParse(progressId).success) {
    throw notFound("Topic progress record not found");
  }

  const { rows } = await db.query<{
    progress_id: string;
    path_id: string;
    topic: string;
    student_id: string;
  }>(
    `SELECT tp.progress_id, tp.path_id, tp.topic, lp.student_id
       FROM topic_progress tp
       JOIN learning_path lp ON lp.path_id = tp.path_id
      WHERE tp.progress_id = $1`,
    [progressId],
  );

  const row = rows[0];
  if (!row) throw notFound("Topic progress record not found");
  if (row.student_id !== studentId) throw forbidden();

  await db.query("UPDATE topic_progress SET done = true WHERE progress_id = $1", [progressId]);
  return {
    progressId: row.progress_id,
    pathId: row.path_id,
    topic: row.topic,
    done: true,
  };
}