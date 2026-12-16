import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Express } from "express";

/**
 * Dashboard endpoints against a real PostgreSQL database (FR-B17 to FR-B20).
 * Each run builds a fresh database from db/migrations and drops it afterwards.
 * Path rows are inserted directly, as the week plan says, until the path builder merges.
 * CI always has PostgreSQL; on a laptop without it these tests are skipped with a warning.
 */

const repoRoot = path.resolve(__dirname, "../../../..");
const adminUrl =
  process.env.DATABASE_URL ?? "postgres://ai_mentor:ai_mentor@localhost:5432/ai_mentor";
const schemaName = `ai_mentor_dash_${randomBytes(5).toString("hex")}`;

let app: Express | null = null;
let pool: Pool | null = null;
let secret = "";
const ids: Record<string, string> = {};

async function serverReachable(): Promise<boolean> {
  const probe = new Pool({ connectionString: adminUrl, connectionTimeoutMillis: 2000, max: 1 });
  try {
    await probe.query("SELECT 1");
    return true;
  } catch (error) {
    if (process.env.CI) throw new Error(`CI needs PostgreSQL at DATABASE_URL: ${(error as Error).message}`);
    console.warn("[dashboard] PostgreSQL is not reachable at DATABASE_URL, so database tests are skipped.");
    return false;
  } finally {
    await probe.end();
  }
}

/** Apply the up part of every migration, as `npm run migrate` does on a fresh database. */
async function applyMigrations(db: Pool): Promise<void> {
  const dir = path.join(repoRoot, "db", "migrations");
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const [up] = fs.readFileSync(path.join(dir, file), "utf8").split(/^--\s*\+down\s*$/m);
    await db.query(up);
  }
}

async function one<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await pool!.query<T>(sql, params);
  return rows[0];
}

async function seed(): Promise<void> {
  for (const [key, email] of [
    ["decided", "decided@test.dev"],
    ["undecided", "undecided@test.dev"],
    ["other", "other@test.dev"],
  ]) {
    ids[key] = (await one<{ user_id: string }>(
      "INSERT INTO users (email, login_provider) VALUES ($1, 'email') RETURNING user_id",
      [email],
    )).user_id;
  }
  for (const [key, name] of [
    ["linux", "Linux"],
    ["docker", "Docker"],
    ["python", "Python"],
    ["git_github", "Git and GitHub"],
    ["cloud", "Cloud"],
  ]) {
    ids[key] = (await one<{ skill_id: string }>(
      "INSERT INTO skills (skill_key, skill_name) VALUES ($1, $2) RETURNING skill_id",
      [key, name],
    )).skill_id;
  }
  ids.devops = (await one<{ role_id: string }>(
    "INSERT INTO roles (role_name) VALUES ('DevOps Engineer') RETURNING role_id",
  )).role_id;
  ids.cloudRole = (await one<{ role_id: string }>(
    "INSERT INTO roles (role_name) VALUES ('Cloud Engineer') RETURNING role_id",
  )).role_id;
  await pool!.query(
    `INSERT INTO role_skills (role_id, skill_id, target_level, importance, stage, prerequisites) VALUES
       ($1, $2, 2, 3, 1, '{}'),
       ($1, $3, 3, 3, 2, '{linux}'),
       ($1, $4, 1, 2, 1, '{}'),
       ($5, $6, 2, 3, 1, '{}')`,
    [ids.devops, ids.linux, ids.docker, ids.python, ids.cloudRole, ids.cloud],
  );
  // Decided learner: Linux proven, Docker and Python claimed but never passed a quiz.
  await pool!.query(
    `INSERT INTO student_skills (student_id, skill_id, declared_level, verified_level) VALUES
       ($1, $2, 2, 2), ($1, $3, 2, NULL), ($1, $4, 1, NULL)`,
    [ids.decided, ids.linux, ids.docker, ids.python],
  );
  await pool!.query(
    "INSERT INTO student_skills (student_id, skill_id, declared_level, verified_level) VALUES ($1, $2, 1, 1)",
    [ids.undecided, ids.git_github],
  );
  // An older path for another role, then the current DevOps path.
  ids.oldPath = (await one<{ path_id: string }>(
    "INSERT INTO learning_path (student_id, role_id, created_at) VALUES ($1, $2, now() - interval '2 days') RETURNING path_id",
    [ids.decided, ids.cloudRole],
  )).path_id;
  ids.path = (await one<{ path_id: string }>(
    "INSERT INTO learning_path (student_id, role_id) VALUES ($1, $2) RETURNING path_id",
    [ids.decided, ids.devops],
  )).path_id;
  await pool!.query(
    `INSERT INTO student_profile (user_id, target_role, qualification, study_year)
     VALUES
       ($1, 'DevOps Engineer', 'BTech', 2),
       ($2, 'not_sure', 'BTech', 2)`,
    [ids.decided, ids.undecided],
  );
  await pool!.query(
    `INSERT INTO topic_outlines (skill_key, verified_level, topics, prompt_version) VALUES
       ('docker', 0, '["Images","Containers","Volumes","Compose"]', 'v1'),
       ('python', 0, '["Syntax","Functions","Modules","Testing"]', 'v0')`,
  );
  await pool!.query(
    `INSERT INTO topic_progress (path_id, skill_key, topic, topic_order, done)
     VALUES
       ($1, 'docker', 'Images', 1, true),
       ($1, 'docker', 'Containers', 2, false)`,
    [ids.path],
  );
}

