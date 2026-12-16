import type { PoolClient } from "pg";
import { getPool } from "../../db/pool";
import { loadRoleSeeds } from "../../db/seed";
import { ApiError, badRequest, notFound } from "../../errors";
import type { OnboardingInput, OnboardingUpdate } from "./onboarding.schema";

export const NOT_SURE = "not_sure";

/** Same slug rule as GET /roles, so the form can send back what it was given. */
export const roleSlug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** Turn a role slug into the role name used in the roles table. null means "not sure yet". */
function resolveRoleName(targetRole: string): string | null {
  if (targetRole === NOT_SURE) return null;
  const match = loadRoleSeeds().find((seed) => roleSlug(seed.role) === targetRole);
  if (!match) throw badRequest(`Unknown targetRole "${targetRole}"`, [{ field: "targetRole" }]);
  return match.role;
}

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const unique = (items: string[]): string[] => [...new Set(items)];

/** Save the learner's own level for each claimed skill (FR-A06). Verified levels are never touched. */
async function saveSkillClaims(
  client: PoolClient,
  userId: string,
  claims: { skillKey: string; claimedLevel: number }[],
): Promise<void> {
  if (claims.length === 0) return;
  const latest = new Map(claims.map((claim) => [claim.skillKey, claim.claimedLevel]));
  const keys = [...latest.keys()];
  const found = await client.query<{ skill_id: string; skill_key: string }>(
    "SELECT skill_id, skill_key FROM skills WHERE skill_key = ANY($1::text[])",
    [keys],
  );
  const ids = new Map(found.rows.map((row) => [row.skill_key, row.skill_id]));
  const missing = keys.filter((key) => !ids.has(key));
  if (missing.length > 0) {
    throw badRequest(
      "Unknown skill keys. If the skills table is empty, run the database seed first.",
      missing.map((skillKey) => ({ field: "skillKey", skillKey })),
    );
  }
  await client.query(
    `INSERT INTO student_skills (student_id, skill_id, declared_level)
     SELECT $1, t.skill_id, t.level FROM unnest($2::uuid[], $3::int[]) AS t(skill_id, level)
     ON CONFLICT (student_id, skill_id) DO UPDATE SET declared_level = EXCLUDED.declared_level`,
    [userId, keys.map((key) => ids.get(key)), keys.map((key) => latest.get(key))],
  );
}


