
import type { Level } from "@ai-mentor/shared";
import type { QueryResultRow } from "pg";
import { ensureCatalog, roleSkills } from "../../db/catalog";
import { query } from "../../db/pool";
import { badRequest } from "../../errors";
import { rankRoles, type VerifiedLevels } from "./fit";

interface RoleRow extends QueryResultRow {
  role_id: string;
  role_name: string;
  description: string;
}

interface SkillLevelRow extends QueryResultRow {
  skill_key: string;
  declared_level: Level | null;
  verified_level: Level | null;
  quiz_attempted: boolean;
}

/** Fit uses self-rated levels before quizzes and verified levels after them (FR-B12, FR-B16). */
export async function suggestRoles(userId: string) {
  await ensureCatalog();

  const [roles, skillLevels] = await Promise.all([
    query<RoleRow>(
      "SELECT role_id, role_name, description FROM roles ORDER BY role_name",
    ),
    query<SkillLevelRow>(
      `SELECT s.skill_key,
              ss.declared_level,
              ss.verified_level,
              EXISTS (
                SELECT 1
                FROM quiz_results qr
                WHERE qr.student_id = $1
                  AND qr.skill_id = s.skill_id
                  AND qr.submitted_at IS NOT NULL
                  AND qr.quiz_mode <> 'lesson_check'
              ) AS quiz_attempted
         FROM skills s
         LEFT JOIN student_skills ss
           ON ss.skill_id = s.skill_id
          AND ss.student_id = $1`,
      [userId],
    ),
  ]);

  const levels: VerifiedLevels = Object.fromEntries(
    skillLevels.map((row) => [
      row.skill_key,
      row.quiz_attempted
        ? row.verified_level
        : row.declared_level,
    ]),
  );

  const ranked = rankRoles(
    levels,
    await Promise.all(
      roles.map(async (role) => ({
        role: {
          roleId: role.role_id,
          roleName: role.role_name,
          description: role.description,
        },
        skills: await roleSkills(role.role_id),
      })),
    ),
  );

  return {
    suggestions: ranked.map((suggestion, index) => ({
      ...suggestion,
      bestFit: index === 0,
      fitPercent: Number.isFinite(suggestion.fitPercent)
        ? suggestion.fitPercent
        : 0,
    })),
  };
}

export async function selectRole(userId: string, roleId: string) {
  await ensureCatalog();

  if (roleId === "not_sure") {
    await query(
      `INSERT INTO student_profile (user_id, qualification, study_year, target_role)
       VALUES ($1, '', 1, 'not_sure')
       ON CONFLICT (user_id)
       DO UPDATE SET target_role = 'not_sure'`,
      [userId],
    );

    return { roleId: "not_sure", roleName: "Not sure yet" };
  }

  const roles = await query<RoleRow>(
    "SELECT role_id, role_name FROM roles WHERE role_id = $1",
    [roleId],
  );

  const role = roles[0];

  if (!role) {
    throw badRequest("That role does not exist", [{ field: "roleId" }]);
  }

  await query(
    `INSERT INTO student_profile (user_id, qualification, study_year, target_role)
     VALUES ($1, '', 1, $2)
     ON CONFLICT (user_id)
     DO UPDATE SET target_role = EXCLUDED.target_role`,
    [userId, role.role_name],
  );

  return { roleId: role.role_id, roleName: role.role_name };
}
