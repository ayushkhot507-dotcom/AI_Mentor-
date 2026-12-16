import { randomUUID } from "node:crypto";
import net, { type AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { env } from "../config/env";
import { closePool, getPool } from "../db/pool";
import { generatePath } from "../modules/path/path.service";

/**
 * Floor 0 against a real PostgreSQL (migrated and seeded, as CI does before the tests).
 * Run with RUN_PG_TESTS=1.
 */
const runPgTests = process.env.RUN_PG_TESTS === "1";

describe.skipIf(!runPgTests)("Floor 0 — real PostgreSQL", () => {
  afterAll(async () => {
    await closePool();
  });

  it("gives every pooled session the Floor 0 limits", async () => {
    const pool = getPool();
    expect((await pool.query("SHOW statement_timeout")).rows[0].statement_timeout).toBe("5s");
    expect((await pool.query("SHOW lock_timeout")).rows[0].lock_timeout).toBe("3s");
  });

  it("cuts a statement off at 5 s and a lock wait at 3 s instead of hanging", async () => {
    const pool = getPool();
    let started = Date.now();
    await expect(pool.query("SELECT pg_sleep(6)")).rejects.toMatchObject({ code: "57014" });
    expect(Date.now() - started).toBeLessThan(5900);

    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(4242)");
      started = Date.now();
      await expect(
        pool.query("BEGIN; SELECT pg_advisory_xact_lock(4242); COMMIT;"),
      ).rejects.toMatchObject({ code: "55P03" });
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  }, 15000);

  it("keeps one path per learner when generate is clicked several times at once", async () => {
    const pool = getPool();
    const role = await pool.query<{ role_id: string }>("SELECT role_id FROM roles ORDER BY role_name LIMIT 1");
    expect(role.rowCount, "seed the roles first (npm run seed)").toBe(1);

    // The race window is a few milliseconds, so try several fresh learners.
    for (let round = 0; round < 10; round += 1) {
      const user = await pool.query<{ user_id: string }>(
        "INSERT INTO users (email, login_provider) VALUES ($1, 'email') RETURNING user_id",
        [`floor0.${randomUUID()}@test.dev`],
      );
      const userId = user.rows[0].user_id;
      try {
        await Promise.all(Array.from({ length: 8 }, () => generatePath(pool, userId, role.rows[0].role_id)));
        const paths = await pool.query("SELECT path_id FROM learning_path WHERE student_id = $1", [userId]);
        expect(paths.rowCount, `round ${round}`).toBe(1);
      } finally {
        await pool.query("DELETE FROM users WHERE user_id = $1", [userId]);
      }
    }
  });

  it("survives the database dropping idle connections (restart) and serves the next request", async () => {
    // A TCP relay to the real database stands in for the network, so the test can cut it.
    const target = new URL(env.databaseUrl);
    const sockets: net.Socket[] = [];
    const relay = net.createServer((client) => {
      const upstream = net.connect(Number(target.port || 5432), target.hostname);
      sockets.push(client, upstream);
      client.pipe(upstream).pipe(client);
      const end = () => {
        client.destroy();
        upstream.destroy();
      };
      client.on("error", end);
      upstream.on("error", end);
    });
    await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
    const relayUrl = new URL(env.databaseUrl);
    relayUrl.hostname = "127.0.0.1";
    relayUrl.port = String((relay.address() as AddressInfo).port);

    const originalDb = env.databaseUrl;
    await closePool();
    env.databaseUrl = relayUrl.toString();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const app = createApp();
      expect((await request(app).get("/api/v1/site/stats")).status).toBe(200);

      sockets.forEach((s) => s.destroy()); // the pooled connection now sits idle on a dead socket
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect((await request(app).get("/api/v1/site/stats")).status).toBe(200);
    } finally {
      await closePool();
      env.databaseUrl = originalDb;
      vi.restoreAllMocks();
      await new Promise<void>((resolve) => relay.close(() => resolve()));
    }
  });

  it("stays ready while only the AI service is down, so non-AI pages keep working", async () => {
    const closed = net.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));

    const originalAi = env.aiServiceUrl;
    env.aiServiceUrl = `http://127.0.0.1:${port}`;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const res = await request(createApp()).get("/health/ready");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "degraded", checks: { db: "up", ai: "down" } });
    } finally {
      env.aiServiceUrl = originalAi;
      vi.restoreAllMocks();
    }
  });
});
