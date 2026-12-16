import type { PoolClient } from "pg";

export type BaselineState =
  | "empty"
  | "baseline_007"
  | "baseline_008"
  | "baseline_009"
  | "baseline_010";

interface ColumnSpec {
  name: string;
  udtName: string;
  nullable?: boolean;
}

interface ForeignKeySpec {
  column: string;
  referencesTable: string;
  referencesColumn: string;
  onDelete: "c" | "r";
}

interface IndexSpec {
  name: string;
  unique: boolean;
  columns: string[];
  wherePredicate?: string;
}

interface TableSpec {
  migration: string;
  table: string;
  columns: ColumnSpec[];
  primaryKey: string[];
  uniqueSets?: string[][];
  foreignKeys?: ForeignKeySpec[];
  checkDefs?: string[];
  indexes?: IndexSpec[];
}

export const MIGRATION_009_REVIEWS_NAME = "009_reviews.sql";
export const MIGRATION_010_WORKFLOW_NAME = "010_workflow.sql";
/** docker/migrate.mjs kept filename+checksum history under schema_migrations; the runner moves it here. */
export const LEGACY_HISTORY_TABLE = "schema_migrations_legacy";

export const BASELINE_001_TO_007_MIGRATIONS = [
  "001_identity.sql",
  "002_reference_catalog.sql",
  "003_skill_verification.sql",
  "004_learning.sql",
  "005_reusable_content.sql",
  "006_operational_tables.sql",
  "007_auth_columns.sql",
] as const;

export const MIGRATION_008_NAME = "008_phase1_schema_fixes.sql";

export const ALL_MERGED_BASELINE_MIGRATIONS = [
  "001_identity.sql",
  "002_reference_catalog.sql",
  "003_skill_verification.sql",
  "004_learning.sql",
  "005_reusable_content.sql",
  "006_operational_tables.sql",
  "007_auth_columns.sql",
  MIGRATION_008_NAME,
  MIGRATION_009_REVIEWS_NAME,
  MIGRATION_010_WORKFLOW_NAME,
  "011_quiz_path_rebuild.sql",
  "012_backfill_target_role.sql",
] as const;