const token = (key: string) =>
  `Bearer ${jwt.sign({ sub: ids[key], email: `${key}@test.dev`, role: "learner" }, secret, { expiresIn: "5m" })}`;

beforeAll(async () => {
  if (!(await serverReachable())) return;
  const admin = new Pool({ connectionString: adminUrl, max: 1 });

  try {
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
  } finally {
    await admin.end();
  }

  const url = new URL(adminUrl);
  url.searchParams.set("options", `-c search_path=${schemaName},public`);
  process.env.DATABASE_URL = url.toString();
  process.env.PROMPT_VERSION = "v1";

  pool = new Pool({ connectionString: url.toString(), max: 4 });
  await applyMigrations(pool);
  await seed();

  // Imported only now, so the app's pool and settings point at the test database.
  app = (await import("../app")).createApp();
  secret = (await import("../config/env")).env.jwtSecret;
});

afterAll(async () => {
  if (!pool) return;
  await (await import("../db/pool")).closePool();
  await pool.end();
  process.env.DATABASE_URL = adminUrl;
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  await admin.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  await admin.end();
});

function itDb(name: string, fn: (app: Express) => Promise<void>) {
  it(name, async (ctx) => {
    if (!app) return ctx.skip();
    await fn(app);
  });
}

describe("GET /api/v1/learning/dashboard (FR-B17 to FR-B20)", () => {
  itDb("returns role, skills, next topic and percent complete for the newest path", async (app) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await request(app).get("/api/v1/learning/dashboard").set("Authorization", token("decided"));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      pathId: ids.path,
      roleId: ids.devops,
      role: "DevOps Engineer",
      roleRankingLink: null,
      skills: [
        { skillKey: "docker", skillName: "Docker", verifiedLevel: 0, targetLevel: 3, proven: false },
        { skillKey: "linux", skillName: "Linux", verifiedLevel: 2, targetLevel: 2, proven: true },
        { skillKey: "python", skillName: "Python", verifiedLevel: 0, targetLevel: 1, proven: false },
      ],
      items: [
        { position: 1, skillKey: "docker", skillName: "Docker", gap: 3, finished: false, topicsDone: 1, topicsTotal: 4 },
        { position: 2, skillKey: "python", skillName: "Python", gap: 1, finished: false, topicsDone: 0, topicsTotal: null },
      ],
      nextTopic: { skillKey: "docker", skillName: "Docker", topic: "Containers", topicNumber: 2, topicCount: 4 },
      percentComplete: 33,
    });
    expect(fetchSpy).not.toHaveBeenCalled(); // no AI call
    fetchSpy.mockRestore();
  });

  itDb("backfills a legacy learner's latest role and preserves the dashboard", async (app) => {
    // Simulate a learner created before target_role was backfilled.
    await pool!.query(
      `INSERT INTO student_profile (user_id, target_role, qualification, study_year)
       VALUES ($1, 'not_sure', 'BTech', 2)`,
      [ids.other],
    );

    // This learner has two historical paths.
    await pool!.query(
      `INSERT INTO learning_path (student_id, role_id, created_at)
       VALUES
         ($1, $2, now() - interval '2 days'),
         ($1, $3, now() - interval '1 day')`,
      [ids.other, ids.devops, ids.cloudRole],
    );

    const migration = fs.readFileSync(
      path.join(repoRoot, "db", "migrations", "012_backfill_target_role.sql"),
      "utf8",
    ).split(/^--\s*\+down\s*$/m)[0];

    await pool!.query(migration);

    const profile = await one<{ target_role: string }>(
      "SELECT target_role FROM student_profile WHERE user_id = $1",
      [ids.other],
    );

    expect(profile.target_role).toBe("Cloud Engineer");

    const dashboard = await request(app)
      .get("/api/v1/learning/dashboard")
      .set("Authorization", token("other"));

    expect(dashboard.status).toBe(200);
    expect(dashboard.body).toMatchObject({
      role: "Cloud Engineer",
      roleId: ids.cloudRole,
    });
  });
  itDb("moves next topic when a topic is finished, and leaves percent complete alone", async (app) => {
    await pool!.query(
      "UPDATE topic_progress SET done = true WHERE path_id = $1 AND skill_key = 'docker' AND topic = 'Containers'",
      [ids.path],
    );
    const response = await request(app).get("/api/v1/learning/dashboard").set("Authorization", token("decided"));
    expect(response.body.nextTopic).toMatchObject({ skillKey: "docker", topic: "Volumes", topicNumber: 3 });
    expect(response.body.percentComplete).toBe(33);
  });

  itDb("shows 50% when a quiz raises verified levels to half the target total", async (app) => {
    await pool!.query(
      "UPDATE student_skills SET verified_level = 1 WHERE student_id = $1 AND skill_id = $2",
      [ids.decided, ids.docker],
    );
    const response = await request(app).get("/api/v1/learning/dashboard").set("Authorization", token("decided"));
    expect(response.body.percentComplete).toBe(50);
    // Docker is now at level 1 and no level-1 outline exists yet, so the item is unfinished with no topic.
    expect(response.body.nextTopic).toEqual({
      skillKey: "docker",
      skillName: "Docker",
      topic: null,
      topicNumber: null,
      topicCount: null,
    });
  });


  itDb("gives an undecided learner 'Not sure yet', the ranking link and the Foundation path", async (app) => {
    const response = await request(app).get("/api/v1/learning/dashboard").set("Authorization", token("undecided"));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      pathId: null,
      roleId: null,
      role: "Not sure yet",
      roleRankingLink: "/roles",
      percentComplete: null,
    });
    expect(response.body.items).toHaveLength(6);
    expect(response.body.skills.find((s: { skillKey: string }) => s.skillKey === "git_github")).toEqual({
      skillKey: "git_github",
      skillName: "Git and GitHub",
      verifiedLevel: 1,
      targetLevel: null,
      proven: false,
    });
    expect(response.body.nextTopic).toMatchObject({ skillKey: "python_basics", topic: null });
  });

  itDb("shows Foundation dashboard after changing a decided learner to not_sure and preserves path history", async (app) => {
    await pool!.query(
      "UPDATE student_profile SET target_role = 'not_sure' WHERE user_id = $1",
      [ids.decided],
    );

    const dashboard = await request(app)
      .get("/api/v1/learning/dashboard")
      .set("Authorization", token("decided"));

    expect(dashboard.status).toBe(200);
    expect(dashboard.body).toMatchObject({
      pathId: null,
      roleId: null,
      role: "Not sure yet",
      roleRankingLink: "/roles",
      percentComplete: null,
    });
    expect(dashboard.body.items).toHaveLength(6);

    const history = await request(app)
      .get("/api/v1/path")
      .set("Authorization", token("decided"));

    expect(history.status).toBe(200);
    expect(history.body.paths.map((p: { pathId: string; role: string }) => [p.pathId, p.role])).toEqual([
      [ids.path, "DevOps Engineer"],
      [ids.oldPath, "Cloud Engineer"],
    ]);
  });
});

