import jwt from "jsonwebtoken";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { env } from "../config/env";
import { closePool, query } from "../db/pool";

/**
 * T4-3: Changing role keeps verified levels.
 * Real-PostgreSQL integration tests. Run with RUN_PG_TESTS=1.
 */
const runPgTests = process.env.RUN_PG_TESTS === "1";
vi.setConfig({ testTimeout: 60_000 });
const app = createApp();
const created: string[] = [];

async function newLearner(): Promise<{ id: string; auth: string }> {
  const email = `role-change-${Math.random().toString(36).slice(2)}@example.com`;
  const rows = await query<{ user_id: string }>(
    "INSERT INTO users (email, login_provider) VALUES ($1, 'email') RETURNING user_id",
    [email],
  );
  const id = rows[0].user_id;
  created.push(id);
  const token = jwt.sign({ sub: id, email, role: "learner" }, env.jwtSecret, { expiresIn: "1h" });
  return { id, auth: `Bearer ${token}` };
}

interface RoleItem {
  roleId: string;
  roleName: string;
  skills: { skillKey: string; targetLevel: number }[];
}

async function findTwoRolesWithSharedSkill(auth: string): Promise<{
  roleA: RoleItem;
  roleB: RoleItem;
  sharedSkillKey: string;
  roleBTargetLevel: number;
}> {
  const res = await request(app).get("/api/v1/roles").set("Authorization", auth);
  expect(res.status).toBe(200);
  const roles = res.body.roles as RoleItem[];

  for (let i = 0; i < roles.length; i++) {
    for (let j = i + 1; j < roles.length; j++) {
      const skillsB = new Map(roles[j].skills.map((s) => [s.skillKey, s.targetLevel]));
      const shared = roles[i].skills.find((s) => (skillsB.get(s.skillKey) ?? 0) >= 2);
      if (shared) {
        return {
          roleA: roles[i],
          roleB: roles[j],
          sharedSkillKey: shared.skillKey,
          roleBTargetLevel: skillsB.get(shared.skillKey)!,
        };
      }
    }
  }
  throw new Error("Expected at least two seeded roles to share a skill with targetLevel >= 2");
}

async function setVerifiedLevel(userId: string, skillKey: string, level: number): Promise<void> {
  await query(
    `INSERT INTO student_skills (student_id, skill_id, declared_level, verified_level)
     SELECT $1, skill_id, $3, $3 FROM skills WHERE skill_key = $2
     ON CONFLICT (student_id, skill_id) DO UPDATE SET verified_level = EXCLUDED.verified_level`,
    [userId, skillKey, level],
  );
}

async function getVerifiedLevel(userId: string, skillKey: string): Promise<number | null> {
  const rows = await query<{ verified_level: number | null }>(
    `SELECT ss.verified_level
       FROM student_skills ss
       JOIN skills s ON s.skill_id = ss.skill_id
      WHERE ss.student_id = $1 AND s.skill_key = $2`,
    [userId, skillKey],
  );
  return rows[0]?.verified_level ?? null;
}

