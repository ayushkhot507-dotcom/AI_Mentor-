import fs from "node:fs";
import path from "node:path";
import type { Level, RoleSkill } from "@ai-mentor/shared";
import { env } from "../config/env";

export interface RoleSeedFile {
  role: string;
  skills: RoleSkill[];
}

const roleSeedsDir = path.join(env.repoRoot, "db", "seeds", "roles");

/** Load and validate every role seed file (DT-02). An invalid file is rejected whole. */
export function loadRoleSeeds(dir: string = roleSeedsDir): RoleSeedFile[] {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  const roles = new Set<string>();
  const result: RoleSeedFile[] = [];

  for (const file of files) {
    const seed = validateSeed(
      JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as unknown,
    );

    const roleName = seed.role.trim().toLowerCase();

    if (roles.has(roleName)) {
      throw new Error(`Duplicate role name: ${seed.role}`);
    }

    roles.add(roleName);
    result.push(seed);
  }

  return result;
}
export function validateSeed(input: unknown): RoleSeedFile {
  const seed = input as { role?: string; skills?: unknown[] };
  if (
    typeof seed.role !== "string" ||
    !seed.role.trim() ||
    !Array.isArray(seed.skills)
  ) {
    throw new Error("Seed file must contain a non-empty 'role' string and a 'skills' array");
  }

  if (seed.skills.length === 0) {
    throw new Error("Role must contain at least one skill");
  }

  // Seed files use snake_case; accept camelCase too so tests can build fixtures.
  const skills = seed.skills.map((raw) => {
    const r = raw as Record<string, unknown>;
    return {
      skillKey: r.skill_key ?? r.skillKey,
      targetLevel: r.target_level ?? r.targetLevel,
      importance: r.importance,
      stage: r.stage,
      prerequisites: r.prerequisites,
    } as RoleSkill;
  });

  const keys = new Set<string>();
  for (const skill of skills) {
    if (!skill.skillKey || keys.has(skill.skillKey)) {
      throw new Error(`Duplicate or missing skill key in role ${seed.role}`);
    }
    if (!/^[a-z][a-z0-9_]*$/.test(skill.skillKey)) {
      throw new Error(`Invalid skill key format: ${skill.skillKey}`);
    }
    keys.add(skill.skillKey);
    if (!isLevel(skill.targetLevel)) throw new Error(`Invalid target level for ${skill.skillKey}`);
    if (![1, 2, 3].includes(skill.importance)) throw new Error(`Invalid importance for ${skill.skillKey}`);
    if (![1, 2, 3, 4].includes(skill.stage)) throw new Error(`Invalid stage for ${skill.skillKey}`);
    if (!Array.isArray(skill.prerequisites)) throw new Error(`Invalid prerequisites for ${skill.skillKey}`);
  }
  for (const skill of skills) {
    for (const prereq of skill.prerequisites) {
      if (!keys.has(prereq)) throw new Error(`Unknown prerequisite ${prereq} in role ${seed.role}`);
    }
    if (skill.prerequisites.some((p) => findStage(skills, p) > skill.stage)) {
      throw new Error(`Skill ${skill.skillKey} is staged before its prerequisite`);
    }
  }
  assertNoCycles(skills);
  return { role: seed.role, skills };
}

function findStage(skills: RoleSkill[], key: string): number {
  return skills.find((s) => s.skillKey === key)?.stage ?? 0;
}

function isLevel(value: unknown): value is Level {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 3;
}

function assertNoCycles(skills: RoleSkill[]): void {
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (key: string): void => {
    if (visiting.has(key)) throw new Error(`Prerequisite loop at ${key}`);
    if (done.has(key)) return;
    visiting.add(key);
    for (const p of skills.find((s) => s.skillKey === key)?.prerequisites ?? []) visit(p);
    visiting.delete(key);
    done.add(key);
  };
  skills.forEach((s) => visit(s.skillKey));
}

/** Validate college syllabus subject mappings (FR-A07 / DT-03). */
export function validateSyllabusMapping(
  entries: unknown,
  roles: RoleSeedFile[],
): void {
  if (!Array.isArray(entries)) {
    throw new Error("Syllabus mapping must be an array");
  }

  const validSkillKeys = new Set<string>();
  for (const role of roles) {
    for (const skill of role.skills) {
      validSkillKeys.add(skill.skillKey);
    }
  }

  const seenSubjects = new Set<string>();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`Syllabus mapping entry ${i} must be an object`);
    }

    const { collegeSubject, skillKey, startingLevel } = entry as Record<
      string,
      unknown
    >;

    if (typeof collegeSubject !== "string" || collegeSubject.trim().length === 0) {
      throw new Error(
        `Syllabus mapping entry ${i} is missing a non-empty collegeSubject`,
      );
    }

    if (typeof skillKey !== "string" || skillKey.trim().length === 0) {
      throw new Error(
        `Syllabus mapping entry "${collegeSubject}" is missing a valid skillKey`,
      );
    }

    if (startingLevel !== 1) {
      throw new Error(
        `Syllabus mapping entry "${collegeSubject}" must have startingLevel 1`,
      );
    }

    if (!validSkillKeys.has(skillKey)) {
      throw new Error(
        `Syllabus mapping entry "${collegeSubject}" references unknown skillKey: ${skillKey}`,
      );
    }

    const normalizedSubject = collegeSubject.trim().toLowerCase();
    if (seenSubjects.has(normalizedSubject)) {
      throw new Error(
        `Duplicate collegeSubject in syllabus mapping: ${collegeSubject}`,
      );
    }
    seenSubjects.add(normalizedSubject);
  }
}