describe("GET /api/v1/path and /api/v1/path/:pathId", () => {
  itDb("lists the learner's paths, newest first", async (app) => {
    const response = await request(app).get("/api/v1/path").set("Authorization", token("decided"));
    expect(response.status).toBe(200);
    expect(response.body.paths.map((p: { pathId: string; role: string }) => [p.pathId, p.role])).toEqual([
      [ids.path, "DevOps Engineer"],
      [ids.oldPath, "Cloud Engineer"],
    ]);
  });

  itDb("lists no paths for an undecided learner", async (app) => {
    const response = await request(app).get("/api/v1/path").set("Authorization", token("undecided"));
    expect(response.body).toEqual({ paths: [] });
  });

  itDb("returns the dashboard for a chosen path, even an older one", async (app) => {
    const response = await request(app).get(`/api/v1/path/${ids.oldPath}`).set("Authorization", token("decided"));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ pathId: ids.oldPath, role: "Cloud Engineer", percentComplete: 0 });
  });

  itDb("refuses another learner's path with 403 (NFR-13)", async (app) => {
    const response = await request(app).get(`/api/v1/path/${ids.path}`).set("Authorization", token("other"));
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
  });

  it.for(["9b2f3c1d-0000-4000-8000-000000000000", "not-a-uuid", "1%27%20OR%20%271%27%3D%271"])(
    "answers 404 for path id %s",
    async (pathId, ctx) => {
      if (!app) return ctx.skip();
      const response = await request(app).get(`/api/v1/path/${pathId}`).set("Authorization", token("decided"));
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("NOT_FOUND");
    },
  );

  it.for([
    ["a malformed learner id", "not-a-uuid"],
    ["a deleted learner", "5d1c0e2a-7f3b-4c8e-9a6d-2b4f8e1c3a70"],
  ])("answers 401, not 500 or an empty dashboard, for a token of %s", async ([, sub], ctx) => {
    if (!app) return ctx.skip();
    const ghost = `Bearer ${jwt.sign({ sub, email: "x@test.dev", role: "learner" }, secret)}`;
    for (const url of ["/api/v1/learning/dashboard", "/api/v1/path", `/api/v1/path/${ids.path}`]) {
      const response = await request(app).get(url).set("Authorization", ghost);
      expect(response.status, url).toBe(401);
    }
  });
});