const BASELINE_SPECS: TableSpec[] = [
  {
    migration: "001_identity.sql / 007_auth_columns.sql",
    table: "users",
    columns: [
      { name: "user_id", udtName: "uuid", nullable: false },
      { name: "email", udtName: "text", nullable: false },
      { name: "login_provider", udtName: "text", nullable: false },
      { name: "created_at", udtName: "timestamptz", nullable: false },
      { name: "password_hash", udtName: "text", nullable: true },
      { name: "google_uid", udtName: "text", nullable: true },
      { name: "name", udtName: "text", nullable: true },
      { name: "first_name", udtName: "text", nullable: true },
      { name: "last_name", udtName: "text", nullable: true },
      { name: "avatar_url", udtName: "text", nullable: true },
      { name: "role", udtName: "text", nullable: false },
      { name: "status", udtName: "text", nullable: false },
      { name: "updated_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["user_id"],
    uniqueSets: [["email"]],
    checkDefs: [
      "CHECK ((login_provider = ANY (ARRAY['email'::text, 'google'::text])))",
      "CHECK ((role = ANY (ARRAY['learner'::text, 'admin'::text])))",
      "CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text, 'blocked'::text])))",
    ],
    indexes: [
      {
        name: "idx_users_google_uid",
        unique: true,
        columns: ["google_uid"],
        wherePredicate: "(google_uid IS NOT NULL)",
      },
    ],
  },
  {
    migration: "001_identity.sql",
    table: "student_profile",
    columns: [
      { name: "profile_id", udtName: "uuid", nullable: false },
      { name: "user_id", udtName: "uuid", nullable: false },
      { name: "qualification", udtName: "text", nullable: false },
      { name: "study_year", udtName: "int4", nullable: false },
      { name: "languages", udtName: "_text", nullable: false },
      { name: "syllabus_subjects", udtName: "_text", nullable: false },
      { name: "form_progress", udtName: "int4", nullable: false },
    ],
    primaryKey: ["profile_id"],
    uniqueSets: [["user_id"]],
    foreignKeys: [
      { column: "user_id", referencesTable: "users", referencesColumn: "user_id", onDelete: "c" },
    ],
    checkDefs: [
      "CHECK ((study_year > 0))",
      "CHECK (((form_progress >= 0) AND (form_progress <= 100)))",
    ],
    indexes: [{ name: "idx_student_profile_user", unique: false, columns: ["user_id"] }],
  },
  {
    migration: "002_reference_catalog.sql",
    table: "skills",
    columns: [
      { name: "skill_id", udtName: "uuid", nullable: false },
      { name: "skill_key", udtName: "text", nullable: false },
      { name: "skill_name", udtName: "text", nullable: false },
    ],
    primaryKey: ["skill_id"],
    uniqueSets: [["skill_key"]],
    indexes: [{ name: "idx_skills_key", unique: false, columns: ["skill_key"] }],
  },
  {
    migration: "002_reference_catalog.sql",
    table: "roles",
    columns: [
      { name: "role_id", udtName: "uuid", nullable: false },
      { name: "role_name", udtName: "text", nullable: false },
      { name: "description", udtName: "text", nullable: false },
    ],
    primaryKey: ["role_id"],
    uniqueSets: [["role_name"]],
  },
  {
    migration: "002_reference_catalog.sql",
    table: "role_skills",
    columns: [
      { name: "role_id", udtName: "uuid", nullable: false },
      { name: "skill_id", udtName: "uuid", nullable: false },
      { name: "target_level", udtName: "int4", nullable: false },
      { name: "importance", udtName: "int4", nullable: false },
      { name: "stage", udtName: "int4", nullable: false },
      { name: "prerequisites", udtName: "_text", nullable: false },
    ],
    primaryKey: ["role_id", "skill_id"],
    foreignKeys: [
      { column: "role_id", referencesTable: "roles", referencesColumn: "role_id", onDelete: "c" },
      { column: "skill_id", referencesTable: "skills", referencesColumn: "skill_id", onDelete: "c" },
    ],
    checkDefs: [
      "CHECK (((target_level >= 0) AND (target_level <= 3)))",
      "CHECK (((importance >= 1) AND (importance <= 3)))",
      "CHECK (((stage >= 1) AND (stage <= 4)))",
    ],
    indexes: [{ name: "idx_role_skills_role", unique: false, columns: ["role_id"] }],
  },
  {
    migration: "003_skill_verification.sql",
    table: "student_skills",
    columns: [
      { name: "student_id", udtName: "uuid", nullable: false },
      { name: "skill_id", udtName: "uuid", nullable: false },
      { name: "declared_level", udtName: "int4", nullable: true },
      { name: "verified_level", udtName: "int4", nullable: true },
    ],
    primaryKey: ["student_id", "skill_id"],
    foreignKeys: [
      { column: "student_id", referencesTable: "users", referencesColumn: "user_id", onDelete: "c" },
      { column: "skill_id", referencesTable: "skills", referencesColumn: "skill_id", onDelete: "c" },
    ],
    checkDefs: [
      "CHECK (((declared_level >= 0) AND (declared_level <= 3)))",
      "CHECK (((verified_level >= 0) AND (verified_level <= 3)))",
    ],
  },
  {
    migration: "003_skill_verification.sql",
    table: "quiz_results",
    columns: [
      { name: "quiz_id", udtName: "uuid", nullable: false },
      { name: "student_id", udtName: "uuid", nullable: false },
      { name: "skill_id", udtName: "uuid", nullable: false },
      { name: "score", udtName: "int4" },
      { name: "verified_level", udtName: "int4", nullable: true },
      { name: "created_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["quiz_id"],
    foreignKeys: [
      { column: "student_id", referencesTable: "users", referencesColumn: "user_id", onDelete: "c" },
      { column: "skill_id", referencesTable: "skills", referencesColumn: "skill_id", onDelete: "c" },
    ],
    checkDefs: [
      "CHECK (((score >= 0) AND (score <= 10)))",
      "CHECK (((verified_level >= 0) AND (verified_level <= 3)))",
    ],
    indexes: [{ name: "idx_quiz_results_student", unique: false, columns: ["student_id"] }],
  },
  {
    migration: "003_skill_verification.sql",
    table: "quiz_questions",
    columns: [
      { name: "question_id", udtName: "uuid", nullable: false },
      { name: "quiz_id", udtName: "uuid", nullable: false },
      { name: "kind", udtName: "text", nullable: false },
      { name: "prompt", udtName: "text", nullable: false },
      { name: "options", udtName: "jsonb", nullable: false },
      { name: "correct_option", udtName: "int4", nullable: false },
      { name: "explanation", udtName: "text", nullable: false },
    ],
    primaryKey: ["question_id"],
    foreignKeys: [
      { column: "quiz_id", referencesTable: "quiz_results", referencesColumn: "quiz_id", onDelete: "c" },
    ],
    checkDefs: [
      "CHECK ((kind = ANY (ARRAY['skill_quiz'::text, 'lesson_check'::text])))",
      "CHECK (((correct_option >= 0) AND (correct_option <= 3)))",
    ],
    indexes: [{ name: "idx_quiz_questions_quiz", unique: false, columns: ["quiz_id"] }],
  },
  {
    migration: "004_learning.sql",
    table: "learning_path",
    columns: [
      { name: "path_id", udtName: "uuid", nullable: false },
      { name: "student_id", udtName: "uuid", nullable: false },
      { name: "role_id", udtName: "uuid", nullable: false },
      { name: "progress", udtName: "int4", nullable: false },
      { name: "created_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["path_id"],
    foreignKeys: [
      { column: "student_id", referencesTable: "users", referencesColumn: "user_id", onDelete: "c" },
      { column: "role_id", referencesTable: "roles", referencesColumn: "role_id", onDelete: "r" },
    ],
    checkDefs: ["CHECK (((progress >= 0) AND (progress <= 100)))"],
    indexes: [{ name: "idx_learning_path_student", unique: false, columns: ["student_id"] }],
  },
  {
    migration: "004_learning.sql",
    table: "topic_progress",
    columns: [
      { name: "progress_id", udtName: "uuid", nullable: false },
      { name: "path_id", udtName: "uuid", nullable: false },
      { name: "topic", udtName: "text", nullable: false },
      { name: "done", udtName: "bool", nullable: false },
    ],
    primaryKey: ["progress_id"],
    foreignKeys: [
      { column: "path_id", referencesTable: "learning_path", referencesColumn: "path_id", onDelete: "c" },
    ],
    indexes: [{ name: "idx_topic_progress_path", unique: false, columns: ["path_id"] }],
  },
  {
    migration: "005_reusable_content.sql",
    table: "topic_outlines",
    columns: [
      { name: "outline_id", udtName: "uuid", nullable: false },
      { name: "skill_key", udtName: "text", nullable: false },
      { name: "verified_level", udtName: "int4", nullable: false },
      { name: "topics", udtName: "jsonb", nullable: false },
      { name: "prompt_version", udtName: "text", nullable: false },
      { name: "created_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["outline_id"],
    uniqueSets: [["skill_key", "verified_level", "prompt_version"]],
    checkDefs: ["CHECK (((verified_level >= 0) AND (verified_level <= 3)))"],
    indexes: [
      {
        name: "idx_outline_lookup",
        unique: false,
        columns: ["skill_key", "verified_level", "prompt_version"],
      },
    ],
  },
  {
    migration: "005_reusable_content.sql",
    table: "lessons",
    columns: [
      { name: "lesson_id", udtName: "uuid", nullable: false },
      { name: "skill_key", udtName: "text", nullable: false },
      { name: "topic", udtName: "text", nullable: false },
      { name: "verified_level", udtName: "int4", nullable: false },
      { name: "content", udtName: "jsonb", nullable: false },
      { name: "prompt_version", udtName: "text", nullable: false },
      { name: "created_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["lesson_id"],
    uniqueSets: [["skill_key", "topic", "verified_level", "prompt_version"]],
    checkDefs: ["CHECK (((verified_level >= 0) AND (verified_level <= 3)))"],
    indexes: [
      {
        name: "idx_lesson_lookup",
        unique: false,
        columns: ["skill_key", "topic", "verified_level", "prompt_version"],
      },
    ],
  },
  {
    migration: "006_operational_tables.sql",
    table: "ai_generation_logs",
    columns: [
      { name: "log_id", udtName: "uuid", nullable: false },
      { name: "student_id", udtName: "uuid", nullable: true },
      { name: "task", udtName: "text", nullable: false },
      { name: "skill_key", udtName: "text", nullable: false },
      { name: "provider", udtName: "text", nullable: false },
      { name: "prompt_version", udtName: "text", nullable: false },
      { name: "retry_count", udtName: "int4", nullable: false },
      { name: "created_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["log_id"],
    indexes: [{ name: "idx_ai_logs_student", unique: false, columns: ["student_id"] }],
  },
  {
    migration: "006_operational_tables.sql",
    table: "ai_quota_events",
    columns: [
      { name: "event_id", udtName: "uuid", nullable: false },
      { name: "student_id", udtName: "uuid", nullable: false },
      { name: "occurred_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["event_id"],
    indexes: [
      { name: "idx_quota_student", unique: false, columns: ["student_id", "occurred_at"] },
    ],
  },
  {
    migration: "006_operational_tables.sql",
    table: "audit_logs",
    columns: [
      { name: "audit_id", udtName: "uuid", nullable: false },
      { name: "actor_id", udtName: "uuid", nullable: true },
      { name: "action", udtName: "text", nullable: false },
      { name: "resource", udtName: "text", nullable: false },
      { name: "metadata", udtName: "jsonb", nullable: false },
      { name: "created_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["audit_id"],
    indexes: [{ name: "idx_audit_actor", unique: false, columns: ["actor_id"] }],
  },
  {
    migration: "006_operational_tables.sql",
    table: "prompt_registry",
    columns: [
      { name: "prompt_key", udtName: "text", nullable: false },
      { name: "prompt_version", udtName: "text", nullable: false },
      { name: "body", udtName: "text", nullable: false },
      { name: "active", udtName: "bool", nullable: false },
      { name: "updated_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["prompt_key"],
  },
  {
    migration: "006_operational_tables.sql",
    table: "feature_flag_overrides",
    columns: [
      { name: "flag_key", udtName: "text", nullable: false },
      { name: "enabled", udtName: "bool", nullable: false },
      { name: "updated_by", udtName: "uuid", nullable: true },
      { name: "updated_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["flag_key"],
  },
  {
    migration: "006_operational_tables.sql",
    table: "idempotency_records",
    columns: [
      { name: "idempotency_key", udtName: "text", nullable: false },
      { name: "student_id", udtName: "uuid", nullable: false },
      { name: "response", udtName: "jsonb", nullable: false },
      { name: "created_at", udtName: "timestamptz", nullable: false },
    ],
    primaryKey: ["idempotency_key"],
  },
];

const TOPIC_PROGRESS_008_COLUMNS: ColumnSpec[] = [
  { name: "skill_key", udtName: "text", nullable: false },
  { name: "topic_order", udtName: "int4", nullable: false },
];

const TOPIC_PROGRESS_008_CHECK_DEF = "CHECK ((topic_order >= 1))";

const TOPIC_PROGRESS_008_INDEX: IndexSpec = {
  name: "idx_topic_progress_path_order",
  unique: false,
  columns: ["path_id", "skill_key", "topic_order"],
};

const STUDENT_PROFILE_WORKFLOW_COLUMN: ColumnSpec = {
  name: "target_role",
  udtName: "text",
  nullable: false,
};

const QUIZ_RESULTS_WORKFLOW_COLUMNS: ColumnSpec[] = [
  { name: "quiz_mode", udtName: "text", nullable: false },
  { name: "quiz_level", udtName: "int4", nullable: true },
  { name: "submitted_at", udtName: "timestamptz", nullable: true },
  { name: "path_id", udtName: "uuid", nullable: true },
  { name: "topic", udtName: "text", nullable: true },
];

const QUIZ_RESULTS_WORKFLOW_FK: ForeignKeySpec = {
  column: "path_id",
  referencesTable: "learning_path",
  referencesColumn: "path_id",
  onDelete: "c",
};

const QUIZ_RESULTS_WORKFLOW_CHECKS = [
  "CHECK ((quiz_mode = ANY (ARRAY['initial'::text, 'retest'::text, 'lesson_check'::text])))",
  "CHECK (((quiz_level >= 0) AND (quiz_level <= 3)))",
];

const QUIZ_RESULTS_WORKFLOW_INDEX: IndexSpec = {
  name: "idx_quiz_results_mode",
  unique: false,
  columns: ["student_id", "quiz_mode", "created_at"],
};

const REVIEWS_009_SPEC: TableSpec = {
  migration: MIGRATION_009_REVIEWS_NAME,
  table: "reviews",
  columns: [
    { name: "review_id", udtName: "uuid", nullable: false },
    { name: "user_id", udtName: "uuid", nullable: false },
    { name: "role", udtName: "text", nullable: false },
    { name: "rating", udtName: "int4", nullable: false },
    { name: "title", udtName: "text", nullable: false },
    { name: "body", udtName: "text", nullable: false },
    { name: "created_at", udtName: "timestamptz", nullable: false },
  ],
  primaryKey: ["review_id"],
  foreignKeys: [
    { column: "user_id", referencesTable: "users", referencesColumn: "user_id", onDelete: "c" },
  ],
  checkDefs: ["CHECK (((rating >= 1) AND (rating <= 5)))"],
  indexes: [
    { name: "idx_reviews_created", unique: false, columns: ["created_at"] },
    { name: "idx_reviews_rating", unique: false, columns: ["rating"] },
  ],
};

function sameColumns(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function normalizeSqlDef(def: string | null | undefined): string {
  return (def ?? "").trim().replace(/\s+/g, " ");
}

function formatDeleteAction(code: string | null): string {
  switch (code) {
    case "c":
      return "CASCADE";
    case "r":
      return "RESTRICT";
    case "a":
      return "NO ACTION";
    case "n":
      return "SET NULL";
    case "d":
      return "SET DEFAULT";
    default:
      return code ?? "UNKNOWN";
  }
}

interface ActualColumnInfo {
  nullable: boolean;
  udtName: string;
}

interface ActualConstraintInfo {
  constraint_name: string;
  constraint_type: "p" | "u" | "f" | "c";
  columns: string[] | null;
  ref_table: string | null;
  ref_columns: string[] | null;
  delete_type: string | null;
  definition: string;
}

interface ActualIndexInfo {
  index_name: string;
  is_unique: boolean;
  columns: string[] | null;
  where_predicate: string | null;
}

async function listPublicTables(client: PoolClient): Promise<Set<string>> {
  const res = await client.query<{ table_name: string }>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  return new Set(res.rows.map((r) => r.table_name));
}

async function getTableColumns(
  client: PoolClient,
  table: string,
): Promise<Map<string, ActualColumnInfo>> {
  const res = await client.query<{ column_name: string; is_nullable: string; udt_name: string }>(
    `SELECT column_name, is_nullable, udt_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  return new Map(
    res.rows.map((r) => [
      r.column_name,
      { nullable: r.is_nullable === "YES", udtName: r.udt_name },
    ]),
  );
}

async function getTableConstraints(
  client: PoolClient,
  table: string,
): Promise<ActualConstraintInfo[]> {
  const res = await client.query<ActualConstraintInfo>(
    `SELECT
       con.conname AS constraint_name,
       con.contype AS constraint_type,
       (
         SELECT array_agg(att.attname::text ORDER BY u.ord)
         FROM unnest(con.conkey) WITH ORDINALITY AS u(attnum, ord)
         JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = u.attnum
       ) AS columns,
       ref_rel.relname AS ref_table,
       (
         SELECT array_agg(ref_att.attname::text ORDER BY u.ord)
         FROM unnest(con.confkey) WITH ORDINALITY AS u(attnum, ord)
         JOIN pg_attribute ref_att ON ref_att.attrelid = ref_rel.oid AND ref_att.attnum = u.attnum
       ) AS ref_columns,
       con.confdeltype::text AS delete_type,
       pg_get_constraintdef(con.oid) AS definition
     FROM pg_constraint con
     JOIN pg_class rel ON rel.oid = con.conrelid
     JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     LEFT JOIN pg_class ref_rel ON ref_rel.oid = con.confrelid
     WHERE nsp.nspname = 'public' AND rel.relname = $1`,
    [table],
  );
  return res.rows;
}

async function getTableIndexes(
  client: PoolClient,
  table: string,
): Promise<Map<string, ActualIndexInfo>> {
  const res = await client.query<ActualIndexInfo>(
    `SELECT
       idx_cls.relname AS index_name,
       ix.indisunique AS is_unique,
       (
         SELECT array_agg(att.attname::text ORDER BY u.ord)
         FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS u(attnum, ord)
         JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = u.attnum
       ) AS columns,
       pg_get_expr(ix.indpred, ix.indrelid) AS where_predicate
     FROM pg_index ix
     JOIN pg_class idx_cls ON idx_cls.oid = ix.indexrelid
     JOIN pg_class tbl ON tbl.oid = ix.indrelid
     JOIN pg_namespace nsp ON nsp.oid = tbl.relnamespace
     WHERE nsp.nspname = 'public' AND tbl.relname = $1`,
    [table],
  );
  return new Map(res.rows.map((row) => [row.index_name, row]));
}

function verifyIndexSpec(
  table: string,
  expected: IndexSpec,
  indexes: Map<string, ActualIndexInfo>,
  issues: string[],
): void {
  const actual = indexes.get(expected.name);
  if (!actual) {
    issues.push(`Table "${table}" missing index "${expected.name}"`);
    return;
  }
  if (actual.is_unique !== expected.unique) {
    issues.push(
      `Index "${expected.name}" on "${table}" uniqueness mismatch (expected ${expected.unique ? "UNIQUE" : "NON-UNIQUE"})`,
    );
  }
  if (!sameColumns(actual.columns ?? [], expected.columns)) {
    issues.push(
      `Index "${expected.name}" on "${table}" columns mismatch (expected (${expected.columns.join(", ")}), got (${(actual.columns ?? []).join(", ")}))`,
    );
  }
  const expectedPred = normalizeSqlDef(expected.wherePredicate);
  const actualPred = normalizeSqlDef(actual.where_predicate);
  if (expectedPred !== actualPred) {
    issues.push(
      `Index "${expected.name}" on "${table}" partial predicate mismatch (expected "${expectedPred}", got "${actualPred}")`,
    );
  }
}

function verifyTableSpec(
  spec: TableSpec,
  cols: Map<string, ActualColumnInfo>,
  constraints: ActualConstraintInfo[],
  indexes: Map<string, ActualIndexInfo>,
  issues: string[],
  options: {
    extraAllowedColumns?: ColumnSpec[];
    extraAllowedFks?: ForeignKeySpec[];
    extraAllowedCheckDefs?: string[];
  } = {},
): void {
  for (const col of spec.columns) {
    const actual = cols.get(col.name);
    if (!actual) {
      issues.push(`Missing column "${spec.table}.${col.name}"`);
      continue;
    }
    if (actual.udtName !== col.udtName) {
      issues.push(
        `Column "${spec.table}.${col.name}" data type mismatch (expected ${col.udtName}, got ${actual.udtName})`,
      );
    }
    if (col.nullable !== undefined && actual.nullable !== col.nullable) {
      issues.push(
        `Column "${spec.table}.${col.name}" nullability mismatch (expected ${col.nullable ? "NULL" : "NOT NULL"})`,
      );
    }
  }

  const allowedColNames = new Set(spec.columns.map((c) => c.name));
  for (const extraCol of options.extraAllowedColumns ?? []) {
    allowedColNames.add(extraCol.name);
  }
  for (const actualColName of cols.keys()) {
    if (!allowedColNames.has(actualColName)) {
      issues.push(`Unexpected column "${spec.table}.${actualColName}" on managed table`);
    }
  }

  const pk = constraints.find((c) => c.constraint_type === "p");
  if (!pk || !sameColumns(pk.columns ?? [], spec.primaryKey)) {
    issues.push(
      `Table "${spec.table}" missing expected primary key (${spec.primaryKey.join(", ")})`,
    );
  }

  for (const uniqueCols of spec.uniqueSets ?? []) {
    const hasUnique = constraints.some(
      (c) =>
        (c.constraint_type === "u" || c.constraint_type === "p") &&
        sameColumns(c.columns ?? [], uniqueCols),
    );
    if (!hasUnique) {
      issues.push(
        `Table "${spec.table}" missing UNIQUE constraint on (${uniqueCols.join(", ")})`,
      );
    }
  }

  if (spec.table !== "topic_progress") {
    for (const c of constraints.filter((row) => row.constraint_type === "u")) {
      const matchesExpected = (spec.uniqueSets ?? []).some((u) =>
        sameColumns(c.columns ?? [], u),
      );
      if (!matchesExpected) {
        issues.push(
          `Unexpected UNIQUE constraint "${c.constraint_name}" (${(c.columns ?? []).join(", ")}) on "${spec.table}"`,
        );
      }
    }
  }

  for (const fk of spec.foreignKeys ?? []) {
    const matchingFk = constraints.find(
      (c) =>
        c.constraint_type === "f" &&
        sameColumns(c.columns ?? [], [fk.column]) &&
        c.ref_table === fk.referencesTable &&
        sameColumns(c.ref_columns ?? [], [fk.referencesColumn]),
    );
    if (!matchingFk) {
      issues.push(
        `Table "${spec.table}" missing FK (${fk.column}) -> ${fk.referencesTable}(${fk.referencesColumn})`,
      );
    } else if (matchingFk.delete_type !== fk.onDelete) {
      issues.push(
        `Table "${spec.table}" FK (${fk.column}) -> ${fk.referencesTable}(${fk.referencesColumn}) delete rule mismatch (expected ${formatDeleteAction(fk.onDelete)}, got ${formatDeleteAction(matchingFk.delete_type)})`,
      );
    }
  }

  const allAllowedFks = [...(spec.foreignKeys ?? []), ...(options.extraAllowedFks ?? [])];
  for (const c of constraints.filter((row) => row.constraint_type === "f")) {
    const matchesAllowedFk = allAllowedFks.some(
      (fk) =>
        sameColumns(c.columns ?? [], [fk.column]) &&
        c.ref_table === fk.referencesTable &&
        sameColumns(c.ref_columns ?? [], [fk.referencesColumn]),
    );
    if (!matchesAllowedFk) {
      issues.push(`Unexpected foreign key "${c.constraint_name}" on "${spec.table}"`);
    }
  }

  // Verify CHECK constraint definitions independent of pg_constraint.conkey.
  const actualChecks = constraints
    .filter((c) => c.constraint_type === "c")
    .map((c) => normalizeSqlDef(c.definition));

  for (const expectedCheck of spec.checkDefs ?? []) {
    const normalizedExpected = normalizeSqlDef(expectedCheck);
    if (!actualChecks.includes(normalizedExpected)) {
      issues.push(`Table "${spec.table}" missing expected CHECK constraint: ${expectedCheck}`);
    }
  }

  if (spec.table !== "topic_progress") {
    const allowedChecks = new Set(
      [...(spec.checkDefs ?? []), ...(options.extraAllowedCheckDefs ?? [])].map(normalizeSqlDef),
    );
    for (const actualCheck of actualChecks) {
      if (!allowedChecks.has(actualCheck)) {
        issues.push(`Unexpected CHECK constraint on "${spec.table}": ${actualCheck}`);
      }
    }
  }

  for (const idxSpec of spec.indexes ?? []) {
    verifyIndexSpec(spec.table, idxSpec, indexes, issues);
  }
}

export async function inspectUntrackedDatabaseBaseline(client: PoolClient): Promise<BaselineState> {
  const existingTables = await listPublicTables(client);
  const managedTables = BASELINE_SPECS.map((s) => s.table);
  const knownTables = new Set([...managedTables, REVIEWS_009_SPEC.table]);
  const presentKnown = [...knownTables].filter((t) => existingTables.has(t));

  if (presentKnown.length === 0) {
    return "empty";
  }

  const issues: string[] = [];

  for (const tableName of existingTables) {
    if (tableName !== "schema_migrations" && tableName !== LEGACY_HISTORY_TABLE && !knownTables.has(tableName)) {
      issues.push(
        `Unexpected table "${tableName}" exists in public schema; refusing unsafe automatic baseline`,
      );
    }
  }

  for (const spec of BASELINE_SPECS) {
    if (!existingTables.has(spec.table)) {
      issues.push(`Missing table "${spec.table}" (expected from ${spec.migration})`);
      continue;
    }

    const cols = await getTableColumns(client, spec.table);
    const constraints = await getTableConstraints(client, spec.table);
    const indexes = await getTableIndexes(client, spec.table);

    verifyTableSpec(spec, cols, constraints, indexes, issues, {
      extraAllowedColumns:
        spec.table === "topic_progress"
          ? TOPIC_PROGRESS_008_COLUMNS
          : spec.table === "student_profile"
            ? [STUDENT_PROFILE_WORKFLOW_COLUMN]
            : spec.table === "quiz_results"
              ? QUIZ_RESULTS_WORKFLOW_COLUMNS
              : undefined,
      extraAllowedFks: spec.table === "quiz_results" ? [QUIZ_RESULTS_WORKFLOW_FK] : undefined,
      extraAllowedCheckDefs:
        spec.table === "quiz_results" ? QUIZ_RESULTS_WORKFLOW_CHECKS : undefined,
    });
  }

  const hasReviewsTable = existingTables.has(REVIEWS_009_SPEC.table);
  if (hasReviewsTable) {
    const reviewsCols = await getTableColumns(client, REVIEWS_009_SPEC.table);
    const reviewsConstraints = await getTableConstraints(client, REVIEWS_009_SPEC.table);
    const reviewsIndexes = await getTableIndexes(client, REVIEWS_009_SPEC.table);
    verifyTableSpec(REVIEWS_009_SPEC, reviewsCols, reviewsConstraints, reviewsIndexes, issues);
  }

  if (issues.length > 0) {
    throw new Error(
      `Database is partially initialized or inconsistent; refusing to record baseline 001-007:\n- ${issues.join("\n- ")}`,
    );
  }

  // Verify 008_phase1_schema_fixes (pre-008 vs post-008).
  const studentProfileCols = await getTableColumns(client, "student_profile");
  const quizCols = await getTableColumns(client, "quiz_results");
  const quizConstraints = await getTableConstraints(client, "quiz_results");
  const quizIndexes = await getTableIndexes(client, "quiz_results");
  const topicCols = await getTableColumns(client, "topic_progress");
  const topicConstraints = await getTableConstraints(client, "topic_progress");
  const topicIndexes = await getTableIndexes(client, "topic_progress");

  const scoreCol = quizCols.get("score");
  const scoreNullable = scoreCol?.nullable === true;
  const skillKeyCol = topicCols.get("skill_key");
  const topicOrderCol = topicCols.get("topic_order");
  const hasSkillKey = skillKeyCol !== undefined;
  const hasTopicOrder = topicOrderCol !== undefined;

  const uniqueConstraints = topicConstraints.filter((c) => c.constraint_type === "u");
  const hasOldTopicUnique = uniqueConstraints.some((c) =>
    sameColumns(c.columns ?? [], ["path_id", "topic"]),
  );
  const hasNewTopicUnique = uniqueConstraints.some((c) =>
    sameColumns(c.columns ?? [], ["path_id", "skill_key", "topic"]),
  );

  const topicChecks = topicConstraints
    .filter((c) => c.constraint_type === "c")
    .map((c) => normalizeSqlDef(c.definition));
  const hasTopicOrderCheck = topicChecks.includes(normalizeSqlDef(TOPIC_PROGRESS_008_CHECK_DEF));

  const topicOrderIndexIssues: string[] = [];
  verifyIndexSpec("topic_progress", TOPIC_PROGRESS_008_INDEX, topicIndexes, topicOrderIndexIssues);
  const hasValidTopicOrderIndex = topicOrderIndexIssues.length === 0;
  const hasAnyTopicOrderIndex = topicIndexes.has(TOPIC_PROGRESS_008_INDEX.name);

  const isPre008 =
    !scoreNullable &&
    !hasSkillKey &&
    !hasTopicOrder &&
    uniqueConstraints.length === 1 &&
    hasOldTopicUnique &&
    !hasNewTopicUnique &&
    topicChecks.length === 0 &&
    !hasAnyTopicOrderIndex;

  const isPost008 =
    scoreNullable &&
    skillKeyCol?.udtName === "text" &&
    skillKeyCol.nullable === false &&
    topicOrderCol?.udtName === "int4" &&
    topicOrderCol.nullable === false &&
    uniqueConstraints.length === 1 &&
    !hasOldTopicUnique &&
    hasNewTopicUnique &&
    topicChecks.length === 1 &&
    hasTopicOrderCheck &&
    hasValidTopicOrderIndex;

  // Verify 010_workflow state on student_profile + quiz_results.
  const targetRoleCol = studentProfileCols.get("target_role");
  const hasAnyWorkflowColumn =
    targetRoleCol !== undefined || QUIZ_RESULTS_WORKFLOW_COLUMNS.some((c) => quizCols.has(c.name));
  const quizChecks = quizConstraints
    .filter((c) => c.constraint_type === "c")
    .map((c) => normalizeSqlDef(c.definition));
  const hasWorkflowFk = quizConstraints.some(
    (c) =>
      c.constraint_type === "f" &&
      sameColumns(c.columns ?? [], [QUIZ_RESULTS_WORKFLOW_FK.column]) &&
      c.ref_table === QUIZ_RESULTS_WORKFLOW_FK.referencesTable &&
      sameColumns(c.ref_columns ?? [], [QUIZ_RESULTS_WORKFLOW_FK.referencesColumn]) &&
      c.delete_type === QUIZ_RESULTS_WORKFLOW_FK.onDelete,
  );
  const workflowIndexIssues: string[] = [];
  verifyIndexSpec("quiz_results", QUIZ_RESULTS_WORKFLOW_INDEX, quizIndexes, workflowIndexIssues);

  const hasNoWorkflow =
    !hasAnyWorkflowColumn &&
    !hasWorkflowFk &&
    !quizIndexes.has(QUIZ_RESULTS_WORKFLOW_INDEX.name) &&
    QUIZ_RESULTS_WORKFLOW_CHECKS.every((chk) => !quizChecks.includes(normalizeSqlDef(chk)));

  const hasFullWorkflow =
    targetRoleCol?.udtName === STUDENT_PROFILE_WORKFLOW_COLUMN.udtName &&
    targetRoleCol.nullable === false &&
    QUIZ_RESULTS_WORKFLOW_COLUMNS.every((expected) => {
      const actual = quizCols.get(expected.name);
      return actual?.udtName === expected.udtName && actual.nullable === expected.nullable;
    }) &&
    hasWorkflowFk &&
    QUIZ_RESULTS_WORKFLOW_CHECKS.every((chk) => quizChecks.includes(normalizeSqlDef(chk))) &&
    workflowIndexIssues.length === 0;

  if (isPre008 && hasNoWorkflow && !hasReviewsTable) {
    return "baseline_007";
  }

  // Workflow without reviews is the old main order (workflow was 008); 010_workflow is guarded,
  // so baselining at 008 lets 009 run and 010 re-run as a no-op.
  if (isPost008 && !hasReviewsTable && (hasNoWorkflow || hasFullWorkflow)) {
    return "baseline_008";
  }

  if (isPost008 && hasNoWorkflow && hasReviewsTable) {
    return "baseline_009";
  }

  if (isPost008 && hasFullWorkflow && hasReviewsTable) {
    return "baseline_010";
  }

  if (!isPre008 && !isPost008) {
    throw new Error(
      "Database has a partially applied 008 schema state (quiz_results / topic_progress do not consistently match pre-008 or post-008); refusing to baseline automatically.",
    );
  }

  if (!hasNoWorkflow && !hasFullWorkflow) {
    throw new Error(
      "Database has a partially applied 010_workflow schema state; refusing to baseline automatically.",
    );
  }

  throw new Error(
    "Database schema mixes migration versions out of order (009_reviews / 010_workflow require 008_phase1_schema_fixes); refusing to baseline automatically.",
  );
}
