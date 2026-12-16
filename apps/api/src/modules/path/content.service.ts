import type { Level } from "@ai-mentor/shared";
import type { QueryResultRow } from "pg";
import { generate } from "../../ai/client";
import { env } from "../../config/env";
import { query } from "../../db/pool";
import { badRequest, forbidden, notFound, unprocessable } from "../../errors";
import { parseOutlineTopics } from "../dashboard/dashboard.schema";
import { generateQuiz } from "../quiz/quiz.service";
import { resolveSkillKey, upsertTopicDone } from "./topicDone";

interface PathRow extends QueryResultRow { student_id: string }
interface OutlineRow extends QueryResultRow { outline_id: string; topics: unknown }
interface LessonRow extends QueryResultRow {
  lesson_id: string;
  topic: string;
  verified_level: Level;
  content: Record<string, string>;
}
interface VerifiedRow extends QueryResultRow { verified_level: Level | null }
interface ProgressRow extends QueryResultRow {
  path_id: string;
  topic: string;
  student_id: string;
}

async function assertPathOwner(userId: string, pathId: string): Promise<void> {
  const rows = await query<PathRow>("SELECT student_id FROM learning_path WHERE path_id = $1", [pathId]);
  if (!rows.length) throw notFound("Path not found");
  if (rows[0].student_id !== userId) throw forbidden();
}

export async function levelOf(userId: string, skillKey: string): Promise<Level> {
  const rows = await query<VerifiedRow>(
    `SELECT ss.verified_level FROM student_skills ss JOIN skills s ON s.skill_id = ss.skill_id
      WHERE ss.student_id = $1 AND s.skill_key = $2`,
    [userId, skillKey],
  );
  return (rows[0]?.verified_level ?? 0) as Level;
}

export interface OutlineView {
  outlineId: string;
  skillKey: string;
  verifiedLevel: Level;
  topics: string[];
  promptVersion: string;
}

/** Generated once, then served from topic_outlines — no AI call on reopen (FR-B22, DT-05). */
export async function getOutline(userId: string, pathId: string, skillKey: string): Promise<OutlineView> {
  await assertPathOwner(userId, pathId);
  const level = await levelOf(userId, skillKey);
  const found = await query<OutlineRow>(
    `SELECT outline_id, topics FROM topic_outlines
      WHERE skill_key = $1 AND verified_level = $2 AND prompt_version = $3`,
    [skillKey, level, env.promptVersion],
  );
  const topics = found[0] ? parseOutlineTopics(found[0].topics) : null;
  if (found[0] && topics) {
    return { outlineId: found[0].outline_id, skillKey, verifiedLevel: level, topics, promptVersion: env.promptVersion };
  }

  const result = await generate<{ data: { topics: unknown } }>("outline", {
    task: "outline", skillKey, level, promptVersion: env.promptVersion,
  });
  const generated = parseOutlineTopics(result?.data?.topics);
  if (!generated || generated.length < 4 || generated.length > 6) {
    throw unprocessable("The AI did not return a valid 4–6 topic outline");
  }
  const inserted = await query<{ outline_id: string }>(
    `INSERT INTO topic_outlines (skill_key, verified_level, topics, prompt_version)
     VALUES ($1, $2, $3, $4) RETURNING outline_id`,
    [skillKey, level, JSON.stringify(generated), env.promptVersion],
  );
  return { outlineId: inserted[0].outline_id, skillKey, verifiedLevel: level, topics: generated, promptVersion: env.promptVersion };
}

export interface LessonView {
  lessonId: string;
  skillKey: string;
  topic: string;
  verifiedLevel: Level;
  content: {
    objectives: string;
    explanation: string;
    codeExamples: string;
    practice: string;
    summary: string;
  };
  promptVersion: string;
}

