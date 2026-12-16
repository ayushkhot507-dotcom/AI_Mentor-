import fs from "node:fs";
import path from "node:path";
import type { RoleSkill } from "@ai-mentor/shared";
import { env } from "../config/env";
import { query } from "./pool";
import { loadRoleSeeds } from "./seed";

/** Loads role seed files into PostgreSQL once per process, idempotently (FR-A03, DT-02). */

export interface RoleSkillRow extends RoleSkill {
  skillName: string;
}

let ready: Promise<void> | null = null;

export function ensureCatalog(): Promise<void> {
  if (!ready) ready = populate().catch((error) => { ready = null; throw error; });
  return ready;
}

function displayName(key: string): string {
  return key.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

async function upsertSkill(skillKey: string, skillName?: string): Promise<string> {
  const rows = await query<{ skill_id: string }>(
    `INSERT INTO skills (skill_key, skill_name) VALUES ($1, $2)
     ON CONFLICT (skill_key) DO UPDATE SET skill_name = EXCLUDED.skill_name
     RETURNING skill_id`,
    [skillKey, skillName ?? displayName(skillKey)],
  );
  return rows[0].skill_id;
}

async function populate(): Promise<void> {
  for (const { role, skills } of loadRoleSeeds()) {
    const roles = await query<{ role_id: string }>(
      `INSERT INTO roles (role_name, description) VALUES ($1, $2)
       ON CONFLICT (role_name) DO UPDATE SET description = EXCLUDED.description
       RETURNING role_id`,
      [role, `${skills.length} skills`],
    );
    const roleId = roles[0].role_id;
    for (const skill of skills) {
      const skillId = await upsertSkill(skill.skillKey);
      await query(
        `INSERT INTO role_skills (role_id, skill_id, target_level, importance, stage, prerequisites)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (role_id, skill_id) DO UPDATE SET
           target_level = EXCLUDED.target_level, importance = EXCLUDED.importance,
           stage = EXCLUDED.stage, prerequisites = EXCLUDED.prerequisites`,
        [roleId, skillId, skill.targetLevel, skill.importance, skill.stage, skill.prerequisites],
      );
    }
  }

  const foundationPath = path.join(env.repoRoot, "db", "seeds", "foundation_skills.json");
  const foundation = JSON.parse(fs.readFileSync(foundationPath, "utf8")) as Array<{
    skillKey: string; skillName: string;
  }>;
  for (const skill of foundation) await upsertSkill(skill.skillKey, skill.skillName);
}

export async function skillIdForKey(skillKey: string): Promise<string> {
  await ensureCatalog();
  const rows = await query<{ skill_id: string }>("SELECT skill_id FROM skills WHERE skill_key = $1", [skillKey]);
  if (!rows.length) throw new Error(`Unknown skill: ${skillKey}`);
  return rows[0].skill_id;
}

export async function roleSkills(roleId: string): Promise<RoleSkillRow[]> {
  await ensureCatalog();
  const rows = await query<{
    skill_key: string; skill_name: string; target_level: RoleSkill["targetLevel"];
    importance: RoleSkill["importance"]; stage: RoleSkill["stage"]; prerequisites: string[];
  }>(
    `SELECT s.skill_key, s.skill_name, rs.target_level, rs.importance, rs.stage, rs.prerequisites
       FROM role_skills rs JOIN skills s ON s.skill_id = rs.skill_id
      WHERE rs.role_id = $1 ORDER BY s.skill_key`,
    [roleId],
  );
  return rows.map((row) => ({
    skillKey: row.skill_key, skillName: row.skill_name, targetLevel: row.target_level,
    importance: row.importance, stage: row.stage, prerequisites: row.prerequisites,
  }));
}
