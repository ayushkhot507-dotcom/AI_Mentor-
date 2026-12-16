import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { env } from "../config/env";
import { closePool, getPool } from "../db/pool";
import {
  generateLessonCheckQuestions,
  getTopicLesson,
  getTopicOutline,
} from "../modules/learning/content.service";
import { generatePath } from "../modules/path/path.service";

/**
 * API <-> AI service contract. The stand-in answers with the exact envelope the Python
 * service sends (captured from services/ai_service with the mock provider):
 *   { success, data: { ... }, prompt_version, provider }
 * Unit tests that mock generate() with a bare { topics } object hid a shape mismatch that
 * broke outlines, lessons and lesson checks against the real service. Run with RUN_PG_TESTS=1.
 */
const runPgTests = process.env.RUN_PG_TESTS === "1";

const replies: Record<string, unknown> = {
  outline: { topics: ["Topic 1", "Topic 2", "Topic 3", "Topic 4", "Topic 5"] },
  lesson: {
    content: {
      objectives: "What you will learn",
      explanation: "Core explanation",
      code_examples: "```python\nprint('hello')\n```",
      practice: "Practice tasks",
      summary: "Key takeaways",
    },
  },
  lesson_check: {
    questions: Array.from({ length: 5 }, (_, i) => ({
      prompt: `Question ${i + 1} about lesson_check`,
      options: ["A", "B", "C", "D"],
      correct_index: i % 4,
    })),
  },
};

describe.skipIf(!runPgTests)("API <-> AI service contract (real PostgreSQL, stand-in AI)", () => {
  const calls: string[] = [];
  let server: http.Server;
  let userId = "";
  let pathId = "";
  const originalAi = env.aiServiceUrl;
  const originalVersion = env.promptVersion;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const task = String(req.url).split("/").pop() ?? "";
      calls.push(task);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ success: true, data: replies[task], prompt_version: env.promptVersion, provider: "mock" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    env.aiServiceUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    env.promptVersion = `contract-${randomUUID().slice(0, 8)}`; // a fresh version misses every cache

    const pool = getPool();
    const role = await pool.query<{ role_id: string }>("SELECT role_id FROM roles ORDER BY role_name LIMIT 1");
    expect(role.rowCount, "seed the roles first (npm run seed)").toBe(1);
    const user = await pool.query<{ user_id: string }>(
      "INSERT INTO users (email, login_provider) VALUES ($1, 'email') RETURNING user_id",
      [`contract.${randomUUID()}@test.dev`],
    );
    userId = user.rows[0].user_id;
    const path = await generatePath(pool, userId, role.rows[0].role_id);
    pathId = String(path.pathId);
  });

  afterAll(async () => {
    env.aiServiceUrl = originalAi;
    env.promptVersion = originalVersion;
    await getPool().query("DELETE FROM users WHERE user_id = $1", [userId]);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closePool();
  });

  it("builds an outline from the AI service's real reply", async () => {
    const outline = await getTopicOutline(getPool(), userId, pathId, "python", 1);
    expect(JSON.stringify(outline)).toContain("Topic 5");
    expect(calls).toContain("outline");
  });

  it("builds a lesson from the AI service's real reply", async () => {
    const lesson = await getTopicLesson(getPool(), userId, pathId, { skillKey: "python", topic: "Variables", level: 1 });
    expect(lesson.content).toMatchObject({ objectives: "What you will learn", summary: "Key takeaways" });
    expect(calls).toContain("lesson");
  });

  it("builds a lesson check from the real reply and keeps the answers on the server", async () => {
    const { questions, answerKey } = await generateLessonCheckQuestions(getPool(), userId, pathId, {
      skillKey: "python",
      topic: "Variables",
      level: 1,
    });
    expect(questions).toHaveLength(5);
    expect(JSON.stringify(questions)).not.toMatch(/correct_index|correctOption|answerKey/);
    expect(questions.map((q) => answerKey.get(q.questionId))).toEqual([0, 1, 2, 3, 0]);
  });
});
