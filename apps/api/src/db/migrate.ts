import fs from "node:fs";
import path from "node:path";
import type { PoolClient, QueryResultRow } from "pg";
import { env } from "../config/env";
import {
  type BaselineState,
  BASELINE_001_TO_007_MIGRATIONS,
  LEGACY_HISTORY_TABLE,
  MIGRATION_008_NAME,
  MIGRATION_009_REVIEWS_NAME,
  MIGRATION_010_WORKFLOW_NAME,
  inspectUntrackedDatabaseBaseline,
} from "./baseline";
import { closePool, getPool } from "./pool";

export interface MigrateOptions {
  migrationsDir?: string;
  steps?: number;
}

export interface MigrationStatus {
  applied: string[];
  pending: string[];
}

export interface MigrationStatusReport extends MigrationStatus {
  trackingTableExists: boolean;
  trackingColumn: "migration_name" | "filename" | null;
  migrationFiles: string[];
  existingTables: string[];
}

export type CliCommand = "up" | "down" | "status" | "seed-only";
export type MigrateCliCommand = CliCommand;

export interface ParsedCliArgs {
  command: CliCommand;
  steps?: number;
}

export interface MigrateCliDeps {
  migrate?: (direction: "up" | "down", options?: MigrateOptions) => Promise<unknown>;
  getStatus?: () => Promise<MigrationStatusReport>;
  closePool?: () => Promise<void>;
  log?: (message: string) => void;
}

export type ReadOnlyQueryFn = <T extends QueryResultRow>(
  sql: string,
  params?: unknown[],
) => Promise<{ rows: T[] }>;

export interface MigrationSections {
  upSql: string;
  downSql: string;
}

export type MarkClientUnsafe = (phase: string, error: unknown) => void;

// Signed 32-bit PostgreSQL advisory lock key pair ("aime" / "migr").
const MIGRATION_LOCK_KEY_1 = 0x61696d65;
const MIGRATION_LOCK_KEY_2 = 0x6d696772;

const VALID_CLI_COMMANDS = new Set<CliCommand>(["up", "down", "status", "seed-only"]);

export function getDefaultMigrationsDir(): string {
  return path.join(env.repoRoot, "db", "migrations");
}

function readMigrationFiles(dir: string = getDefaultMigrationsDir()): string[] {
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--[^\n]*/g, "");
}

function hasExecutableSql(sql: string): boolean {
  return stripSqlComments(sql).trim().length > 0;
}

export function parseUpSql(file: string, rawSql: string): string {
  const normalized = rawSql.replace(/\r\n/g, "\n");
  const parts = normalized.split(/^--\s*\+down[ \t]*$/gm);

  if (parts.length > 2) {
    throw new Error(
      `Migration "${file}" has a malformed rollback section (multiple "-- +down" markers).`,
    );
  }

  const upSql = (parts[0] ?? "").trim();
  if (!hasExecutableSql(upSql)) {
    throw new Error(`Migration "${file}" has an empty up SQL section.`);
  }

  return upSql;
}

export function parseDownSql(file: string, rawSql: string): string {
  const normalized = rawSql.replace(/\r\n/g, "\n");
  const parts = normalized.split(/^--\s*\+down[ \t]*$/gm);

  if (parts.length < 2) {
    throw new Error(`Migration "${file}" is missing a "-- +down" rollback section.`);
  }
  if (parts.length > 2) {
    throw new Error(
      `Migration "${file}" has a malformed rollback section (multiple "-- +down" markers).`,
    );
  }

  const downSql = (parts[1] ?? "").trim();
  if (!hasExecutableSql(downSql)) {
    throw new Error(
      `Migration "${file}" has an empty "-- +down" rollback section; refusing empty rollback.`,
    );
  }

  return downSql;
}