function mapContent(content: Record<string, string>): LessonView["content"] {
  return {
    objectives: content.objectives ?? "",
    explanation: content.explanation ?? "",
    codeExamples: content.code_examples ?? content.codeExamples ?? "",
    practice: content.practice ?? "",
    summary: content.summary ?? "",
  };
}

/** The first unfinished topic of the outline, or the requested one (FR-B19). */
async function chooseTopic(userId: string, pathId: string, skillKey: string, requested?: string): Promise<string> {
  if (requested) return requested;
  const outline = await getOutline(userId, pathId, skillKey);
  const done = await query<{ topic: string }>("SELECT topic FROM topic_progress WHERE path_id = $1 AND done", [pathId]);
  const finished = new Set(done.map((row) => row.topic));
  return outline.topics.find((topic) => !finished.has(topic)) ?? outline.topics[0];
}

export async function getLesson(
  userId: string, pathId: string, skillKey: string, requestedTopic?: string,
): Promise<LessonView> {
  await assertPathOwner(userId, pathId);
  if (!skillKey) throw badRequest("A lesson needs a skill key");
  const level = await levelOf(userId, skillKey);
  const topic = await chooseTopic(userId, pathId, skillKey, requestedTopic);

  const found = await query<LessonRow>(
    `SELECT lesson_id, topic, verified_level, content FROM lessons
      WHERE skill_key = $1 AND topic = $2 AND verified_level = $3 AND prompt_version = $4`,
    [skillKey, topic, level, env.promptVersion],
  );
  if (found[0]) {
    return {
      lessonId: found[0].lesson_id, skillKey, topic, verifiedLevel: level,
      content: mapContent(found[0].content), promptVersion: env.promptVersion,
    };
  }

  const result = await generate<{ data: { content: Record<string, string> } }>("lesson", {
    task: "lesson", skillKey, level, topic, promptVersion: env.promptVersion,
  });
  const content = result?.data?.content;
  const parts = ["objectives", "explanation", "code_examples", "practice", "summary"];
  if (!content || parts.some((part) => typeof content[part] !== "string" || !content[part].trim())) {
    throw unprocessable("The AI did not return all five lesson parts");
  }
  const inserted = await query<{ lesson_id: string }>(
    `INSERT INTO lessons (skill_key, topic, verified_level, content, prompt_version)
     VALUES ($1, $2, $3, $4, $5) RETURNING lesson_id`,
    [skillKey, topic, level, JSON.stringify(content), env.promptVersion],
  );
  return {
    lessonId: inserted[0].lesson_id, skillKey, topic, verifiedLevel: level,
    content: mapContent(content), promptVersion: env.promptVersion,
  };
}

export function startLessonCheck(userId: string, pathId: string, skillKey: string, topic: string, level: Level) {
  return generateQuiz(userId, skillKey, level, "lesson_check", pathId, topic);
}

/** A passed check marks a topic done only; it never raises a verified level (OD-9). */
export async function completeTopic(userId: string, pathId: string, topic: string, skillKey?: string) {
  await assertPathOwner(userId, pathId);
  if (!topic) throw badRequest("A topic is required");
  const skill = skillKey ?? (await resolveSkillKey(pathId, topic));
  const progressId = await upsertTopicDone(pathId, skill, topic);
  return { progressId, topic, done: true };
}

/** The documented route uses an existing topic_progress id (SRS 6.5.1). */
export async function completeProgress(userId: string, progressId: string) {
  const rows = await query<ProgressRow>(
    `SELECT tp.path_id, tp.topic, lp.student_id
       FROM topic_progress tp JOIN learning_path lp ON lp.path_id = tp.path_id
      WHERE tp.progress_id = $1`,
    [progressId],
  );
  const found = rows[0];
  if (!found) throw notFound("Progress record not found");
  if (found.student_id !== userId) throw forbidden();
  await query("UPDATE topic_progress SET done = true WHERE progress_id = $1", [progressId]);
  return { progressId, topic: found.topic, done: true };
}
