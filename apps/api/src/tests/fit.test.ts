
import type { RoleSkill } from "@ai-mentor/shared";
import { describe, expect, it } from "vitest";
import { computeFit, rankRoles } from "../modules/roles/fit";

const skills: RoleSkill[] = [
  { skillKey: "linux", targetLevel: 2, importance: 3, stage: 1, prerequisites: [] },
  { skillKey: "python", targetLevel: 2, importance: 1, stage: 1, prerequisites: [] },
];

describe("role fit (FR-B12, FR-B13)", () => {
  it("returns 0 for no verified skills and 100 when all targets are met", () => {
    expect(computeFit({}, skills)).toBe(0);
    expect(computeFit({ linux: 2, python: 2 }, skills)).toBe(100);
  });

  it("weights by importance and caps at the target", () => {
    expect(computeFit({ linux: 3, python: 0 }, skills)).toBe(75);
  });

  it("ranks the highest-fit role first", () => {
    const ranked = rankRoles({ linux: 2 }, [
      {
        role: { roleId: "devops", roleName: "DevOps Engineer", description: "" },
        skills,
      },
      {
        role: { roleId: "data", roleName: "Data Analyst", description: "" },
        skills: [{ ...skills[0], skillKey: "sql" }],
      },
    ]);

    expect(ranked[0].title).toBe("DevOps Engineer");
    expect(ranked[0].fitPercent).toBeGreaterThan(ranked[1].fitPercent);
  });

  it("uses alphabetical role name when fit percentages are equal", () => {
    const ranked = rankRoles({}, [
      {
        role: { roleId: "software", roleName: "Software Engineer", description: "" },
        skills,
      },
      {
        role: { roleId: "data", roleName: "Data Analyst", description: "" },
        skills,
      },
    ]);

    expect(ranked.map((role) => role.title)).toEqual([
      "Data Analyst",
      "Software Engineer",
    ]);
  });

  it("returns 100 when every target level is achieved", () => {
    expect(computeFit({ linux: 2, python: 2 }, skills)).toBe(100);
  });

  it("returns 0 when the role has no skills", () => {
    expect(computeFit({}, [])).toBe(0);
  });
});
