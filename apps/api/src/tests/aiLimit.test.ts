import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import express, { type Express } from "express";
import jwt from "jsonwebtoken";
import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * AI rolling-window rate-limit tests against PostgreSQL (NFR-07, AI-11, AI-12, AI-13).
 * Follows the temporary-database and skip-when-offline convention in dashboard.int.test.ts.
 */

const repoRoot = path.resolve(__dirname, "../../../..");
const adminUrl =
  process.env.DATABASE_URL ?? "postgres://ai_mentor:ai_mentor@localhost:5432/ai_mentor";
const dbName = `ai_mentor_limit_${randomBytes(5).toString("hex")}`;

let app: Express | null = null;
let cacheApp: Express | null = null;
let pool: Pool | null = null;
let secret = "";

const learnerA = randomUUID();
const learnerB = randomUUID();
const samplePathId = randomUUID();
const sampleItemId = randomUUID();
const sampleLessonId = randomUUID();

async function serverReachable(): Promise<boolean> {
  const probe = new Pool({ connectionString: adminUrl, connectionTimeoutMillis: 2000, max: 1 });
  try {
    await probe.query("SELECT 1");
    return true;
  } catch (error) {
    if (process.env.CI) {
      throw new Error(`CI needs PostgreSQL at DATABASE_URL: ${(error as Error).message}`);
    }
    console.warn("[aiLimit] PostgreSQL is not reachable at DATABASE_URL, so database tests are skipped.");
    return false;
  } finally {
    await probe.end();
  }
}

async function applyMigrations(db: Pool): Promise<void> {
  const dir = path.join(repoRoot, "db", "migrations");
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const [up] = fs.readFileSync(path.join(dir, file), "utf8").split(/^--\s*\+down\s*$/m);
    await db.query(up);
  }
}

function bearer(sub: string): string {
  return `Bearer ${jwt.sign({ sub, email: `${sub}@test.dev`, role: "learner" }, secret, { expiresIn: "5m" })}`;
}

async function seedQuotaEvents(studentId: string, count: number, ageExpression: string): Promise<void> {
  if (count <= 0) return;
  await pool!.query(
    `INSERT INTO ai_quota_events (student_id, occurred_at)
     SELECT $1, now() - ($2)::interval
     FROM generate_series(1, $3)`,
    [studentId, ageExpression, count],
  );
}

async function countQuotaEvents(studentId: string): Promise<number> {
  const { rows } = await pool!.query<{ count: number }>(
    "SELECT COUNT(*)::int AS count FROM ai_quota_events WHERE student_id = $1",
    [studentId],
  );
  return rows[0].count;
}

beforeAll(async () => {
  if (!(await serverReachable())) return;
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  try {
    await admin.query(`CREATE DATABASE ${dbName}`);
  } catch (error) {
    if (process.env.CI || (error as { code?: string }).code !== "42501") throw error;
    console.warn("[aiLimit] This database user cannot CREATE DATABASE, so database tests are skipped.");
    return;
  } finally {
    await admin.end();
  }

  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();

  pool = new Pool({ connectionString: url.toString(), max: 4 });
  await applyMigrations(pool);

  app = (await import("../app")).createApp();
  secret = (await import("../config/env")).env.jwtSecret;

  const { requireAuth } = await import("../middleware/auth");
  const { aiLimit, createAiLimit } = await import("../middleware/aiLimit");
  const { errorHandler } = await import("../middleware/error");

  const harness = express();
  harness.use(express.json());
  harness.get(
    "/test/predicate-cache",
    requireAuth,
    createAiLimit({ isCacheHit: (req) => req.query.cached === "1" }),
    (_req, res) => res.json({ cached: true }),
  );
  harness.get(
    "/test/locals-cache",
    requireAuth,
    (_req, res, next) => {
      res.locals.cacheHit = true;
      next();
    },
    aiLimit,
    (_req, res) => res.json({ cached: true }),
  );
  harness.use(errorHandler);
  cacheApp = harness;
});

beforeEach(async () => {
  if (!pool) return;
  await pool.query("TRUNCATE ai_quota_events");
});

afterAll(async () => {
  if (!pool) return;
  await (await import("../db/pool")).closePool();
  await pool.end();
  process.env.DATABASE_URL = adminUrl;
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.end();
});

function itDb(name: string, fn: (mainApp: Express, testApp: Express) => Promise<void>) {
  it(name, async (ctx) => {
    if (!app || !cacheApp) return ctx.skip();
    await fn(app, cacheApp);
  });
}

