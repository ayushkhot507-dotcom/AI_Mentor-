import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../config/env";
import {
  ALL_MERGED_BASELINE_MIGRATIONS,
  BASELINE_001_TO_007_MIGRATIONS,
  MIGRATION_008_NAME,
  MIGRATION_010_WORKFLOW_NAME,
} from "../db/baseline";
import { getMigrationStatus, migrate } from "../db/migrate";
import { closePool, getPool } from "../db/pool";

const BASELINE_007_MERGED = [...BASELINE_001_TO_007_MIGRATIONS];
const BASELINE_008_MERGED = [...BASELINE_007_MERGED, MIGRATION_008_NAME];
const ALL_MERGED = [...ALL_MERGED_BASELINE_MIGRATIONS];
// Files the untracked-baseline inspector recognises; later migrations are only ever tracked.
const INSPECTABLE = ALL_MERGED.slice(0, ALL_MERGED.indexOf(MIGRATION_010_WORKFLOW_NAME) + 1);
const AFTER_007 = ALL_MERGED.slice(BASELINE_007_MERGED.length);
const AFTER_008 = ALL_MERGED.slice(BASELINE_008_MERGED.length);

const runPgTests = process.env.RUN_PG_TESTS === "1";

function buildDbUrl(baseUrl: string, dbName: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
}

function readUpSql(fileName: string): string {
  const fullPath = path.join(env.repoRoot, "db", "migrations", fileName);
  const raw = fs.readFileSync(fullPath, "utf8");
  const [up = ""] = raw.split(/^--\s*\+down\s*$/m);
  return up;
}

