
// import { describe, expect, it } from "vitest";
// import path from "node:path";
// import { loadRoleSeeds, validateSeed } from "../db/seed";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { env } from "../config/env";
import { loadRoleSeeds, validateSeed, validateSyllabusMapping } from "../db/seed";

const fixturesDir = path.resolve(
  process.cwd(),
  "src",
  "tests",
  "fixtures",
  "role-seeds",
);

describe("role seed files (DT-02)", () => {
  it("rejects target level 2.5", () => {
    expect(() =>
      validateSeed({
        role: "Broken",
        skills: [{ skillKey: "python", targetLevel: 2.5, importance: 1, stage: 1, prerequisites: [] }],
      }),
    ).toThrow(/target level/i);
  });

  it('rejects target level "2" as a string', () => {
    expect(() =>
      validateSeed({
        role: "Broken",
        skills: [{ skillKey: "python", targetLevel: "2", importance: 1, stage: 1, prerequisites: [] }],
      }),
    ).toThrow(/target level/i);
  });

  it("rejects a skill that lists itself as a prerequisite", () => {
    expect(() =>
      validateSeed({
        role: "Broken",
        skills: [{ skillKey: "python", targetLevel: 1, importance: 1, stage: 1, prerequisites: ["python"] }],
      }),
    ).toThrow(/loop/i);
  });

  it("rejects an empty skills list", () => {
    expect(() => validateSeed({ role: "Broken", skills: [] })).toThrow(/at least one skill/i);
  });

  it("rejects prerequisites that are not an array", () => {
    expect(() =>
      validateSeed({
        role: "Broken",
        skills: [{ skillKey: "python", targetLevel: 1, importance: 1, stage: 1, prerequisites: "sql" }],
      }),
    ).toThrow(/prerequisites/i);
  });

  it.each(["Python", "data analysis"])("rejects invalid skill key: %s", (skillKey) => {
    expect(() =>
      validateSeed({
        role: "Broken",
        skills: [{ skillKey, targetLevel: 1, importance: 1, stage: 1, prerequisites: [] }],
      }),
    ).toThrow(/skill key format/i);
  });

  it("loads all seven Phase 1 roles", () => {
    const roles = loadRoleSeeds();
    expect(roles).toHaveLength(7);
    expect(roles.some((r) => r.role === "DevOps Engineer")).toBe(true);
  });

  it("rejects prerequisite loops", () => {
    expect(() =>
      validateSeed({
        role: "Broken",
        skills: [
          { skillKey: "a", targetLevel: 1, importance: 1, stage: 1, prerequisites: ["b"] },
          { skillKey: "b", targetLevel: 1, importance: 1, stage: 1, prerequisites: ["a"] },
        ],
      }),
    ).toThrow(/loop/i);
  });

  it("loads the valid fixture", () => {
    const roles = loadRoleSeeds(path.join(fixturesDir, "good"));
    expect(roles).toHaveLength(1);
    expect(roles[0].role).toBe("Test Analyst");
    expect(roles[0].skills).toHaveLength(2);
  });

  it.each([
    "duplicate-skill-key",
    "invalid-target-level",
    "invalid-importance",
    "invalid-stage",
    "missing-prerequisite",
    "later-stage-prerequisite",
    "prerequisite-loop",
    "missing-field",
  ])("rejects the entire %s fixture", (fixture) => {
    const directory = path.join(fixturesDir, "bad", fixture);
    expect(() => loadRoleSeeds(directory)).toThrow();
  });

  it("rejects duplicate role names across files", () => {
    const directory = path.join(fixturesDir, "bad", "duplicate-role");
    expect(() => loadRoleSeeds(directory)).toThrow(/duplicate role/i);
  });

  it("rejects a non-string role name", () => {
    expect(() =>
      validateSeed({ role: 123, skills: [] }),
    ).toThrow(/non-empty 'role' string/i);
  });

  it("rejects a whitespace-only role name", () => {
    expect(() =>
      validateSeed({ role: "   ", skills: [] }),
    ).toThrow(/non-empty 'role' string/i);
  });
});

// describe block 
describe("syllabus mapping (FR-A07 / DT-03)", () => {
  const realRoles = loadRoleSeeds();

  it("validates the real db/seeds/syllabus_mapping.json against loadRoleSeeds()", () => {
    const filePath = path.join(env.repoRoot, "db", "seeds", "syllabus_mapping.json");
    const entries = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    expect(() => validateSyllabusMapping(entries, realRoles)).not.toThrow();
  });

  it("rejects non-array input", () => {
    expect(() => validateSyllabusMapping({ collegeSubject: "DBMS" }, realRoles)).toThrow(/array/i);
  });

  it("rejects an entry missing collegeSubject, skillKey, or startingLevel", () => {
    expect(() =>
      validateSyllabusMapping([{ collegeSubject: "  ", skillKey: "sql", startingLevel: 1 }], realRoles),
    ).toThrow(/collegeSubject/i);

    expect(() =>
      validateSyllabusMapping([{ collegeSubject: "DBMS", skillKey: "", startingLevel: 1 }], realRoles),
    ).toThrow(/skillKey/i);

    expect(() =>
      validateSyllabusMapping([{ collegeSubject: "DBMS", skillKey: "sql" }], realRoles),
    ).toThrow(/startingLevel/i);
  });

  it("rejects startingLevel other than 1", () => {
    expect(() =>
      validateSyllabusMapping(
        [{ collegeSubject: "DBMS", skillKey: "sql", startingLevel: 2 }],
        realRoles,
      ),
    ).toThrow(/startingLevel/i);
  });

  it("rejects an unknown skillKey not present in any role", () => {
    expect(() =>
      validateSyllabusMapping(
        [{ collegeSubject: "Software Engineering", skillKey: "software_development", startingLevel: 1 }],
        realRoles,
      ),
    ).toThrow(/unknown skillKey/i);
  });

  it("rejects duplicate collegeSubject (trimmed, case-insensitive)", () => {
    expect(() =>
      validateSyllabusMapping(
        [
          { collegeSubject: "Operating Systems", skillKey: "linux", startingLevel: 1 },
          { collegeSubject: "  operating systems  ", skillKey: "linux", startingLevel: 1 },
        ],
        realRoles,
      ),
    ).toThrow(/duplicate collegeSubject/i);
  });
});
