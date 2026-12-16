import type { Level } from "@ai-mentor/shared";
import jwt from "jsonwebtoken";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { env } from "../config/env";
import {
  buildPath,
  foundationPath,
  reasonFor,
  skillGaps,
  type PathRoleSkill,
} from "../modules/path/path.logic";

const skill = (
  skillKey: string,
  targetLevel: Level,
  importance: 1 | 2 | 3,
  prerequisites: string[] = [],
  skillName = skillKey,
): PathRoleSkill => ({ skillKey, skillName, targetLevel, importance, stage: 1, prerequisites });

const devops: PathRoleSkill[] = [
  skill("linux", 2, 3, [], "Linux"),
  skill("python", 2, 2, [], "Python"),
  skill("docker", 3, 3, ["linux"], "Docker"),
];
const keys = (items: Array<{ skillKey: string }>) => items.map((i) => i.skillKey);

describe("gaps (FR-B01 to FR-B03)", () => {
  it("gap is target minus verified: 3 minus 1 gives 2", () => {
    const [docker] = skillGaps([skill("docker", 3, 3)], { docker: 1 });
    expect(docker.gap).toBe(2);
  });

  it("a verified level above the target gives gap 0, so the skill is proven and left out", () => {
    expect(skillGaps([skill("docker", 2, 3)], { docker: 3 })).toEqual([]);
  });

  it("a claimed skill with no passed quiz counts as level 0 (FR-B02)", () => {
    const [item] = skillGaps([skill("docker", 3, 3)], { docker: null });
    expect(item.gap).toBe(3);
    expect(item.verifiedLevel).toBe(0);
  });

  it("a skill key such as constructor does not read Object.prototype", () => {
    const [item] = skillGaps([skill("constructor", 2, 1)], {});
    expect(item.gap).toBe(2);
  });
});

describe("path length and proven skills (FR-B03, FR-B05)", () => {
  it("path length equals the number of skills with a gap above 0", () => {
    const path = buildPath("DevOps Engineer", devops, { python: 2 });
    expect(path).toHaveLength(2);
    expect(keys(path)).not.toContain("python");
  });

  it("positions run 1, 2, 3 in path order", () => {
    expect(buildPath("DevOps Engineer", devops, {}).map((i) => i.position)).toEqual([1, 2, 3]);
  });
});

describe("path order (FR-B06, FR-B07)", () => {
  it("a skill never comes before its prerequisite", () => {
    const path = buildPath("DevOps Engineer", devops, {});
    expect(keys(path).indexOf("linux")).toBeLessThan(keys(path).indexOf("docker"));
  });

  it("a proven prerequisite does not block its dependant", () => {
    const path = buildPath("DevOps Engineer", devops, { linux: 2 });
    expect(keys(path)).toEqual(["docker", "python"]);
  });

  it("a prerequisite goes first even when the dependant has the larger gap", () => {
    const path = buildPath("DevOps Engineer", devops, { linux: 1 });
    expect(keys(path)).toEqual(["linux", "docker", "python"]);
  });

  it("ready skills sort by importance, then gap, then skill key", () => {
    const flat = [skill("a", 3, 2), skill("b", 1, 2), skill("c", 2, 3), skill("d", 3, 2)];
    expect(keys(buildPath("Any", flat, {}))).toEqual(["c", "a", "d", "b"]);
  });

  it("equal importance and equal gap break the tie by skill key A to Z", () => {
    const tied = [skill("zeta", 2, 2), skill("alpha", 2, 2), skill("mid", 2, 2)];
    expect(keys(buildPath("Any", tied, {}))).toEqual(["alpha", "mid", "zeta"]);
  });

  it("a prerequisite cycle is reported instead of silently dropping skills", () => {
    const cycle = [skill("a", 2, 2, ["b"]), skill("b", 2, 2, ["a"])];
    expect(() => buildPath("Any", cycle, {})).toThrow(/cycle/i);
  });
});