describe("aiLimit rolling 60-minute quota middleware (NFR-07, AI-11..AI-13)", () => {
  itDb("allows request 30 within the rolling hour and records it", async (mainApp) => {
    await seedQuotaEvents(learnerA, 29, "30 minutes");

    const response = await request(mainApp)
      .post("/api/v1/quiz/generate")
      .set("Authorization", bearer(learnerA));

    expect(response.status).not.toBe(429);
    expect(await countQuotaEvents(learnerA)).toBe(30);
  });

  itDb("blocks request 31 with 429, Retry-After, and formatted retry message without recording a row", async (mainApp) => {
    await seedQuotaEvents(learnerA, 30, "48 minutes");

    const response = await request(mainApp)
      .post("/api/v1/quiz/generate")
      .set("Authorization", bearer(learnerA));

    expect(response.status).toBe(429);
    expect(response.body.success).toBe(false);
    expect(response.body.error.code).toBe("AI_RATE_LIMITED");
    expect(response.body.error.message).toBe("Try again in 12 minutes");

    const details = response.body.error.details as Array<{ retryAfterSeconds: number }>;
    expect(details).toHaveLength(1);
    expect(details[0].retryAfterSeconds).toBeGreaterThan(660);
    expect(details[0].retryAfterSeconds).toBeLessThanOrEqual(720);
    expect(response.headers["retry-after"]).toBe(String(details[0].retryAfterSeconds));
    expect(await countQuotaEvents(learnerA)).toBe(30);

    // Singular 1-minute phrasing when under 60 seconds remain
    await pool!.query("TRUNCATE ai_quota_events");
    await seedQuotaEvents(learnerA, 30, "59 minutes 30 seconds");

    const singularRes = await request(mainApp)
      .get(`/api/v1/path/${samplePathId}/lessons/${sampleLessonId}`)
      .set("Authorization", bearer(learnerA));

    expect(singularRes.status).toBe(429);
    expect(singularRes.body.error.message).toBe("Try again in 1 minute");
  });

  itDb("allows saved lessons or outlines (cache hits) even after reaching the limit", async (_mainApp, testApp) => {
    await seedQuotaEvents(learnerA, 30, "10 minutes");

    const predicateHit = await request(testApp)
      .get("/test/predicate-cache?cached=1")
      .set("Authorization", bearer(learnerA));
    expect(predicateHit.status).toBe(200);
    expect(predicateHit.body).toEqual({ cached: true });

    const localsHit = await request(testApp)
      .get("/test/locals-cache")
      .set("Authorization", bearer(learnerA));
    expect(localsHit.status).toBe(200);
    expect(localsHit.body).toEqual({ cached: true });

    expect(await countQuotaEvents(learnerA)).toBe(30);

    const uncachedMiss = await request(testApp)
      .get("/test/predicate-cache?cached=0")
      .set("Authorization", bearer(learnerA));
    expect(uncachedMiss.status).toBe(429);
  });

  itDb("does not block a different learner when one learner hits the limit", async (mainApp) => {
    await seedQuotaEvents(learnerA, 30, "15 minutes");

    const blockedA = await request(mainApp)
      .post("/api/v1/quiz/generate")
      .set("Authorization", bearer(learnerA));
    expect(blockedA.status).toBe(429);

    const allowedB = await request(mainApp)
      .get(`/api/v1/path/${samplePathId}/items/${sampleItemId}/outline`)
      .set("Authorization", bearer(learnerB));
    expect(allowedB.status).not.toBe(429);
    expect(await countQuotaEvents(learnerB)).toBe(1);
    expect(await countQuotaEvents(learnerA)).toBe(30);
  });

  itDb("does not count events older than 60 minutes", async (mainApp) => {
    await seedQuotaEvents(learnerA, 30, "61 minutes");
    await seedQuotaEvents(learnerA, 29, "20 minutes");

    const response = await request(mainApp)
      .get(`/api/v1/path/${samplePathId}/lessons/${sampleLessonId}/check`)
      .set("Authorization", bearer(learnerA));

    expect(response.status).not.toBe(429);
    expect(await countQuotaEvents(learnerA)).toBe(60);

    const nextBlocked = await request(mainApp)
      .get(`/api/v1/path/${samplePathId}/lessons/${sampleLessonId}/check`)
      .set("Authorization", bearer(learnerA));
    expect(nextBlocked.status).toBe(429);
  });
});