/** Save the selected role while preserving learning-path history. */
async function saveTargetRole(
  client: PoolClient,
  userId: string,
  roleName: string | null,
): Promise<void> {
  await client.query(
    "UPDATE student_profile SET target_role = $2 WHERE user_id = $1",
    [userId, roleName ?? NOT_SURE],
  );

  if (roleName === null) return;

  const role = await client.query<{ role_id: string }>(
    "SELECT role_id FROM roles WHERE role_name = $1",
    [roleName],
  );

  if (role.rows.length === 0) {
    throw badRequest("Roles are not loaded in the database. Run the database seed first.", [
      { field: "targetRole" },
    ]);
  }

  const roleId = role.rows[0].role_id;

  const path = await client.query<{
    path_id: string;
    role_id: string;
    progress: number;
  }>(
    `SELECT path_id, role_id, progress
     FROM learning_path
     WHERE student_id = $1
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId],
  );

  if (path.rows.length === 0) {
    await client.query(
      "INSERT INTO learning_path (student_id, role_id) VALUES ($1, $2)",
      [userId, roleId],
    );
  } else if (path.rows[0].role_id !== roleId && path.rows[0].progress === 0) {
    await client.query(
      "UPDATE learning_path SET role_id = $1 WHERE path_id = $2",
      [roleId, path.rows[0].path_id],
    );
  } else if (path.rows[0].role_id !== roleId) {
    await client.query(
      "INSERT INTO learning_path (student_id, role_id) VALUES ($1, $2)",
      [userId, roleId],
    );
  }
}


const alreadyExists = () =>
  new ApiError(409, "PROFILE_EXISTS", "Profile already saved. Use PUT to change it");

export async function createForm(userId: string, input: OnboardingInput) {
  const roleName = resolveRoleName(input.targetRole);
  try {
    return await inTransaction(async (client) => {
      const inserted = await client.query<{ profile_id: string }>(
        `INSERT INTO student_profile (user_id, qualification, study_year, languages, syllabus_subjects, form_progress)
         VALUES ($1, $2, $3, $4, $5, 100)
         ON CONFLICT (user_id) DO NOTHING
         RETURNING profile_id`,
        [userId, input.qualification, input.yearOfStudy, unique(input.languagesAndTools), unique(input.syllabusSubjects)],
      );
      if (inserted.rows.length === 0) throw alreadyExists();
      await saveSkillClaims(client, userId, input.skillClaims);
      await saveTargetRole(client, userId, roleName);
      return { profileId: inserted.rows[0].profile_id, status: "saved", nextStep: "quiz" };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw alreadyExists();
    throw error;
  }
}

interface ProfileRow {
  profile_id: string;
  target_role: string;
  qualification: string;
  study_year: number;
  languages: string[];
  syllabus_subjects: string[];
  form_progress: number;
}

async function readForm(client: Pick<PoolClient, "query">, userId: string) {
  const profile = await client.query<ProfileRow>(
    `SELECT profile_id, target_role, qualification, study_year, languages, syllabus_subjects, form_progress
     FROM student_profile WHERE user_id = $1`,
    [userId],
  );
  if (profile.rows.length === 0) return null;
  const skills = await client.query<{ skill_key: string; declared_level: number }>(
    `SELECT k.skill_key, s.declared_level FROM student_skills s JOIN skills k USING (skill_id)
     WHERE s.student_id = $1 AND s.declared_level IS NOT NULL ORDER BY k.skill_key`,
    [userId],
  );
   const row = profile.rows[0];
  return {
    profileId: row.profile_id,
    qualification: row.qualification,
    yearOfStudy: row.study_year,
    targetRole: row.target_role === NOT_SURE ? null : roleSlug(row.target_role),
    languagesAndTools: row.languages,
    syllabusSubjects: row.syllabus_subjects,
    skillClaims: skills.rows.map((s) => ({ skillKey: s.skill_key, claimedLevel: s.declared_level })),
    formProgress: row.form_progress,
  };
}

export async function getForm(userId: string) {
  const form = await readForm(getPool(), userId);
  if (!form) throw notFound("No onboarding profile yet");
  return form;
}

/** Change some fields. Creates the profile if it does not exist yet and the required fields are sent. */
export async function updateForm(userId: string, patch: OnboardingUpdate) {
  const roleName = patch.targetRole === undefined ? null : resolveRoleName(patch.targetRole);
  return inTransaction(async (client) => {
    const existing = await client.query("SELECT 1 FROM student_profile WHERE user_id = $1 FOR UPDATE", [userId]);
    if (existing.rows.length === 0) {
      if (patch.qualification === undefined || patch.yearOfStudy === undefined) {
        throw badRequest("qualification and yearOfStudy are required to start a profile", [
          { field: "qualification" },
          { field: "yearOfStudy" },
        ]);
      }
      await client.query(
        `INSERT INTO student_profile (user_id, qualification, study_year, languages, syllabus_subjects, form_progress)
         VALUES ($1, $2, $3, $4, $5, 20)`,
        [userId, patch.qualification, patch.yearOfStudy, unique(patch.languagesAndTools ?? []), unique(patch.syllabusSubjects ?? [])],
      );
    } else {
      await client.query(
        `UPDATE student_profile SET
           qualification = COALESCE($2, qualification),
           study_year = COALESCE($3, study_year),
           languages = COALESCE($4, languages),
           syllabus_subjects = COALESCE($5, syllabus_subjects)
         WHERE user_id = $1`,
        [
          userId,
          patch.qualification ?? null,
          patch.yearOfStudy ?? null,
          patch.languagesAndTools ? unique(patch.languagesAndTools) : null,
          patch.syllabusSubjects ? unique(patch.syllabusSubjects) : null,
        ],
      );
    }
    if (patch.skillClaims) await saveSkillClaims(client, userId, patch.skillClaims);
   if (patch.targetRole !== undefined) {
  await saveTargetRole(client, userId, roleName);
}
    return (await readForm(client, userId))!;
  });
}