describe("determinism (FR-B08)", () => {
  it("the same levels and seeds give the identical path across 100 runs", () => {
    const first = JSON.stringify(buildPath("DevOps Engineer", devops, { linux: 1 }));
    for (let run = 0; run < 100; run += 1) {
      expect(JSON.stringify(buildPath("DevOps Engineer", [...devops].reverse(), { linux: 1 }))).toBe(first);
    }
  });

  it("does not change its inputs", () => {
    const input = structuredClone(devops);
    buildPath("DevOps Engineer", input, { linux: 1 });
    expect(input).toEqual(devops);
  });
});

describe("one-line reason (FR-B10)", () => {
  it("names the skill, role, target, current level, gap and what it unlocks", () => {
    const path = buildPath("DevOps Engineer", devops, { linux: 1 });
    expect(path[0].reason).toBe(
      "Linux: needed for DevOps Engineer at Intermediate; you are at Beginner (gap 1). Unlocks Docker.",
    );
  });

  it("leaves out the last sentence when nothing depends on the skill", () => {
    const path = buildPath("DevOps Engineer", devops, {});
    const python = path.find((i) => i.skillKey === "python");
    expect(python?.reason).toBe(
      "Python: needed for DevOps Engineer at Intermediate; you are at None (gap 2).",
    );
    expect(python?.reason).not.toContain("Unlocks");
  });

  it("does not claim to unlock a skill that is already proven and not on the path", () => {
    const path = buildPath("DevOps Engineer", devops, { docker: 3 });
    expect(path.find((i) => i.skillKey === "linux")?.reason).not.toContain("Unlocks");
  });

  it("lists several dependants in path order", () => {
    const skills = [skill("linux", 2, 3, [], "Linux"), skill("docker", 2, 3, ["linux"], "Docker"), skill("shell", 1, 1, ["linux"], "Shell")];
    expect(buildPath("Any", skills, {})[0].reason).toContain("Unlocks Docker, Shell.");
  });

  it("uses the skill key when no display name is given", () => {
    expect(reasonFor({ skillKey: "git", gap: 1, targetLevel: 1, verifiedLevel: 0 }, "Backend", [])).toBe(
      "git: needed for Backend at Beginner; you are at None (gap 1).",
    );
  });
});

describe("undecided learner (FR-B14)", () => {
  const foundation = [
    { skillKey: "python_basics", skillName: "Python basics" },
    { skillKey: "git_github", skillName: "Git and GitHub" },
    { skillKey: "sql", skillName: "SQL" },
    { skillKey: "linux_cli", skillName: "Linux CLI" },
    { skillKey: "rest_apis", skillName: "REST APIs" },
    { skillKey: "networking", skillName: "Networking" },
  ];

  it("gets the six Foundation skills in seed order, with the learner's level", () => {
    const path = foundationPath(foundation, { sql: 2 });
    expect(path).toHaveLength(6);
    expect(keys(path)).toEqual(foundation.map((s) => s.skillKey));
    expect(path[2].verifiedLevel).toBe(2);
    expect(path[0].verifiedLevel).toBe(0);
  });
});

describe("POST /api/v1/path/generate (FR-B05, no AI call)", () => {
  const app = createApp();
  const token = jwt.sign(
    { sub: "11111111-1111-4111-8111-111111111111", email: "t@example.com", role: "learner" },
    env.jwtSecret,
  );

  it("rejects a request without a token with 401", async () => {
    const response = await request(app).post("/api/v1/path/generate").send({});
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects an invalid token with 401", async () => {
    const response = await request(app)
      .post("/api/v1/path/generate")
      .set("Authorization", "Bearer not-a-token")
      .send({});
    expect(response.status).toBe(401);
  });

  it("rejects a roleId that is not a UUID with 400 before any database call", async () => {
    const response = await request(app)
      .post("/api/v1/path/generate")
      .set("Authorization", `Bearer ${token}`)
      .send({ roleId: "devops" });
    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  it("rejects unknown body fields, so a forged level cannot be sent", async () => {
    const response = await request(app)
      .post("/api/v1/path/generate")
      .set("Authorization", `Bearer ${token}`)
      .send({ verifiedLevels: { docker: 3 } });
    expect(response.status).toBe(400);
  });
});