describe.skipIf(!runPgTests)("T4-3: changing role keeps verified levels", () => {
  afterAll(async () => {
    if (created.length) {
      await query("DELETE FROM users WHERE user_id = ANY($1::uuid[])", [created]);
    }
    await closePool();
  });

  it("keeps verified levels and excludes proven skills from the rebuilt path when changing role via POST /roles/select", async () => {
    const { id, auth } = await newLearner();
    const { roleA, roleB, sharedSkillKey } = await findTwoRolesWithSharedSkill(auth);

    const selectA = await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", auth)
      .send({ roleId: roleA.roleId });
    expect(selectA.status).toBe(200);

    // Level 3 is proven for any role (gap = 0)
    await setVerifiedLevel(id, sharedSkillKey, 3);

    const pathA = await request(app).post("/api/v1/path/generate").set("Authorization", auth).send({});
    expect(pathA.status).toBe(200);
    expect(pathA.body.role).toBe(roleA.roleName);

    // Switch to Role B
    const selectB = await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", auth)
      .send({ roleId: roleB.roleId });
    expect(selectB.status).toBe(200);

    expect(await getVerifiedLevel(id, sharedSkillKey)).toBe(3);

    // Rebuilt path for Role B must omit the proven shared skill (gap = 0)
    const pathB = await request(app).post("/api/v1/path/generate").set("Authorization", auth).send({});
    expect(pathB.status).toBe(200);
    expect(pathB.body.role).toBe(roleB.roleName);
    expect(
      pathB.body.items.find((item: { skillKey: string }) => item.skillKey === sharedSkillKey),
    ).toBeUndefined();

    // Switching back to Role A still preserves verified level
    const backToA = await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", auth)
      .send({ roleId: roleA.roleId });
    expect(backToA.status).toBe(200);
    expect(await getVerifiedLevel(id, sharedSkillKey)).toBe(3);
  });

  it("applies partial verified levels (gap = target - verified) on the new role path", async () => {
    const { id, auth } = await newLearner();
    const { roleA, roleB, sharedSkillKey, roleBTargetLevel } = await findTwoRolesWithSharedSkill(auth);

    await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", auth)
      .send({ roleId: roleA.roleId });

    await setVerifiedLevel(id, sharedSkillKey, 1);

    await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", auth)
      .send({ roleId: roleB.roleId });

    const pathB = await request(app).post("/api/v1/path/generate").set("Authorization", auth).send({});
    expect(pathB.status).toBe(200);
    const sharedItem = pathB.body.items.find(
      (item: { skillKey: string }) => item.skillKey === sharedSkillKey,
    );
    expect(sharedItem).toBeDefined();
    expect(sharedItem.gap).toBe(roleBTargetLevel - 1);
  });

  it("keeps verified levels when changing role via PUT /onboarding/form", async () => {
    const { id, auth } = await newLearner();
    const { roleA, roleB, sharedSkillKey } = await findTwoRolesWithSharedSkill(auth);

    const create = await request(app)
      .post("/api/v1/onboarding/form")
      .set("Authorization", auth)
      .send({
        qualification: "B.Tech CSE",
        yearOfStudy: 3,
        targetRole: roleA.roleName,
        skillClaims: [{ skillKey: sharedSkillKey, claimedLevel: 1 }],
      });
    expect(create.status).toBe(201);

    await setVerifiedLevel(id, sharedSkillKey, 3);

    const update = await request(app)
      .put("/api/v1/onboarding/form")
      .set("Authorization", auth)
      .send({ targetRole: roleB.roleName });
    expect(update.status).toBe(200);

    expect(await getVerifiedLevel(id, sharedSkillKey)).toBe(3);

    const pathB = await request(app).post("/api/v1/path/generate").set("Authorization", auth).send({});
    expect(pathB.status).toBe(200);
    expect(pathB.body.role).toBe(roleB.roleName);
    expect(
      pathB.body.items.find((item: { skillKey: string }) => item.skillKey === sharedSkillKey),
    ).toBeUndefined();
  });

  it("keeps verified levels when switching to not_sure", async () => {
    const { id, auth } = await newLearner();
    const { roleA, sharedSkillKey } = await findTwoRolesWithSharedSkill(auth);

    await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", auth)
      .send({ roleId: roleA.roleId });

    await setVerifiedLevel(id, sharedSkillKey, 2);

    const undecided = await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", auth)
      .send({ roleId: "not_sure" });
    expect(undecided.status).toBe(200);

    expect(await getVerifiedLevel(id, sharedSkillKey)).toBe(2);

    const path = await request(app).post("/api/v1/path/generate").set("Authorization", auth).send({});
    expect(path.status).toBe(200);
    expect(path.body.role).toBeNull();
    expect(path.body.foundation.length).toBeGreaterThan(0);
  });
});