export function parseMigrationSections(file: string, rawSql: string): MigrationSections {
  return {
    upSql: parseUpSql(file, rawSql),
    downSql: parseDownSql(file, rawSql),
  };
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export async function runWithAdvisoryLock<T>(
  client: PoolClient,
  fn: (markUnsafe: MarkClientUnsafe) => Promise<T>,
): Promise<T> {
  let discardClient = false;
  let released = false;
  let lockAcquired = false;
  let hasPrimaryError = false;
  let primaryError: unknown;
  let cleanupError: Error | null = null;
  let result!: T;

  const markUnsafe: MarkClientUnsafe = (phase, error) => {
    discardClient = true;
    const err = toError(error);
    console.error(`[migrate] cleanup error during ${phase}; discarding connection:`, err);
    if (!cleanupError) {
      cleanupError = err;
    }
  };

  try {
    // Migrations and the wait behind another migrator may outlast the API's 5 s / 3 s limits (pool.ts).
    await client.query("SET statement_timeout = 0; SET lock_timeout = 0");
    await client.query(`SELECT pg_advisory_lock($1, $2)`, [
      MIGRATION_LOCK_KEY_1,
      MIGRATION_LOCK_KEY_2,
    ]);
    lockAcquired = true;
    result = await fn(markUnsafe);
  } catch (error) {
    hasPrimaryError = true;
    primaryError = error;
    if (!lockAcquired) {
      discardClient = true;
    }
  } finally {
    if (lockAcquired) {
      try {
        const unlockRes = await client.query<{ unlocked: boolean }>(
          `SELECT pg_advisory_unlock($1, $2) AS unlocked`,
          [MIGRATION_LOCK_KEY_1, MIGRATION_LOCK_KEY_2],
        );
        if (unlockRes.rows[0]?.unlocked !== true) {
          markUnsafe(
            "advisory unlock",
            new Error("pg_advisory_unlock returned false while releasing migration lock."),
          );
        }
      } catch (unlockError) {
        markUnsafe("advisory unlock", unlockError);
      }
    }

    if (!discardClient) {
      try {
        // Hand the connection back with the pool's limits restored.
        await client.query("RESET statement_timeout; RESET lock_timeout");
      } catch (resetError) {
        markUnsafe("limit reset", resetError);
      }
    }

    if (!released) {
      released = true;
      try {
        client.release(discardClient);
      } catch (releaseError) {
        console.error("[migrate] client.release failed:", releaseError);
        if (!cleanupError) {
          cleanupError = toError(releaseError);
        }
      }
    }
  }

  if (hasPrimaryError) {
    throw primaryError;
  }
  if (cleanupError) {
    throw cleanupError;
  }

  return result;
}

export async function ensureSchemaMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      migration_name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function listRecordedMigrations(client: PoolClient): Promise<string[]> {
  const res = await client.query<{ migration_name: string }>(
    `SELECT migration_name
     FROM schema_migrations
     ORDER BY applied_at ASC, migration_name ASC`,
  );
  return res.rows.map((row) => row.migration_name);
}

export function validateRecordedMigrations(recorded: string[], files: string[]): void {
  const recordedSet = new Set(recorded);
  if (recordedSet.size !== recorded.length) {
    throw new Error("Inconsistent migration history: duplicate entries in schema_migrations.");
  }

  const fileSet = new Set(files);
  const unknown = recorded.filter((name) => !fileSet.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `Invalid schema_migrations inventory: unknown or stale migration(s): ${unknown.join(", ")}`,
    );
  }

  const expectedPrefix = files.slice(0, recorded.length);
  const missingPreceding = expectedPrefix.filter((name) => !recordedSet.has(name));
  if (missingPreceding.length > 0) {
    throw new Error(
      `Inconsistent migration history: gap detected in schema_migrations (missing earlier migration(s): ${missingPreceding.join(", ")})`,
    );
  }

  for (let i = 0; i < recorded.length; i += 1) {
    if (recorded[i] !== files[i]) {
      throw new Error(
        `Invalid migration ordering in schema_migrations: expected "${files[i]}" at position ${i + 1}, found "${recorded[i]}"`,
      );
    }
  }
}

export function getExpectedBaselineNames(
  state: Exclude<BaselineState, "empty">,
  files: string[],
): string[] {
  const fileSet = new Set(files);
  const baselineNames: string[] = [...BASELINE_001_TO_007_MIGRATIONS];
  if (state !== "baseline_007") baselineNames.push(MIGRATION_008_NAME);
  if (state === "baseline_009" || state === "baseline_010") baselineNames.push(MIGRATION_009_REVIEWS_NAME);
  if (state === "baseline_010") baselineNames.push(MIGRATION_010_WORKFLOW_NAME);

  for (const name of baselineNames) {
    if (!fileSet.has(name)) {
      throw new Error(`Expected baseline migration file "${name}" was not found in migrations dir.`);
    }
  }

  for (let i = 0; i < baselineNames.length; i += 1) {
    if (files[i] !== baselineNames[i]) {
      throw new Error(
        `Unexpected migration file order: expected "${baselineNames[i]}" at position ${i + 1}, found "${files[i]}"`,
      );
    }
  }

  return baselineNames;
}