function runMigrateCliProcess(
  args: string[],
  databaseUrl: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.join(env.repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
    const migrateScript = path.join(env.repoRoot, "apps", "api", "src", "db", "migrate.ts");
    const child = spawn(process.execPath, [tsxCli, migrateScript, ...args], {
      cwd: path.join(env.repoRoot, "apps", "api"),
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

describe.runIf(runPgTests)("Migration tracking (schema_migrations) — Dedicated PostgreSQL", () => {
  const originalDatabaseUrl = env.databaseUrl;
  const adminUrl = buildDbUrl(originalDatabaseUrl, "postgres");
  const testDbName = `ai_mentor_tracking_${randomUUID().slice(0, 8)}`;
  const testDbUrl = buildDbUrl(originalDatabaseUrl, testDbName);

  let adminPool: Pool;

  async function resetPublicSchema(): Promise<void> {
    await closePool();
    const pool = getPool();
    await pool.query(`DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;`);
  }

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: adminUrl, max: 2 });
    await adminPool.query(`CREATE DATABASE ${testDbName}`);
    env.databaseUrl = testDbUrl;
  });

  beforeEach(async () => {
    await resetPublicSchema();
  });

  afterAll(async () => {
    await closePool();
    env.databaseUrl = originalDatabaseUrl;
    await adminPool.query(
      `SELECT pg_terminate_backend(pid)
       FROM pg_stat_activity
       WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [testDbName],
    );
    await adminPool.query(`DROP DATABASE IF EXISTS ${testDbName}`);
    await adminPool.end();
  });

  it("reports fresh status read-only, migrates 001 to 009, and skips re-runs while preserving data", async () => {
    const initialStatus = await getMigrationStatus();
    expect(initialStatus.applied).toEqual([]);
    expect(initialStatus.pending).toEqual(ALL_MERGED);
    expect(initialStatus.trackingTableExists).toBe(false);

    const pool = getPool();
    const preTable = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists`,
    );
    expect(preTable.rows[0]?.exists).toBe(false);

    const firstRun = await migrate("up");
    expect(firstRun).toEqual(ALL_MERGED);

    const status = await getMigrationStatus();
    expect(status.applied).toEqual(ALL_MERGED);
    expect(status.pending).toEqual([]);
    expect(status.trackingTableExists).toBe(true);
    expect(status.trackingColumn).toBe("migration_name");

    await pool.query(
      `INSERT INTO users (email, login_provider, password_hash)
       VALUES ('fresh.persist@example.com', 'email', 'hashed-pw')`,
    );

    const secondRun = await migrate("up");
    expect(secondRun).toEqual([]);

    const users = await pool.query<{ email: string }>(
      `SELECT email FROM users WHERE email = 'fresh.persist@example.com'`,
    );
    expect(users.rows).toHaveLength(1);
  });

  it("reports untracked 001-007 status without mutating schema_migrations, then baselines and applies 008+ once", async () => {
    const pool = getPool();
    for (const file of BASELINE_001_TO_007_MIGRATIONS) {
      await pool.query(readUpSql(file));
    }

    await pool.query(
      `INSERT INTO users (email, login_provider, password_hash, name)
       VALUES ('legacy.user@example.com', 'email', 'bcrypt-hash', 'Legacy User')`,
    );

    // Status on untracked 001-007 must detect applied migrations without creating/writing schema_migrations.
    const preStatus = await getMigrationStatus();
    expect(preStatus.trackingTableExists).toBe(false);
    expect(preStatus.applied).toEqual(BASELINE_007_MERGED);
    expect(preStatus.pending).toEqual(AFTER_007);
    const preTracking = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists`,
    );
    expect(preTracking.rows[0]?.exists).toBe(false);

    // Also verify status when empty schema_migrations exists without mutating rows.
    await pool.query(
      `CREATE TABLE schema_migrations (migration_name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const emptyTableStatus = await getMigrationStatus();
    expect(emptyTableStatus.trackingTableExists).toBe(true);
    expect(emptyTableStatus.applied).toEqual(BASELINE_007_MERGED);
    expect(emptyTableStatus.pending).toEqual(AFTER_007);
    const rowCount = await pool.query<{ count: string }>(`SELECT count(*) FROM schema_migrations`);
    expect(Number(rowCount.rows[0]?.count)).toBe(0);

    const executed = await migrate("up");
    expect(executed).toEqual(AFTER_007);

    const status = await getMigrationStatus();
    expect(status.applied).toEqual(ALL_MERGED);
    expect(status.pending).toEqual([]);

    const secondRun = await migrate("up");
    expect(secondRun).toEqual([]);

    const preserved = await pool.query<{ email: string; name: string }>(
      `SELECT email, name FROM users WHERE email = 'legacy.user@example.com'`,
    );
    expect(preserved.rows).toEqual([{ email: "legacy.user@example.com", name: "Legacy User" }]);

    const colCheck = await pool.query<{ table_name: string; column_name: string; is_nullable: string }>(
      `SELECT table_name, column_name, is_nullable
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND ((table_name = 'quiz_results' AND column_name = 'score')
           OR (table_name = 'topic_progress' AND column_name = 'skill_key'))`,
    );
    const byKey = new Map(colCheck.rows.map((r) => [`${r.table_name}.${r.column_name}`, r]));
    expect(byKey.get("quiz_results.score")?.is_nullable).toBe("YES");
    expect(byKey.get("topic_progress.skill_key")?.is_nullable).toBe("NO");
  });

  it("reports untracked 001-008 and full 001-009 status read-only and baselines cleanly without re-running applied SQL", async () => {
    const pool = getPool();

    // Case A: Untracked 001-008 intermediate state (pre-008_workflow and pre-009_reviews).
    for (const file of [...BASELINE_001_TO_007_MIGRATIONS, MIGRATION_008_NAME]) {
      await pool.query(readUpSql(file));
    }

    await pool.query(
      `INSERT INTO users (email, login_provider, google_uid)
       VALUES ('existing.008@example.com', 'google', 'google-uid-008')`,
    );

    const preStatus008 = await getMigrationStatus();
    expect(preStatus008.trackingTableExists).toBe(false);
    expect(preStatus008.applied).toEqual(BASELINE_008_MERGED);
    expect(preStatus008.pending).toEqual(AFTER_008);
    const preTracking = await pool.query<{ exists: boolean }>(
      `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS exists`,
    );
    expect(preTracking.rows[0]?.exists).toBe(false);

    const executed008 = await migrate("up");
    expect(executed008).toEqual(AFTER_008);

    const statusAfter008 = await getMigrationStatus();
    expect(statusAfter008.applied).toEqual(ALL_MERGED);
    expect(statusAfter008.pending).toEqual([]);

    const users = await pool.query<{ email: string }>(
      `SELECT email FROM users WHERE email = 'existing.008@example.com'`,
    );
    expect(users.rows).toHaveLength(1);

    // Case B: Full untracked 001-009 database baselines with zero SQL re-execution.
    await resetPublicSchema();
    for (const file of INSPECTABLE) {
      await getPool().query(readUpSql(file));
    }
    await getPool().query(
      `INSERT INTO users (email, login_provider, google_uid)
       VALUES ('existing.009@example.com', 'google', 'google-uid-009')`,
    );

    const preStatus009 = await getMigrationStatus();
    expect(preStatus009.trackingTableExists).toBe(false);
    expect(preStatus009.applied).toEqual(INSPECTABLE);
    expect(preStatus009.pending).toEqual(ALL_MERGED.slice(INSPECTABLE.length));

    const executed009 = await migrate("up");
    expect(executed009).toEqual(ALL_MERGED.slice(INSPECTABLE.length));

    const status009 = await getMigrationStatus();
    expect(status009.applied).toEqual(ALL_MERGED);
    expect(status009.pending).toEqual([]);
  });

  it("adopts the history table docker/migrate.mjs left behind (filename + checksum) instead of crashing on it", async () => {
    const pool = getPool();
    for (const file of INSPECTABLE) {
      await pool.query(readUpSql(file));
    }
    await pool.query(
      `CREATE TABLE schema_migrations (filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    await pool.query(
      `INSERT INTO schema_migrations (filename, checksum) VALUES ('007_auth.sql', 'a'), ('008_workflow.sql', 'b')`,
    );

    const executed = await migrate("up");
    expect(executed).toEqual(ALL_MERGED.slice(INSPECTABLE.length));

    const status = await getMigrationStatus();
    expect(status.trackingColumn).toBe("migration_name");
    expect(status.applied).toEqual(ALL_MERGED);

    // The docker history is kept, renamed, not deleted.
    const legacy = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations_legacy ORDER BY filename`,
    );
    expect(legacy.rows.map((r) => r.filename)).toEqual(["007_auth.sql", "008_workflow.sql"]);
  });

  it("serializes two concurrent CLI migration processes cleanly using PostgreSQL advisory locks", async () => {
    // 1) Concurrent race on empty fresh database.
    const [resA, resB] = await Promise.all([
      runMigrateCliProcess(["up"], testDbUrl),
      runMigrateCliProcess(["up"], testDbUrl),
    ]);
    expect(resA.code, `stdout=${resA.stdout}\nstderr=${resA.stderr}`).toBe(0);
    expect(resB.code, `stdout=${resB.stdout}\nstderr=${resB.stderr}`).toBe(0);

    const statusFresh = await getMigrationStatus();
    expect(statusFresh.applied).toEqual(ALL_MERGED);
    expect(statusFresh.pending).toEqual([]);

    // 2) Concurrent race on untracked 001-007 database.
    await resetPublicSchema();
    const pool = getPool();
    for (const file of BASELINE_001_TO_007_MIGRATIONS) {
      await pool.query(readUpSql(file));
    }

    const [resC, resD] = await Promise.all([
      runMigrateCliProcess(["up"], testDbUrl),
      runMigrateCliProcess(["up"], testDbUrl),
    ]);
    expect(resC.code, `stdout=${resC.stdout}\nstderr=${resC.stderr}`).toBe(0);
    expect(resD.code, `stdout=${resD.stdout}\nstderr=${resD.stderr}`).toBe(0);

    const statusBaseline = await getMigrationStatus();
    expect(statusBaseline.applied).toEqual(ALL_MERGED);
    expect(statusBaseline.pending).toEqual([]);
  }, 20000);

  it("fails clearly on unknown/stale migration records, non-contiguous gaps, and out-of-order timestamps", async () => {
    const pool = getPool();

    // Case 1: Unknown/stale migration record.
    await pool.query(
      `CREATE TABLE schema_migrations (migration_name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    await pool.query(
      `INSERT INTO schema_migrations (migration_name) VALUES ('001_identity.sql'), ('999_removed.sql')`,
    );
    await expect(getMigrationStatus()).rejects.toThrow(/unknown or stale/i);
    await expect(migrate("up")).rejects.toThrow(/unknown or stale/i);

    // Case 2: Non-contiguous gap (001 and 003 recorded without 002).
    await pool.query(`TRUNCATE schema_migrations`);
    await pool.query(
      `INSERT INTO schema_migrations (migration_name) VALUES ('001_identity.sql'), ('003_skill_verification.sql')`,
    );
    await expect(getMigrationStatus()).rejects.toThrow(/gap detected/i);
    await expect(migrate("up")).rejects.toThrow(/gap detected/i);

    // Case 3: Out-of-order applied_at timestamp (002 recorded earlier than 001).
    await pool.query(`TRUNCATE schema_migrations`);
    await pool.query(
      `INSERT INTO schema_migrations (migration_name, applied_at)
       VALUES ('002_reference_catalog.sql', now() - interval '10 seconds'),
              ('001_identity.sql', now())`,
    );
    await expect(getMigrationStatus()).rejects.toThrow(/Invalid migration ordering/i);
    await expect(migrate("up")).rejects.toThrow(/Invalid migration ordering/i);
  });

  it("rejects tampered column types, CHECK predicates, FK delete actions, indexes, extra columns/tables, and partial state", async () => {
    const pool = getPool();

    // Helper to populate 001-007 baseline SQL cleanly before introducing a flaw.
    async function seedUntracked007(): Promise<void> {
      await resetPublicSchema();
      for (const file of BASELINE_001_TO_007_MIGRATIONS) {
        await getPool().query(readUpSql(file));
      }
    }

    // Case 1: Missing 002-007 tables.
    await pool.query(readUpSql("001_identity.sql"));
    await expect(getMigrationStatus()).rejects.toThrow(/partially initialized or inconsistent/i);
    await expect(migrate("up")).rejects.toThrow(/partially initialized or inconsistent/i);

    // Case 2: Wrong column data type (users.role changed to varchar(32) instead of text).
    await seedUntracked007();
    await getPool().query(`ALTER TABLE users ALTER COLUMN role TYPE varchar(32)`);
    await expect(migrate("up")).rejects.toThrow(/data type mismatch/i);

    // Case 3: Altered CHECK constraint definition (progress <= 50 instead of <= 100).
    await seedUntracked007();
    await getPool().query(`
      ALTER TABLE learning_path DROP CONSTRAINT learning_path_progress_check;
      ALTER TABLE learning_path ADD CONSTRAINT learning_path_progress_check CHECK (progress >= 0 AND progress <= 50);
    `);
    await expect(migrate("up")).rejects.toThrow(/missing expected CHECK constraint/i);

    // Case 4: Wrong FK delete behavior (learning_path.role_id CASCADE instead of RESTRICT).
    await seedUntracked007();
    await getPool().query(`
      ALTER TABLE learning_path DROP CONSTRAINT learning_path_role_id_fkey;
      ALTER TABLE learning_path ADD CONSTRAINT learning_path_role_id_fkey FOREIGN KEY (role_id) REFERENCES roles(role_id) ON DELETE CASCADE;
    `);
    await expect(migrate("up")).rejects.toThrow(/delete rule mismatch.*RESTRICT.*CASCADE/i);

    // Case 5: Non-unique index pretending to be idx_users_google_uid.
    await seedUntracked007();
    await getPool().query(`
      DROP INDEX idx_users_google_uid;
      CREATE INDEX idx_users_google_uid ON users(google_uid);
    `);
    await expect(migrate("up")).rejects.toThrow(/uniqueness mismatch/i);

    // Case 6: Unexpected extra column on managed table.
    await seedUntracked007();
    await getPool().query(`ALTER TABLE users ADD COLUMN unexpected_col text`);
    await expect(migrate("up")).rejects.toThrow(/Unexpected column "users\.unexpected_col"/i);

    // Case 7: Unexpected extra table in public schema.
    await seedUntracked007();
    await getPool().query(`CREATE TABLE rogue_table (id integer PRIMARY KEY)`);
    await expect(migrate("up")).rejects.toThrow(/Unexpected table "rogue_table"/i);

    // Case 8: Partially applied 008 (score nullable without topic_progress.skill_key).
    await seedUntracked007();
    await getPool().query(`ALTER TABLE quiz_results ALTER COLUMN score DROP NOT NULL`);
    await expect(migrate("up")).rejects.toThrow(/partially applied 008/i);

    // Case 9: Partially applied 010_workflow (student_profile.target_role without quiz_results columns).
    await seedUntracked007();
    await getPool().query(readUpSql(MIGRATION_008_NAME));
    await getPool().query(
      `ALTER TABLE student_profile ADD COLUMN target_role text NOT NULL DEFAULT 'not_sure'`,
    );
    await expect(migrate("up")).rejects.toThrow(/partially applied 010_workflow/i);
  }, 20000);

  it("supports CLI --steps and direction commands and releases advisory lock on failed up migration", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-mentor-mig-"));
    try {
      fs.writeFileSync(
        path.join(tempDir, "001_first.sql"),
        `CREATE TABLE sample_items (id integer PRIMARY KEY);\n-- +down\nDROP TABLE sample_items;\n`,
      );
      fs.writeFileSync(
        path.join(tempDir, "002_fail.sql"),
        `CREATE TABLE partial_should_rollback (id integer PRIMARY KEY);\nSELECT * FROM nonexistent_table_failure;\n-- +down\nDROP TABLE IF EXISTS partial_should_rollback;\n`,
      );

      await expect(migrate("up", { migrationsDir: tempDir })).rejects.toThrow();

      const pool = getPool();
      // Failed 002 rolled back its DDL and was not recorded; 001 remained recorded.
      const partialTable = await pool.query<{ exists: boolean }>(
        `SELECT to_regclass('public.partial_should_rollback') IS NOT NULL AS exists`,
      );
      expect(partialTable.rows[0]?.exists).toBe(false);

      const status = await getMigrationStatus(tempDir);
      expect(status.applied).toEqual(["001_first.sql"]);
      expect(status.pending).toEqual(["002_fail.sql"]);

      // Advisory lock was released after failure.
      const lockCheck = await pool.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock($1, $2) AS acquired`,
        [0x61696d65, 0x6d696772],
      );
      expect(lockCheck.rows[0]?.acquired).toBe(true);
      await pool.query(`SELECT pg_advisory_unlock($1, $2)`, [0x61696d65, 0x6d696772]);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }

    // Real CLI subprocess step execution against db/migrations.
    await resetPublicSchema();
    const stepUp = await runMigrateCliProcess(["up", "--steps=2"], testDbUrl);
    expect(stepUp.code, stepUp.stderr).toBe(0);

    const statusAfterTwo = await runMigrateCliProcess(["status"], testDbUrl);
    expect(statusAfterTwo.code, statusAfterTwo.stderr).toBe(0);
    expect(statusAfterTwo.stdout).toContain("001_identity.sql");
    expect(statusAfterTwo.stdout).toContain("002_reference_catalog.sql");

    const stepDown = await runMigrateCliProcess(["down", "--steps=1"], testDbUrl);
    expect(stepDown.code, stepDown.stderr).toBe(0);

    const statusAfterDown = await getMigrationStatus();
    expect(statusAfterDown.applied).toEqual(["001_identity.sql"]);

    const badCmd = await runMigrateCliProcess(["bogus"], testDbUrl);
    expect(badCmd.code).not.toBe(0);

    const badSteps = await runMigrateCliProcess(["up", "--steps=0"], testDbUrl);
    expect(badSteps.code).not.toBe(0);
  }, 20000);

  it("keeps schema_migrations consistent across single-step rollback, failed rollback, and full rollback", async () => {
    await migrate("up");
    const pool = getPool();

    const top = ALL_MERGED[ALL_MERGED.length - 1];
    const rolledOne = await migrate("down", { steps: 1 });
    expect(rolledOne).toEqual([top]);

    let status = await getMigrationStatus();
    expect(status.applied).toEqual(ALL_MERGED.slice(0, -1));
    expect(status.pending).toEqual([top]);

    const reapplied = await migrate("up");
    expect(reapplied).toEqual([top]);

    // Roll back everything after 008_phase1_schema_fixes so it is the top migration, then verify failed rollback.
    const rolledToEight = await migrate("down", { steps: AFTER_008.length });
    expect(rolledToEight).toEqual([...AFTER_008].reverse());

    const [u] = (
      await pool.query<{ user_id: string }>(
        `INSERT INTO users (email, login_provider) VALUES ('null.quiz@example.com', 'email') RETURNING user_id`,
      )
    ).rows;
    const [s] = (
      await pool.query<{ skill_id: string }>(
        `INSERT INTO skills (skill_key, skill_name) VALUES ('sql', 'SQL') RETURNING skill_id`,
      )
    ).rows;
    const [q] = (
      await pool.query<{ quiz_id: string }>(
        `INSERT INTO quiz_results (student_id, skill_id, score) VALUES ($1, $2, NULL) RETURNING quiz_id`,
        [u.user_id, s.skill_id],
      )
    ).rows;

    await expect(migrate("down", { steps: 1 })).rejects.toThrow(/NULL score/i);
    status = await getMigrationStatus();
    expect(status.applied).toEqual(BASELINE_008_MERGED);

    await pool.query(`DELETE FROM quiz_results WHERE quiz_id = $1`, [q.quiz_id]);
    await pool.query(`DELETE FROM skills WHERE skill_id = $1`, [s.skill_id]);
    await pool.query(`DELETE FROM users WHERE user_id = $1`, [u.user_id]);

    const restoredAll = await migrate("up");
    expect(restoredAll).toEqual(AFTER_008);

    const rolledAll = await migrate("down");
    expect(rolledAll).toEqual([...ALL_MERGED].reverse());

    status = await getMigrationStatus();
    expect(status.applied).toEqual([]);
    expect(status.pending).toEqual(ALL_MERGED);
  });

  it("rejects missing or empty -- +down rollback sections before transaction start without deleting tracking records", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-mentor-down-"));
    try {
      fs.writeFileSync(
        path.join(tempDir, "001_base.sql"),
        `CREATE TABLE base_item (id integer PRIMARY KEY);\n-- +down\nDROP TABLE base_item;\n`,
      );
      fs.writeFileSync(
        path.join(tempDir, "002_missing_down.sql"),
        `CREATE TABLE no_down_item (id integer PRIMARY KEY);\n`,
      );

      await expect(migrate("up", { migrationsDir: tempDir })).resolves.toEqual([
        "001_base.sql",
        "002_missing_down.sql",
      ]);

      // Missing -- +down must fail cleanly without deleting 002 tracking record or base_item.
      await expect(migrate("down", { steps: 1, migrationsDir: tempDir })).rejects.toThrow(
        /missing a "-- \+down" rollback section/i,
      );

      const pool = getPool();
      const recordedAfterMissing = await pool.query<{ migration_name: string }>(
        `SELECT migration_name FROM schema_migrations ORDER BY migration_name ASC`,
      );
      expect(recordedAfterMissing.rows.map((r) => r.migration_name)).toEqual([
        "001_base.sql",
        "002_missing_down.sql",
      ]);

      // Replace with an empty/comment-only -- +down section -> also rejected atomically without touching tracking.
      fs.writeFileSync(
        path.join(tempDir, "002_missing_down.sql"),
        `CREATE TABLE no_down_item (id integer PRIMARY KEY);\n-- +down\n-- comment only\n`,
      );
      await expect(migrate("down", { steps: 1, migrationsDir: tempDir })).rejects.toThrow(
        /empty "-- \+down" rollback section/i,
      );

      const recordedAfterEmpty = await pool.query<{ migration_name: string }>(
        `SELECT migration_name FROM schema_migrations ORDER BY migration_name ASC`,
      );
      expect(recordedAfterEmpty.rows.map((r) => r.migration_name)).toEqual([
        "001_base.sql",
        "002_missing_down.sql",
      ]);

      const tableExists = await pool.query<{ exists: boolean }>(
        `SELECT to_regclass('public.no_down_item') IS NOT NULL AS exists`,
      );
      expect(tableExists.rows[0]?.exists).toBe(true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
