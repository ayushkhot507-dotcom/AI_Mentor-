import type { Level } from "@ai-mentor/shared";
import type { Pool } from "pg";
import { badRequest, notFound, unauthorized } from "../../errors";
import { lockLearner } from "../../db/pool";
import { learnerIdSchema } from "../dashboard/dashboard.schema";
import { loadFoundationSkills } from "../dashboard/dashboard.service";
import {
  buildPath,
  foundationPath,
  type FoundationPathItem,
  type PathPlanItem,
  type PathRoleSkill,
} from "./path.logic";

/**
 * Builds or rebuilds the signed-in learner's path (FR-B05 to FR-B10, FR-B14). No AI call.
 * The ordered items are computed from role_skills and student_skills every time, so a
 * rebuild always reflects the latest verified levels. learning_path keeps one row per
 * learner: the chosen role and its progress.
 */

export interface GeneratedPath {
  pathId: string | null;
  role: string | null;
  items: PathPlanItem[];
  foundation: FoundationPathItem[];
}

type Db = Pick<Pool, "query">;

async function verifiedLevels(db: Db, studentId: string): Promise<Record<string, Level | null>> {
  const { rows } = await db.query<{ skill_key: string; verified_level: Level | null }>(
    `SELECT s.skill_key, ss.verified_level
       FROM student_skills ss JOIN skills s ON s.skill_id = ss.skill_id
      WHERE ss.student_id = $1`,
    [studentId],
  );
  return Object.fromEntries(rows.map((r) => [r.skill_key, r.verified_level]));
}

export async function generatePath(
  pool: Pool,
  studentId: string,
  roleId: string | null,
): Promise<GeneratedPath> {
  if (!learnerIdSchema.safeParse(studentId).success) throw unauthorized("Invalid or expired token");
  const user = await pool.query("SELECT 1 FROM users WHERE user_id = $1", [studentId]);
  if (!user.rowCount) throw unauthorized("This account no longer exists");

  const verified = await verifiedLevels(pool, studentId);
  // TODO: when onboarding stores the learner's target role, read it here and make roleId optional.

  // Undecided learner: no role, no learning_path row, the six Foundation skills (FR-B14).
  if (!roleId) {
    await pool.query("DELETE FROM learning_path WHERE student_id = $1", [studentId]);
    return { pathId: null, role: null, items: [], foundation: foundationPath(loadFoundationSkills(), verified) };
  }

  const role = await pool.query<{ role_name: string }>("SELECT role_name FROM roles WHERE role_id = $1", [roleId]);
  if (!role.rowCount) throw notFound("Role not found");

  const skills = await pool.query<{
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
    [roleId],
  );
  const roleSkills: PathRoleSkill[] = skills.rows.map((r) => ({
    skillKey: r.skill_key,
    skillName: r.skill_name,
    targetLevel: r.target_level,
    importance: r.importance,
    stage: r.stage,
    prerequisites: r.prerequisites,
  }));

  let items: PathPlanItem[];
  try {
    items = buildPath(role.rows[0].role_name, roleSkills, verified);
  } catch (error) {
    throw badRequest((error as Error).message);
  }

  // One path per learner. Same role: keep the row (and its topic progress). New role: replace it.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Two clicks at once would both see no path and insert two (Floor 0 race test).
    await lockLearner(client, studentId);
    await client.query("DELETE FROM learning_path WHERE student_id = $1 AND role_id <> $2", [studentId, roleId]);
    const existing = await client.query<{ path_id: string }>(
      "SELECT path_id FROM learning_path WHERE student_id = $1 AND role_id = $2 ORDER BY created_at DESC LIMIT 1",
      [studentId, roleId],
    );
    const pathId =
      existing.rows[0]?.path_id ??
      (
        await client.query<{ path_id: string }>(
          "INSERT INTO learning_path (student_id, role_id) VALUES ($1, $2) RETURNING path_id",
          [studentId, roleId],
        )
      ).rows[0].path_id;
    await client.query("COMMIT");
    return { pathId, role: role.rows[0].role_name, items, foundation: [] };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