async function syncUntrackedBaseline(
  client: PoolClient,
  files: string[],
  markUnsafe: MarkClientUnsafe,
): Promise<string[]> {
  const recorded = await listRecordedMigrations(client);
  if (recorded.length > 0) {
    validateRecordedMigrations(recorded, files);
    return recorded;
  }

  const state = await inspectUntrackedDatabaseBaseline(client);
  if (state === "empty") {
    return [];
  }

  const baselineNames = getExpectedBaselineNames(state, files);

  await client.query("BEGIN");
  try {
    for (const name of baselineNames) {
      await client.query(
        `INSERT INTO schema_migrations (migration_name)
         VALUES ($1)
         ON CONFLICT (migration_name) DO NOTHING`,
        [name],
      );
      console.log(`[migrate] baselined: ${name}`);
    }
    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      markUnsafe("baseline rollback", rollbackError);
    }
    throw error;
  }

  return listRecordedMigrations(client);
}

/**
 * Run tracked, reversible migrations from db/migrations under a PostgreSQL advisory lock.
 * Safely baselines existing 001-007 (or 001-008) databases after schema verification.
 */
export async function migrate(
  direction: "up" | "down" = "up",
  options: MigrateOptions = {},
): Promise<string[]> {
  if (direction !== "up" && direction !== "down") {
    throw new Error(`Invalid migration direction: "${String(direction)}". Expected "up" or "down".`);
  }
  if (options.steps !== undefined && (!Number.isInteger(options.steps) || options.steps < 1)) {
    throw new Error(`Invalid steps option: "${String(options.steps)}". Expected a positive integer.`);
  }

  const dir = options.migrationsDir ?? getDefaultMigrationsDir();
  const files = readMigrationFiles(dir);
  const client = await getPool().connect();

  return runWithAdvisoryLock(client, async (markUnsafe) => {
    // A docker/migrate.mjs history table (filename + checksum) would crash the migration_name
    // queries below. Move it aside, keep it, and let the schema inspector baseline the real state.
    const dockerHistory = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'schema_migrations' AND column_name = 'filename'`,
    );
    if (dockerHistory.rowCount) {
      await client.query(`ALTER TABLE schema_migrations RENAME TO ${LEGACY_HISTORY_TABLE}`);
      console.log(`[migrate] moved docker/migrate.mjs history to ${LEGACY_HISTORY_TABLE}`);
    }
    await ensureSchemaMigrationsTable(client);
    const recorded = await syncUntrackedBaseline(client, files, markUnsafe);
    const recordedSet = new Set(recorded);
    const executed: string[] = [];

    if (direction === "up") {
      const pending = files.filter((file) => !recordedSet.has(file));
      const targets = options.steps !== undefined ? pending.slice(0, options.steps) : pending;

      const parsedTargets = targets.map((file) => {
        const rawSql = fs.readFileSync(path.join(dir, file), "utf8");
        return { file, upSql: parseUpSql(file, rawSql) };
      });

      for (const target of parsedTargets) {
        console.log(`[migrate] up: ${target.file}`);

        await client.query("BEGIN");
        try {
          await client.query(target.upSql);
          await client.query(
            `INSERT INTO schema_migrations (migration_name) VALUES ($1)`,
            [target.file],
          );
          await client.query("COMMIT");
          executed.push(target.file);
        } catch (error) {
          try {
            await client.query("ROLLBACK");
          } catch (rollbackError) {
            markUnsafe(`up rollback (${target.file})`, rollbackError);
          }
          throw error;
        }
      }
      return executed;
    }

    const appliedInReverse = [...recorded].reverse();
    const targets =
      options.steps !== undefined ? appliedInReverse.slice(0, options.steps) : appliedInReverse;

    // Validate all rollback sections strictly before starting any rollback transaction.
    const parsedTargets = targets.map((file) => {
      const rawSql = fs.readFileSync(path.join(dir, file), "utf8");
      return { file, downSql: parseDownSql(file, rawSql) };
    });

    for (const target of parsedTargets) {
      console.log(`[migrate] down: ${target.file}`);

      await client.query("BEGIN");
      try {
        await client.query(target.downSql);
        await client.query(`DELETE FROM schema_migrations WHERE migration_name = $1`, [
          target.file,
        ]);
        await client.query("COMMIT");
        executed.push(target.file);
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          markUnsafe(`down rollback (${target.file})`, rollbackError);
        }
        throw error;
      }
    }

    return executed;
  });
}

async function readTrackingStatus(
  migrationFiles: string[],
  runQuery: ReadOnlyQueryFn,
): Promise<MigrationStatusReport> {
  const regRes = await runQuery<{ tracking_table: string | null }>(
    `SELECT to_regclass('public.schema_migrations')::text AS tracking_table`,
  );
  const trackingTableExists = Boolean(regRes.rows[0]?.tracking_table);

  const tablesRes = await runQuery<{ table_name: string }>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC`,
  );
  const existingTables = tablesRes.rows.map((row) => row.table_name);

  if (!trackingTableExists) {
    return {
      trackingTableExists: false,
      trackingColumn: null,
      migrationFiles,
      applied: [],
      pending: [...migrationFiles],
      existingTables,
    };
  }

  const colRes = await runQuery<{ column_name: string }>(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'schema_migrations'`,
  );
  const trackingCols = new Set(colRes.rows.map((row) => row.column_name));
  const trackingColumn = trackingCols.has("migration_name")
    ? "migration_name"
    : trackingCols.has("filename")
      ? "filename"
      : null;

  if (!trackingColumn) {
    return {
      trackingTableExists: true,
      trackingColumn: null,
      migrationFiles,
      applied: [],
      pending: [...migrationFiles],
      existingTables,
    };
  }

  const orderBy =
    trackingColumn === "migration_name" && trackingCols.has("applied_at")
      ? `ORDER BY applied_at ASC, migration_name ASC`
      : trackingColumn === "migration_name"
        ? `ORDER BY migration_name ASC`
        : `ORDER BY filename ASC`;

  const appliedRes = await runQuery<{ name: string }>(
    trackingColumn === "migration_name"
      ? `SELECT migration_name AS name FROM schema_migrations ${orderBy}`
      : `SELECT filename AS name FROM schema_migrations ${orderBy}`,
  );
  const applied = appliedRes.rows.map((row) => row.name);
  const appliedSet = new Set(applied);

  return {
    trackingTableExists: true,
    trackingColumn,
    migrationFiles,
    applied,
    pending: migrationFiles.filter((file) => !appliedSet.has(file)),
    existingTables,
  };
}

/**
 * Inspect applied and pending migrations without creating or mutating schema_migrations.
 * Supports tracked databases (verifying migration_name or legacy filename columns) and
 * read-only baseline detection for untracked 001-007 or 001-008 databases.
 */
export async function getMigrationStatus(
  migrationsDir: string = getDefaultMigrationsDir(),
  queryFn?: ReadOnlyQueryFn,
): Promise<MigrationStatusReport> {
  const migrationFiles = readMigrationFiles(migrationsDir);

  if (queryFn) {
    return readTrackingStatus(migrationFiles, queryFn);
  }

  const client = await getPool().connect();

  return runWithAdvisoryLock(client, async () => {
    const clientQuery: ReadOnlyQueryFn = (sql, params) => client.query(sql, params);
    const status = await readTrackingStatus(migrationFiles, clientQuery);

    if (status.trackingTableExists) {
      if (status.trackingColumn === "migration_name" && status.applied.length > 0) {
        validateRecordedMigrations(status.applied, migrationFiles);
        return {
          ...status,
          pending: migrationFiles.slice(status.applied.length),
        };
      }
      if (status.applied.length > 0 || status.trackingColumn === null) {
        return status;
      }
    }

    const state = await inspectUntrackedDatabaseBaseline(client);
    if (state === "empty") {
      return status;
    }

    const baselineNames = getExpectedBaselineNames(state, migrationFiles);
    return {
      ...status,
      applied: baselineNames,
      pending: migrationFiles.slice(baselineNames.length),
    };
  });
}

function parsePositiveIntSteps(raw: string | undefined): number {
  if (!raw || !/^[1-9]\d*$/.test(raw)) {
    throw new Error(`Invalid --steps value: "${raw ?? ""}". Expected a positive integer.`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`Invalid --steps value: "${raw}". Expected a positive integer.`);
  }
  return parsed;
}

export function parseCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env,
): ParsedCliArgs {
  let command: CliCommand | undefined;
  let steps: number | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--steps" || arg.startsWith("--steps=")) {
      if (steps !== undefined) {
        throw new Error("Duplicate --steps option.");
      }

      let raw: string | undefined;
      if (arg.startsWith("--steps=")) {
        raw = arg.slice("--steps=".length);
      } else {
        i += 1;
        raw = argv[i];
      }

      steps = parsePositiveIntSteps(raw);
      continue;
    }

    if (arg.startsWith("-")) {
      throw new Error(`Unknown migration CLI option: "${arg}".`);
    }

    if (command !== undefined) {
      throw new Error(`Unexpected positional argument: "${arg}".`);
    }

    if (!VALID_CLI_COMMANDS.has(arg as CliCommand)) {
      throw new Error(
        `Invalid migration command "${arg}" (unknown migration command). Expected one of: up, down, status, seed-only.`,
      );
    }

    command = arg as CliCommand;
  }

  // Fallback for root workspace wrapper `npm run migrate -- <dir> --steps=N` where npm
  // strips `--` before invoking `@ai-mentor/api` and exports `--steps` via `npm_config_steps`.
  if (steps === undefined && typeof envVars.npm_config_steps === "string") {
    steps = parsePositiveIntSteps(envVars.npm_config_steps);
  }

  const resolvedCommand: CliCommand = command ?? "up";
  if (steps !== undefined && resolvedCommand !== "up" && resolvedCommand !== "down") {
    throw new Error(`--steps is only supported with "up" or "down", not "${resolvedCommand}".`);
  }

  return steps !== undefined ? { command: resolvedCommand, steps } : { command: resolvedCommand };
}

export function parseMigrateCliArgs(argv: string[]): MigrateCliCommand {
  if (argv.length === 0) {
    return "up";
  }

  if (argv.length > 1) {
    throw new Error(
      `Unexpected arguments: "${argv.join(" ")}". Expected zero arguments or one command: up, down, status, seed-only.`,
    );
  }

  const requested = argv[0];
  if (!VALID_CLI_COMMANDS.has(requested as MigrateCliCommand)) {
    throw new Error(
      `Unknown migration command "${requested}". Expected one of: up, down, status, seed-only.`,
    );
  }

  return requested as MigrateCliCommand;
}

export async function runMigrateCli(
  argv: string[],
  deps: MigrateCliDeps = {},
): Promise<CliCommand> {
  const parsed = parseCliArgs(argv);
  const log = deps.log ?? console.log;

  if (parsed.command === "seed-only") {
    return parsed.command;
  }

  const runClosePool = deps.closePool ?? closePool;

  if (parsed.command === "status") {
    try {
      const status = await (deps.getStatus ?? (() => getMigrationStatus()))();
      if (status.trackingTableExists && status.trackingColumn) {
        log(`[migrate] status: schema_migrations present (column: ${status.trackingColumn})`);
        log(`[migrate] applied (${status.applied.length}): ${status.applied.join(", ") || "none"}`);
        log(`[migrate] pending (${status.pending.length}): ${status.pending.join(", ") || "none"}`);
      } else if (status.trackingTableExists) {
        log(
          `[migrate] status: schema_migrations exists without a recognized name column (read-only check; no migrations executed)`,
        );
        log(
          `[migrate] existing public tables (${status.existingTables.length}): ${status.existingTables.join(", ") || "none"}`,
        );
        log(
          `[migrate] migration files (${status.migrationFiles.length}): ${status.migrationFiles.join(", ")}`,
        );
      } else {
        log(
          `[migrate] status: schema_migrations table not present (read-only check; no migrations executed)`,
        );
        log(
          `[migrate] existing public tables (${status.existingTables.length}): ${status.existingTables.join(", ") || "none"}`,
        );
        log(
          `[migrate] applied (${status.applied.length}): ${status.applied.join(", ") || "none"}`,
        );
        log(
          `[migrate] pending (${status.pending.length}): ${status.pending.join(", ") || "none"}`,
        );
      }
      return parsed.command;
    } finally {
      await runClosePool();
    }
  }

  try {
    const runMigrate = deps.migrate ?? migrate;
    if (parsed.steps !== undefined) {
      await runMigrate(parsed.command, { steps: parsed.steps });
    } else {
      await runMigrate(parsed.command);
    }
    log("[migrate] done");
    return parsed.command;
  } finally {
    await runClosePool();
  }
}

export function isCliEntrypoint(
  argv: string[] = process.argv,
  requireMain: unknown = typeof require !== "undefined" ? require.main : undefined,
  currentModule: unknown = typeof module !== "undefined" ? module : undefined,
  currentFilename: string | undefined = typeof __filename === "string" ? __filename : undefined,
): boolean {
  if (currentModule !== undefined && requireMain !== undefined && requireMain === currentModule) {
    return true;
  }

  if (typeof argv[1] !== "string" || argv[1].length === 0 || !currentFilename) {
    return false;
  }

  try {
    return fs.realpathSync(path.resolve(argv[1])) === fs.realpathSync(path.resolve(currentFilename));
  } catch {
    return path.resolve(argv[1]) === path.resolve(currentFilename);
  }
}

if (isCliEntrypoint()) {
  runMigrateCli(process.argv.slice(2)).catch((error) => {
    console.error("[migrate] failed:", error);
    process.exitCode = 1;
  });
}
