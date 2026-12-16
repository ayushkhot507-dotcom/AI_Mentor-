import type { Level, PathItem, RoleSkill } from "@ai-mentor/shared";
import type { VerifiedLevels } from "../roles/fit";
import { gapFor } from "./ordering";

/**
 * Gap and path rules (FR-B01 to FR-B08, FR-B10, FR-B14).
 * Pure functions: no database, no AI call, same input gives the same path.
 */

export const LEVEL_NAMES: Record<Level, string> = {
  0: "None",
  1: "Beginner",
  2: "Intermediate",
  3: "Advanced",
};

export interface PathRoleSkill extends RoleSkill {
  /** Display name for the reason line; the skill key is used when it is missing. */
  skillName?: string;
}

/** A path item with its ordered position. */
export type PathPlanItem = PathItem & { position: number };

export interface FoundationPathItem {
  position: number;
  skillKey: string;
  verifiedLevel: Level;
  reason: string;
}

const levelOf = (verified: VerifiedLevels, skillKey: string): Level =>
  (Object.hasOwn(verified, skillKey) ? verified[skillKey] : null) ?? 0;

/** Plain code-point compare, so "A to Z" never depends on the server's locale (FR-B07). */
const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * FR-B01 to FR-B03: gap = max(0, target - verified). An unverified claim counts as 0,
 * and a skill with gap 0 is proven and stays out of the path.
 */
export function skillGaps(
  roleSkills: PathRoleSkill[],
  verified: VerifiedLevels,
): Array<PathRoleSkill & { gap: number; verifiedLevel: Level }> {
  return roleSkills
    .map((skill) => ({
      ...skill,
      verifiedLevel: levelOf(verified, skill.skillKey),
      gap: gapFor(skill.targetLevel, levelOf(verified, skill.skillKey)),
    }))
    .filter((skill) => skill.gap > 0);
}

/** FR-B10: one line built from stored data. The last sentence is left out with no dependant. */
export function reasonFor(
  item: { skillKey: string; gap: number; targetLevel: Level; verifiedLevel: Level; skillName?: string },
  roleName: string,
  dependants: string[],
): string {
  const name = item.skillName ?? item.skillKey;
  const base =
    `${name}: needed for ${roleName} at ${LEVEL_NAMES[item.targetLevel]}; ` +
    `you are at ${LEVEL_NAMES[item.verifiedLevel]} (gap ${item.gap}).`;
  return dependants.length > 0 ? `${base} Unlocks ${dependants.join(", ")}.` : base;
}

/**
 * FR-B05 to FR-B07: one item per skill with a positive gap. A skill never comes before a
 * prerequisite that is still on the path. A proven prerequisite does not block it (FR-B06).
 * Among skills that are ready: importance high first, then gap large first, then skill key A to Z.
 */
export function buildPath(
  roleName: string,
  roleSkills: PathRoleSkill[],
  verified: VerifiedLevels,
): PathPlanItem[] {
  const remaining = skillGaps(roleSkills, verified);
  const nameOf = new Map(roleSkills.map((s) => [s.skillKey, s.skillName ?? s.skillKey]));
  const ordered: typeof remaining = [];

  while (remaining.length > 0) {
    const pending = new Set(remaining.map((s) => s.skillKey));
    const ready = remaining.filter((s) => !s.prerequisites.some((p) => p !== s.skillKey && pending.has(p)));
    if (ready.length === 0) {
      throw new Error(`Prerequisite cycle between: ${[...pending].sort(byKey).join(", ")}`);
    }
    ready.sort((a, b) => b.importance - a.importance || b.gap - a.gap || byKey(a.skillKey, b.skillKey));
    ordered.push(ready[0]);
    remaining.splice(remaining.indexOf(ready[0]), 1);
  }

  return ordered.map((item, index) => {
    const dependants = ordered
      .filter((other) => other.prerequisites.includes(item.skillKey))
      .map((other) => nameOf.get(other.skillKey) ?? other.skillKey);
    return {
      position: index + 1,
      skillKey: item.skillKey,
      gap: item.gap,
      targetLevel: item.targetLevel,
      verifiedLevel: item.verifiedLevel,
      importance: item.importance,
      stage: item.stage,
      prerequisites: item.prerequisites,
      reason: reasonFor({ ...item, skillName: nameOf.get(item.skillKey) }, roleName, dependants),
    };
  });
}

/** FR-B14: a learner with no role gets the six Foundation skills, in the order of the seed file. */
export function foundationPath(
  foundation: Array<{ skillKey: string; skillName: string }>,
  verified: VerifiedLevels,
): FoundationPathItem[] {
  return foundation.map((skill, index) => {
    const level = levelOf(verified, skill.skillKey);
    return {
      position: index + 1,
      skillKey: skill.skillKey,
      verifiedLevel: level,
      reason: `${skill.skillName}: a Foundation skill for every role; you are at ${LEVEL_NAMES[level]}.`,
    };
  });
}
