import fs from "node:fs";
import path from "node:path";
import type { DashboardView, Level, PathSummary } from "@ai-mentor/shared";
import type { Pool, QueryResultRow } from "pg";
import { z } from "zod";
import { env } from "../../config/env";
import { forbidden, notFound, unauthorized } from "../../errors";
import { buildDashboard, type DashboardInput, type RoleSkillRow } from "./dashboard.logic";
import { learnerIdSchema, parseOutlineTopics, pathIdSchema } from "./dashboard.schema";

/**
 * Dashboard read model: reads learning_path, role_skills, student_skills, topic_outlines
 * and topic_progress, then hands them to the pure rules in dashboard.logic.ts. Read only,
 * and never calls the AI service (FR-B16 spirit, SRS 4.4).
 */

type Db = Pick<Pool, "query">;

interface PathRow extends QueryResultRow {
  path_id: string;
  student_id: string;
  role_id: string;
  role_name: string;
  created_at: Date;
}

const foundationFile = z.array(z.object({ skillKey: z.string(), skillName: z.string() })).length(6);
let foundationCache: DashboardInput["foundationSkills"] | null = null;

/** The six Foundation skills (db/seeds/foundation_skills.json), the path of an undecided learner. */
export function loadFoundationSkills(): DashboardInput["foundationSkills"] {
  if (!foundationCache) {
    const file = path.join(env.repoRoot, "db", "seeds", "foundation_skills.json");
    foundationCache = foundationFile.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  }
  return foundationCache;
}

/** The token's learner must be a real user; a deleted or malformed one gets 401, not 500. */
async function assertLearner(db: Db, studentId: string): Promise<void> {
  if (!learnerIdSchema.safeParse(studentId).success) throw unauthorized("Invalid or expired token");
  const { rowCount } = await db.query("SELECT 1 FROM users WHERE user_id = $1", [studentId]);
  if (!rowCount) throw unauthorized("This account no longer exists");
}

const PATH_COLUMNS = `lp.path_id, lp.student_id, lp.role_id, r.role_name, lp.created_at
  FROM learning_path lp JOIN roles r ON r.role_id = lp.role_id`;

async function compose(db: Db, studentId: string, current: PathRow | null): Promise<DashboardView> {
  const foundation = loadFoundationSkills();
  const [verifiedRows, roleSkillRows, doneRows] = await Promise.all([
    db.query<{ skill_key: string; verified_level: Level | null }>(
      `SELECT s.skill_key, ss.verified_level
         FROM student_skills ss JOIN skills s ON s.skill_id = ss.skill_id
        WHERE ss.student_id = $1`,
      [studentId],
    ),
    current
      ? db.query<{
          skill_key: string;
          skill_name: string;
          target_level: Level;
          importance: 1 | 2 | 3;
          stage: 1 | 2 | 3 | 4;
          prerequisites: string[];
        }>(
          `SELECT s.skill_key, s.skill_name, rs.target_level, rs.importance, rs.stage, rs.prerequisites
             FROM role_skills rs JOIN skills s ON s.skill_id = rs.skill_id
            WHERE rs.role_id = $1
            ORDER BY s.skill_key`,
          [current.role_id],
        )
      : Promise.resolve({ rows: [] }),
    current
      ? db.query<{ topic: string }>(
          "SELECT topic FROM topic_progress WHERE path_id = $1 AND done",
          [current.path_id],
        )
      : Promise.resolve({ rows: [] }),
  ]);

  const verified: DashboardInput["verified"] = Object.fromEntries(
    verifiedRows.rows.map((r) => [r.skill_key, r.verified_level]),
  );
  const roleSkills: RoleSkillRow[] = roleSkillRows.rows.map((r) => ({
    skillKey: r.skill_key,
    skillName: r.skill_name,
    targetLevel: r.target_level,
    importance: r.importance,
    stage: r.stage,
    prerequisites: r.prerequisites,
  }));

  // Outlines are cached per skill, verified level and prompt version (DT-05).
  const pathSkills = current ? roleSkills.map((s) => s.skillKey) : foundation.map((s) => s.skillKey);
  const outlineRows = await db.query<{ skill_key: string; topics: unknown }>(
    `SELECT o.skill_key, o.topics
       FROM topic_outlines o
       JOIN unnest($1::text[], $2::int[]) AS k(skill_key, verified_level)
         ON o.skill_key = k.skill_key AND o.verified_level = k.verified_level
      WHERE o.prompt_version = $3`,
    [pathSkills, pathSkills.map((key) => verified[key] ?? 0), env.promptVersion],
  );
  // fromEntries defines own keys, so even a "__proto__" skill key stays an ordinary entry.
  const outlines: DashboardInput["outlines"] = Object.fromEntries(
    outlineRows.rows.flatMap((row) => {
      const topics = parseOutlineTopics(row.topics);
      return topics ? [[row.skill_key, topics] as const] : [];
    }),
  );

  return buildDashboard({
    pathId: current?.path_id ?? null,
    role: current ? { roleId: current.role_id, name: current.role_name } : null,
    roleSkills,
    foundationSkills: foundation,
    verified,
    outlines,
    doneTopics: new Set(doneRows.rows.map((r) => r.topic)),
  });
}

/** GET /learning/dashboard: the learner's newest path, or the Foundation view without one. */
export async function getDashboard(db: Db, studentId: string): Promise<DashboardView> {
  await assertLearner(db, studentId);
  const { rows } = await db.query<PathRow>(
   `SELECT ${PATH_COLUMNS}
   JOIN student_profile sp ON sp.user_id = lp.student_id
  WHERE lp.student_id = $1
    AND sp.target_role = r.role_name
  ORDER BY lp.created_at DESC, lp.path_id DESC
  LIMIT 1`,
    [studentId],
  );
  return compose(db, studentId, rows[0] ?? null);
}

/** GET /path/:pathId: 404 for an unknown or malformed id, 403 for another learner's path (NFR-13). */
export async function getPathDashboard(db: Db, studentId: string, pathId: string): Promise<DashboardView> {
  await assertLearner(db, studentId);
  if (!pathIdSchema.safeParse(pathId).success) throw notFound("Path not found");
  const { rows } = await db.query<PathRow>(`SELECT ${PATH_COLUMNS} WHERE lp.path_id = $1`, [pathId]);
  const current = rows[0];
  if (!current) throw notFound("Path not found");
  if (current.student_id !== studentId) throw forbidden();
  return compose(db, studentId, current);
}

/** GET /path: the learner's paths, newest first. */
export async function listPaths(db: Db, studentId: string): Promise<PathSummary[]> {
  await assertLearner(db, studentId);
  const { rows } = await db.query<PathRow>(
    `SELECT ${PATH_COLUMNS} WHERE lp.student_id = $1 ORDER BY lp.created_at DESC, lp.path_id DESC`,
    [studentId],
  );
  return rows.map((r) => ({
    pathId: r.path_id,
    roleId: r.role_id,
    role: r.role_name,
    createdAt: r.created_at.toISOString(),
  }));
}
