import fs from "node:fs";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  ALL_MERGED_BASELINE_MIGRATIONS,
  BASELINE_001_TO_007_MIGRATIONS,
  MIGRATION_008_NAME,
  MIGRATION_009_REVIEWS_NAME,
  MIGRATION_010_WORKFLOW_NAME,
  inspectUntrackedDatabaseBaseline,
} from "../db/baseline";
import {
  getDefaultMigrationsDir,
  getExpectedBaselineNames,
  isCliEntrypoint,
  parseCliArgs,
  parseDownSql,
  parseUpSql,
  runWithAdvisoryLock,
  validateRecordedMigrations,
} from "../db/migrate";

interface MockTableState {
  columns: { column_name: string; is_nullable: string; udt_name: string }[];
  constraints: {
    constraint_name: string;
    constraint_type: "p" | "u" | "f" | "c";
    columns: string[] | null;
    ref_table: string | null;
    ref_columns: string[] | null;
    delete_type: string | null;
    definition: string;
  }[];
  indexes: {
    index_name: string;
    is_unique: boolean;
    columns: string[] | null;
    where_predicate: string | null;
  }[];
}

function createCanonicalPost008MockState(): Record<string, MockTableState> {
  return {
    users: {
      columns: [
        { column_name: "user_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "email", is_nullable: "NO", udt_name: "text" },
        { column_name: "login_provider", is_nullable: "NO", udt_name: "text" },
        { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
        { column_name: "password_hash", is_nullable: "YES", udt_name: "text" },
        { column_name: "google_uid", is_nullable: "YES", udt_name: "text" },
        { column_name: "name", is_nullable: "YES", udt_name: "text" },
        { column_name: "first_name", is_nullable: "YES", udt_name: "text" },
        { column_name: "last_name", is_nullable: "YES", udt_name: "text" },
        { column_name: "avatar_url", is_nullable: "YES", udt_name: "text" },
        { column_name: "role", is_nullable: "NO", udt_name: "text" },
        { column_name: "status", is_nullable: "NO", udt_name: "text" },
        { column_name: "updated_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [
        { constraint_name: "users_pkey", constraint_type: "p", columns: ["user_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (user_id)" },
        { constraint_name: "users_email_key", constraint_type: "u", columns: ["email"], ref_table: null, ref_columns: null, delete_type: null, definition: "UNIQUE (email)" },
        { constraint_name: "users_login_provider_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK ((login_provider = ANY (ARRAY['email'::text, 'google'::text])))" },
        { constraint_name: "users_role_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK ((role = ANY (ARRAY['learner'::text, 'admin'::text])))" },
        { constraint_name: "users_status_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text, 'blocked'::text])))" },
      ],
      indexes: [
        { index_name: "idx_users_google_uid", is_unique: true, columns: ["google_uid"], where_predicate: "(google_uid IS NOT NULL)" },
      ],
    },
    student_profile: {
      columns: [
        { column_name: "profile_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "user_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "qualification", is_nullable: "NO", udt_name: "text" },
        { column_name: "study_year", is_nullable: "NO", udt_name: "int4" },
        { column_name: "languages", is_nullable: "NO", udt_name: "_text" },
        { column_name: "syllabus_subjects", is_nullable: "NO", udt_name: "_text" },
        { column_name: "form_progress", is_nullable: "NO", udt_name: "int4" },
      ],
      constraints: [
        { constraint_name: "student_profile_pkey", constraint_type: "p", columns: ["profile_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (profile_id)" },
        { constraint_name: "student_profile_user_id_key", constraint_type: "u", columns: ["user_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "UNIQUE (user_id)" },
        { constraint_name: "student_profile_user_id_fkey", constraint_type: "f", columns: ["user_id"], ref_table: "users", ref_columns: ["user_id"], delete_type: "c", definition: "FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE" },
        { constraint_name: "student_profile_study_year_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK ((study_year > 0))" },
        { constraint_name: "student_profile_form_progress_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((form_progress >= 0) AND (form_progress <= 100)))" },
      ],
      indexes: [{ index_name: "idx_student_profile_user", is_unique: false, columns: ["user_id"], where_predicate: null }],
    },
    skills: {
      columns: [
        { column_name: "skill_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "skill_key", is_nullable: "NO", udt_name: "text" },
        { column_name: "skill_name", is_nullable: "NO", udt_name: "text" },
      ],
      constraints: [
        { constraint_name: "skills_pkey", constraint_type: "p", columns: ["skill_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (skill_id)" },
        { constraint_name: "skills_skill_key_key", constraint_type: "u", columns: ["skill_key"], ref_table: null, ref_columns: null, delete_type: null, definition: "UNIQUE (skill_key)" },
      ],
      indexes: [{ index_name: "idx_skills_key", is_unique: false, columns: ["skill_key"], where_predicate: null }],
    },
    roles: {
      columns: [
        { column_name: "role_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "role_name", is_nullable: "NO", udt_name: "text" },
        { column_name: "description", is_nullable: "NO", udt_name: "text" },
      ],
      constraints: [
        { constraint_name: "roles_pkey", constraint_type: "p", columns: ["role_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (role_id)" },
        { constraint_name: "roles_role_name_key", constraint_type: "u", columns: ["role_name"], ref_table: null, ref_columns: null, delete_type: null, definition: "UNIQUE (role_name)" },
      ],
      indexes: [],
    },
    role_skills: {
      columns: [
        { column_name: "role_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "skill_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "target_level", is_nullable: "NO", udt_name: "int4" },
        { column_name: "importance", is_nullable: "NO", udt_name: "int4" },
        { column_name: "stage", is_nullable: "NO", udt_name: "int4" },
        { column_name: "prerequisites", is_nullable: "NO", udt_name: "_text" },
      ],
      constraints: [
        { constraint_name: "role_skills_pkey", constraint_type: "p", columns: ["role_id", "skill_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (role_id, skill_id)" },
        { constraint_name: "role_skills_role_id_fkey", constraint_type: "f", columns: ["role_id"], ref_table: "roles", ref_columns: ["role_id"], delete_type: "c", definition: "FOREIGN KEY (role_id) REFERENCES roles(role_id) ON DELETE CASCADE" },
        { constraint_name: "role_skills_skill_id_fkey", constraint_type: "f", columns: ["skill_id"], ref_table: "skills", ref_columns: ["skill_id"], delete_type: "c", definition: "FOREIGN KEY (skill_id) REFERENCES skills(skill_id) ON DELETE CASCADE" },
        { constraint_name: "role_skills_target_level_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((target_level >= 0) AND (target_level <= 3)))" },
        { constraint_name: "role_skills_importance_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((importance >= 1) AND (importance <= 3)))" },
        { constraint_name: "role_skills_stage_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((stage >= 1) AND (stage <= 4)))" },
      ],
      indexes: [{ index_name: "idx_role_skills_role", is_unique: false, columns: ["role_id"], where_predicate: null }],
    },
    student_skills: {
      columns: [
        { column_name: "student_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "skill_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "declared_level", is_nullable: "YES", udt_name: "int4" },
        { column_name: "verified_level", is_nullable: "YES", udt_name: "int4" },
      ],
      constraints: [
        { constraint_name: "student_skills_pkey", constraint_type: "p", columns: ["student_id", "skill_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (student_id, skill_id)" },
        { constraint_name: "student_skills_student_id_fkey", constraint_type: "f", columns: ["student_id"], ref_table: "users", ref_columns: ["user_id"], delete_type: "c", definition: "FOREIGN KEY (student_id) REFERENCES users(user_id) ON DELETE CASCADE" },
        { constraint_name: "student_skills_skill_id_fkey", constraint_type: "f", columns: ["skill_id"], ref_table: "skills", ref_columns: ["skill_id"], delete_type: "c", definition: "FOREIGN KEY (skill_id) REFERENCES skills(skill_id) ON DELETE CASCADE" },
        { constraint_name: "student_skills_declared_level_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((declared_level >= 0) AND (declared_level <= 3)))" },
        { constraint_name: "student_skills_verified_level_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((verified_level >= 0) AND (verified_level <= 3)))" },
      ],
      indexes: [],
    },
    quiz_results: {
      columns: [
        { column_name: "quiz_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "student_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "skill_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "score", is_nullable: "YES", udt_name: "int4" },
        { column_name: "verified_level", is_nullable: "YES", udt_name: "int4" },
        { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [
        { constraint_name: "quiz_results_pkey", constraint_type: "p", columns: ["quiz_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (quiz_id)" },
        { constraint_name: "quiz_results_student_id_fkey", constraint_type: "f", columns: ["student_id"], ref_table: "users", ref_columns: ["user_id"], delete_type: "c", definition: "FOREIGN KEY (student_id) REFERENCES users(user_id) ON DELETE CASCADE" },
        { constraint_name: "quiz_results_skill_id_fkey", constraint_type: "f", columns: ["skill_id"], ref_table: "skills", ref_columns: ["skill_id"], delete_type: "c", definition: "FOREIGN KEY (skill_id) REFERENCES skills(skill_id) ON DELETE CASCADE" },
        { constraint_name: "quiz_results_score_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((score >= 0) AND (score <= 10)))" },
        { constraint_name: "quiz_results_verified_level_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((verified_level >= 0) AND (verified_level <= 3)))" },
      ],
      indexes: [{ index_name: "idx_quiz_results_student", is_unique: false, columns: ["student_id"], where_predicate: null }],
    },
    quiz_questions: {
      columns: [
        { column_name: "question_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "quiz_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "kind", is_nullable: "NO", udt_name: "text" },
        { column_name: "prompt", is_nullable: "NO", udt_name: "text" },
        { column_name: "options", is_nullable: "NO", udt_name: "jsonb" },
        { column_name: "correct_option", is_nullable: "NO", udt_name: "int4" },
        { column_name: "explanation", is_nullable: "NO", udt_name: "text" },
      ],
      constraints: [
        { constraint_name: "quiz_questions_pkey", constraint_type: "p", columns: ["question_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (question_id)" },
        { constraint_name: "quiz_questions_quiz_id_fkey", constraint_type: "f", columns: ["quiz_id"], ref_table: "quiz_results", ref_columns: ["quiz_id"], delete_type: "c", definition: "FOREIGN KEY (quiz_id) REFERENCES quiz_results(quiz_id) ON DELETE CASCADE" },
        { constraint_name: "quiz_questions_kind_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK ((kind = ANY (ARRAY['skill_quiz'::text, 'lesson_check'::text])))" },
        { constraint_name: "quiz_questions_correct_option_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((correct_option >= 0) AND (correct_option <= 3)))" },
      ],
      indexes: [{ index_name: "idx_quiz_questions_quiz", is_unique: false, columns: ["quiz_id"], where_predicate: null }],
    },
    learning_path: {
      columns: [
        { column_name: "path_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "student_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "role_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "progress", is_nullable: "NO", udt_name: "int4" },
        { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [
        { constraint_name: "learning_path_pkey", constraint_type: "p", columns: ["path_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (path_id)" },
        { constraint_name: "learning_path_student_id_fkey", constraint_type: "f", columns: ["student_id"], ref_table: "users", ref_columns: ["user_id"], delete_type: "c", definition: "FOREIGN KEY (student_id) REFERENCES users(user_id) ON DELETE CASCADE" },
        { constraint_name: "learning_path_role_id_fkey", constraint_type: "f", columns: ["role_id"], ref_table: "roles", ref_columns: ["role_id"], delete_type: "r", definition: "FOREIGN KEY (role_id) REFERENCES roles(role_id) ON DELETE RESTRICT" },
        { constraint_name: "learning_path_progress_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((progress >= 0) AND (progress <= 100)))" },
      ],
      indexes: [{ index_name: "idx_learning_path_student", is_unique: false, columns: ["student_id"], where_predicate: null }],
    },
    topic_progress: {
      columns: [
        { column_name: "progress_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "path_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "topic", is_nullable: "NO", udt_name: "text" },
        { column_name: "done", is_nullable: "NO", udt_name: "bool" },
        { column_name: "skill_key", is_nullable: "NO", udt_name: "text" },
        { column_name: "topic_order", is_nullable: "NO", udt_name: "int4" },
      ],
      constraints: [
        { constraint_name: "topic_progress_pkey", constraint_type: "p", columns: ["progress_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (progress_id)" },
        { constraint_name: "topic_progress_path_id_fkey", constraint_type: "f", columns: ["path_id"], ref_table: "learning_path", ref_columns: ["path_id"], delete_type: "c", definition: "FOREIGN KEY (path_id) REFERENCES learning_path(path_id) ON DELETE CASCADE" },
        { constraint_name: "topic_progress_path_skill_topic_key", constraint_type: "u", columns: ["path_id", "skill_key", "topic"], ref_table: null, ref_columns: null, delete_type: null, definition: "UNIQUE (path_id, skill_key, topic)" },
        // Empty conkey (columns: null) verifies pg_get_constraintdef inspection without conkey reliance.
        { constraint_name: "topic_progress_topic_order_chk", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK ((topic_order >= 1))" },
      ],
      indexes: [
        { index_name: "idx_topic_progress_path", is_unique: false, columns: ["path_id"], where_predicate: null },
        { index_name: "idx_topic_progress_path_order", is_unique: false, columns: ["path_id", "skill_key", "topic_order"], where_predicate: null },
      ],
    },
    topic_outlines: {
      columns: [
        { column_name: "outline_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "skill_key", is_nullable: "NO", udt_name: "text" },
        { column_name: "verified_level", is_nullable: "NO", udt_name: "int4" },
        { column_name: "topics", is_nullable: "NO", udt_name: "jsonb" },
        { column_name: "prompt_version", is_nullable: "NO", udt_name: "text" },
        { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [
        { constraint_name: "topic_outlines_pkey", constraint_type: "p", columns: ["outline_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (outline_id)" },
        { constraint_name: "topic_outlines_skill_key_verified_level_prompt_version_key", constraint_type: "u", columns: ["skill_key", "verified_level", "prompt_version"], ref_table: null, ref_columns: null, delete_type: null, definition: "UNIQUE (skill_key, verified_level, prompt_version)" },
        { constraint_name: "topic_outlines_verified_level_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((verified_level >= 0) AND (verified_level <= 3)))" },
      ],
      indexes: [{ index_name: "idx_outline_lookup", is_unique: false, columns: ["skill_key", "verified_level", "prompt_version"], where_predicate: null }],
    },
    lessons: {
      columns: [
        { column_name: "lesson_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "skill_key", is_nullable: "NO", udt_name: "text" },
        { column_name: "topic", is_nullable: "NO", udt_name: "text" },
        { column_name: "verified_level", is_nullable: "NO", udt_name: "int4" },
        { column_name: "content", is_nullable: "NO", udt_name: "jsonb" },
        { column_name: "prompt_version", is_nullable: "NO", udt_name: "text" },
        { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [
        { constraint_name: "lessons_pkey", constraint_type: "p", columns: ["lesson_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (lesson_id)" },
        { constraint_name: "lessons_skill_key_topic_verified_level_prompt_version_key", constraint_type: "u", columns: ["skill_key", "topic", "verified_level", "prompt_version"], ref_table: null, ref_columns: null, delete_type: null, definition: "UNIQUE (skill_key, topic, verified_level, prompt_version)" },
        { constraint_name: "lessons_verified_level_check", constraint_type: "c", columns: null, ref_table: null, ref_columns: null, delete_type: null, definition: "CHECK (((verified_level >= 0) AND (verified_level <= 3)))" },
      ],
      indexes: [{ index_name: "idx_lesson_lookup", is_unique: false, columns: ["skill_key", "topic", "verified_level", "prompt_version"], where_predicate: null }],
    },
    ai_generation_logs: {
      columns: [
        { column_name: "log_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "student_id", is_nullable: "YES", udt_name: "uuid" },
        { column_name: "task", is_nullable: "NO", udt_name: "text" },
        { column_name: "skill_key", is_nullable: "NO", udt_name: "text" },
        { column_name: "provider", is_nullable: "NO", udt_name: "text" },
        { column_name: "prompt_version", is_nullable: "NO", udt_name: "text" },
        { column_name: "retry_count", is_nullable: "NO", udt_name: "int4" },
        { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [{ constraint_name: "ai_generation_logs_pkey", constraint_type: "p", columns: ["log_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (log_id)" }],
      indexes: [{ index_name: "idx_ai_logs_student", is_unique: false, columns: ["student_id"], where_predicate: null }],
    },
    ai_quota_events: {
      columns: [
        { column_name: "event_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "student_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "occurred_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [{ constraint_name: "ai_quota_events_pkey", constraint_type: "p", columns: ["event_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (event_id)" }],
      indexes: [{ index_name: "idx_quota_student", is_unique: false, columns: ["student_id", "occurred_at"], where_predicate: null }],
    },
    audit_logs: {
      columns: [
        { column_name: "audit_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "actor_id", is_nullable: "YES", udt_name: "uuid" },
        { column_name: "action", is_nullable: "NO", udt_name: "text" },
        { column_name: "resource", is_nullable: "NO", udt_name: "text" },
        { column_name: "metadata", is_nullable: "NO", udt_name: "jsonb" },
        { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [{ constraint_name: "audit_logs_pkey", constraint_type: "p", columns: ["audit_id"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (audit_id)" }],
      indexes: [{ index_name: "idx_audit_actor", is_unique: false, columns: ["actor_id"], where_predicate: null }],
    },
    prompt_registry: {
      columns: [
        { column_name: "prompt_key", is_nullable: "NO", udt_name: "text" },
        { column_name: "prompt_version", is_nullable: "NO", udt_name: "text" },
        { column_name: "body", is_nullable: "NO", udt_name: "text" },
        { column_name: "active", is_nullable: "NO", udt_name: "bool" },
        { column_name: "updated_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [{ constraint_name: "prompt_registry_pkey", constraint_type: "p", columns: ["prompt_key"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (prompt_key)" }],
      indexes: [],
    },
    feature_flag_overrides: {
      columns: [
        { column_name: "flag_key", is_nullable: "NO", udt_name: "text" },
        { column_name: "enabled", is_nullable: "NO", udt_name: "bool" },
        { column_name: "updated_by", is_nullable: "YES", udt_name: "uuid" },
        { column_name: "updated_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [{ constraint_name: "feature_flag_overrides_pkey", constraint_type: "p", columns: ["flag_key"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (flag_key)" }],
      indexes: [],
    },
    idempotency_records: {
      columns: [
        { column_name: "idempotency_key", is_nullable: "NO", udt_name: "text" },
        { column_name: "student_id", is_nullable: "NO", udt_name: "uuid" },
        { column_name: "response", is_nullable: "NO", udt_name: "jsonb" },
        { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
      ],
      constraints: [{ constraint_name: "idempotency_records_pkey", constraint_type: "p", columns: ["idempotency_key"], ref_table: null, ref_columns: null, delete_type: null, definition: "PRIMARY KEY (idempotency_key)" }],
      indexes: [],
    },
  };
}

function makeMockClient(state: Record<string, MockTableState>): PoolClient {
  return {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM information_schema.tables")) {
        return { rows: Object.keys(state).map((table_name) => ({ table_name })) };
      }
      const table = params?.[0] as string;
      const entry = state[table];
      if (sql.includes("FROM information_schema.columns")) {
        return { rows: entry?.columns ?? [] };
      }
      if (sql.includes("FROM pg_constraint")) {
        return { rows: entry?.constraints ?? [] };
      }
      if (sql.includes("FROM pg_index")) {
        return { rows: entry?.indexes ?? [] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  } as unknown as PoolClient;
}

describe("Migration runner unit tests", () => {
  it("resolves db/migrations in file order without executing on import", () => {
    const dir = getDefaultMigrationsDir();
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    expect(files).toEqual([...ALL_MERGED_BASELINE_MIGRATIONS]);
    expect(BASELINE_001_TO_007_MIGRATIONS[6]).toBe("007_auth_columns.sql");
    expect(files).not.toContain("007_auth.sql");
    expect(files).toContain(MIGRATION_008_NAME);
    expect(files).toContain(MIGRATION_009_REVIEWS_NAME);
    expect(files).toContain(MIGRATION_010_WORKFLOW_NAME);
  });

  describe("getExpectedBaselineNames (historical baseline + merged main alignment)", () => {
    const preMergeFiles = [...BASELINE_001_TO_007_MIGRATIONS, MIGRATION_008_NAME];
    const mergedFiles = [...ALL_MERGED_BASELINE_MIGRATIONS];

    it("resolves pre-merge baseline sequences", () => {
      expect(getExpectedBaselineNames("baseline_007", preMergeFiles)).toEqual([
        ...BASELINE_001_TO_007_MIGRATIONS,
      ]);
      expect(getExpectedBaselineNames("baseline_008", preMergeFiles)).toEqual(preMergeFiles);
    });

    it("follows file order 008 -> 009_reviews -> 010_workflow and never baselines past 010", () => {
      expect(getExpectedBaselineNames("baseline_007", mergedFiles)).toEqual([
        ...BASELINE_001_TO_007_MIGRATIONS,
      ]);
      expect(getExpectedBaselineNames("baseline_008", mergedFiles)).toEqual(mergedFiles.slice(0, 8));
      expect(getExpectedBaselineNames("baseline_009", mergedFiles)).toEqual(mergedFiles.slice(0, 9));
      expect(getExpectedBaselineNames("baseline_010", mergedFiles)).toEqual(mergedFiles.slice(0, 10));
      expect(mergedFiles[9]).toBe(MIGRATION_010_WORKFLOW_NAME);
    });
  });

  describe("parseCliArgs", () => {
    it("parses valid commands and --steps combinations", () => {
      expect(parseCliArgs([])).toEqual({ command: "up" });
      expect(parseCliArgs(["up"])).toEqual({ command: "up" });
      expect(parseCliArgs(["up", "--steps=2"])).toEqual({ command: "up", steps: 2 });
      expect(parseCliArgs(["up", "--steps", "2"])).toEqual({ command: "up", steps: 2 });
      expect(parseCliArgs(["down", "--steps=1"])).toEqual({ command: "down", steps: 1 });
      expect(parseCliArgs(["down", "--steps", "3"])).toEqual({ command: "down", steps: 3 });
      expect(parseCliArgs(["status"])).toEqual({ command: "status" });
      expect(parseCliArgs(["seed-only"])).toEqual({ command: "seed-only" });
      expect(parseCliArgs(["--steps=2"])).toEqual({ command: "up", steps: 2 });
      expect(parseCliArgs(["down"], { npm_config_steps: "1" })).toEqual({
        command: "down",
        steps: 1,
      });
    });

    it("rejects invalid directions, invalid steps, unknown flags, and conflicting options", () => {
      expect(() => parseCliArgs(["sideways"])).toThrow(/Invalid migration command/i);
      expect(() => parseCliArgs(["up", "down"])).toThrow(/Unexpected positional argument/i);
      expect(() => parseCliArgs(["up", "--steps=0"])).toThrow(/Invalid --steps value/i);
      expect(() => parseCliArgs(["down"], { npm_config_steps: "0" })).toThrow(/Invalid --steps value/i);
      expect(() => parseCliArgs(["down"], { npm_config_steps: "true" })).toThrow(/Invalid --steps value/i);
      expect(() => parseCliArgs(["up", "--steps=-1"])).toThrow(/Invalid --steps value/i);
      expect(() => parseCliArgs(["down", "--steps=abc"])).toThrow(/Invalid --steps value/i);
      expect(() => parseCliArgs(["down", "--steps=1.5"])).toThrow(/Invalid --steps value/i);
      expect(() => parseCliArgs(["down", "--steps="])).toThrow(/Invalid --steps value/i);
      expect(() => parseCliArgs(["down", "--steps"])).toThrow(/Invalid --steps value/i);
      expect(() => parseCliArgs(["up", "--steps=1", "--steps=2"])).toThrow(/Duplicate --steps/i);
      expect(() => parseCliArgs(["status", "--steps=1"])).toThrow(/only supported with "up" or "down"/i);
      expect(() => parseCliArgs(["seed-only", "--steps=1"])).toThrow(/only supported with "up" or "down"/i);
      expect(() => parseCliArgs(["up", "--force"])).toThrow(/Unknown migration CLI option/i);
    });
  });

  describe("validateRecordedMigrations", () => {
    const files = [...BASELINE_001_TO_007_MIGRATIONS, MIGRATION_008_NAME];

    it("accepts empty and contiguous migration prefixes", () => {
      expect(() => validateRecordedMigrations([], files)).not.toThrow();
      expect(() =>
        validateRecordedMigrations([...BASELINE_001_TO_007_MIGRATIONS], files),
      ).not.toThrow();
      expect(() => validateRecordedMigrations(files, files)).not.toThrow();
    });

    it("rejects unknown, gapped, duplicate, or out-of-order migration records", () => {
      expect(() =>
        validateRecordedMigrations(["001_identity.sql", "999_stale.sql"], files),
      ).toThrow(/unknown or stale/i);

      expect(() =>
        validateRecordedMigrations(["001_identity.sql", "003_skill_verification.sql"], files),
      ).toThrow(/gap detected/i);

      expect(() => validateRecordedMigrations(["002_reference_catalog.sql"], files)).toThrow(
        /gap detected/i,
      );

      expect(() =>
        validateRecordedMigrations(["002_reference_catalog.sql", "001_identity.sql"], files),
      ).toThrow(/Invalid migration ordering/i);

      expect(() =>
        validateRecordedMigrations(["001_identity.sql", "001_identity.sql"], files),
      ).toThrow(/duplicate/i);
    });
  });

  describe("CHECK verification without pg_constraint.conkey", () => {
    it("recognizes valid baseline CHECK definitions even when conkey/columns is empty and rejects altered predicates", async () => {
      const validState = createCanonicalPost008MockState();
      await expect(inspectUntrackedDatabaseBaseline(makeMockClient(validState))).resolves.toBe(
        "baseline_008",
      );

      const tamperedState = createCanonicalPost008MockState();
      const progressCheck = tamperedState.learning_path.constraints.find(
        (c) => c.constraint_name === "learning_path_progress_check",
      )!;
      progressCheck.definition = "CHECK (((progress >= 0) AND (progress <= 50)))";

      await expect(inspectUntrackedDatabaseBaseline(makeMockClient(tamperedState))).rejects.toThrow(
        /missing expected CHECK constraint/i,
      );
    });

    it("maps workflow/reviews schemas onto the 008 -> 009 -> 010 file order and rejects partial workflow", async () => {
      const workflowState = createCanonicalPost008MockState();
      workflowState.student_profile.columns.push({
        column_name: "target_role",
        is_nullable: "NO",
        udt_name: "text",
      });
      workflowState.quiz_results.columns.push(
        { column_name: "quiz_mode", is_nullable: "NO", udt_name: "text" },
        { column_name: "quiz_level", is_nullable: "YES", udt_name: "int4" },
        { column_name: "submitted_at", is_nullable: "YES", udt_name: "timestamptz" },
        { column_name: "path_id", is_nullable: "YES", udt_name: "uuid" },
        { column_name: "topic", is_nullable: "YES", udt_name: "text" },
      );
      workflowState.quiz_results.constraints.push(
        {
          constraint_name: "quiz_results_path_id_fkey",
          constraint_type: "f",
          columns: ["path_id"],
          ref_table: "learning_path",
          ref_columns: ["path_id"],
          delete_type: "c",
          definition: "FOREIGN KEY (path_id) REFERENCES learning_path(path_id) ON DELETE CASCADE",
        },
        {
          constraint_name: "quiz_results_quiz_mode_check",
          constraint_type: "c",
          columns: null,
          ref_table: null,
          ref_columns: null,
          delete_type: null,
          definition:
            "CHECK ((quiz_mode = ANY (ARRAY['initial'::text, 'retest'::text, 'lesson_check'::text])))",
        },
        {
          constraint_name: "quiz_results_quiz_level_check",
          constraint_type: "c",
          columns: null,
          ref_table: null,
          ref_columns: null,
          delete_type: null,
          definition: "CHECK (((quiz_level >= 0) AND (quiz_level <= 3)))",
        },
      );
      workflowState.quiz_results.indexes.push({
        index_name: "idx_quiz_results_mode",
        is_unique: false,
        columns: ["student_id", "quiz_mode", "created_at"],
        where_predicate: null,
      });

      // Workflow without reviews (old main order): baseline 008; 009 runs, guarded 010 re-runs as a no-op.
      await expect(inspectUntrackedDatabaseBaseline(makeMockClient(workflowState))).resolves.toBe(
        "baseline_008",
      );

      const reviewsState = structuredClone(workflowState);
      reviewsState.reviews = {
        columns: [
          { column_name: "review_id", is_nullable: "NO", udt_name: "uuid" },
          { column_name: "user_id", is_nullable: "NO", udt_name: "uuid" },
          { column_name: "role", is_nullable: "NO", udt_name: "text" },
          { column_name: "rating", is_nullable: "NO", udt_name: "int4" },
          { column_name: "title", is_nullable: "NO", udt_name: "text" },
          { column_name: "body", is_nullable: "NO", udt_name: "text" },
          { column_name: "created_at", is_nullable: "NO", udt_name: "timestamptz" },
        ],
        constraints: [
          {
            constraint_name: "reviews_pkey",
            constraint_type: "p",
            columns: ["review_id"],
            ref_table: null,
            ref_columns: null,
            delete_type: null,
            definition: "PRIMARY KEY (review_id)",
          },
          {
            constraint_name: "reviews_user_id_fkey",
            constraint_type: "f",
            columns: ["user_id"],
            ref_table: "users",
            ref_columns: ["user_id"],
            delete_type: "c",
            definition: "FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE",
          },
          {
            constraint_name: "reviews_rating_check",
            constraint_type: "c",
            columns: null,
            ref_table: null,
            ref_columns: null,
            delete_type: null,
            definition: "CHECK (((rating >= 1) AND (rating <= 5)))",
          },
        ],
        indexes: [
          { index_name: "idx_reviews_created", is_unique: false, columns: ["created_at"], where_predicate: null },
          { index_name: "idx_reviews_rating", is_unique: false, columns: ["rating"], where_predicate: null },
        ],
      };

      await expect(inspectUntrackedDatabaseBaseline(makeMockClient(reviewsState))).resolves.toBe(
        "baseline_010",
      );

      // Partial 008_workflow (target_role without quiz_results workflow columns).
      const partialWorkflow = createCanonicalPost008MockState();
      partialWorkflow.student_profile.columns.push({
        column_name: "target_role",
        is_nullable: "NO",
        udt_name: "text",
      });
      await expect(inspectUntrackedDatabaseBaseline(makeMockClient(partialWorkflow))).rejects.toThrow(
        /partially applied 010_workflow/i,
      );

      // Reviews without workflow is now a valid prefix (009 sorts before 010).
      const reviewsWithoutWorkflow = createCanonicalPost008MockState();
      reviewsWithoutWorkflow.reviews = structuredClone(reviewsState.reviews);
      await expect(
        inspectUntrackedDatabaseBaseline(makeMockClient(reviewsWithoutWorkflow)),
      ).resolves.toBe("baseline_009");
    });
  });

  describe("parseUpSql and parseDownSql (rollback section validation)", () => {
    it("parses valid up and down SQL sections cleanly", () => {
      const sql = "CREATE TABLE a (id int);\r\n-- +down\r\nDROP TABLE a;\r\n";
      expect(parseUpSql("001_a.sql", sql)).toBe("CREATE TABLE a (id int);");
      expect(parseDownSql("001_a.sql", sql)).toBe("DROP TABLE a;");
    });

    it("rejects missing, multiple, empty, or comment-only -- +down sections", () => {
      expect(() => parseDownSql("001_missing.sql", "CREATE TABLE a (id int);")).toThrow(
        /missing a "-- \+down" rollback section/i,
      );
      expect(() =>
        parseDownSql("001_multi.sql", "CREATE TABLE a (id int);\n-- +down\nDROP TABLE a;\n-- +down\nDROP TABLE b;"),
      ).toThrow(/multiple "-- \+down" markers/i);
      expect(() => parseDownSql("001_empty.sql", "CREATE TABLE a (id int);\n-- +down\n   \n")).toThrow(
        /empty "-- \+down" rollback section/i,
      );
      expect(() =>
        parseDownSql("001_comments.sql", "CREATE TABLE a (id int);\n-- +down\n-- comment only\n/* also comment */\n"),
      ).toThrow(/empty "-- \+down" rollback section/i);
    });
  });

  describe("runWithAdvisoryLock and client cleanup", () => {
    it("releases client cleanly once when lock acquire, fn, and unlock succeed", async () => {
      const release = vi.fn();
      const client = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes("pg_advisory_unlock")) return { rows: [{ unlocked: true }] };
          return { rows: [] };
        }),
        release,
      } as unknown as PoolClient;

      const out = await runWithAdvisoryLock(client, async () => "ok");
      expect(out).toBe("ok");
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith(false);
    });

    it("throws and discards client when pg_advisory_unlock returns false on success", async () => {
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const release = vi.fn();
      const client = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes("pg_advisory_unlock")) return { rows: [{ unlocked: false }] };
          return { rows: [] };
        }),
        release,
      } as unknown as PoolClient;

      try {
        await expect(runWithAdvisoryLock(client, async () => "ok")).rejects.toThrow(
          /pg_advisory_unlock returned false/i,
        );
        expect(release).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledWith(true);
        expect(errSpy).toHaveBeenCalled();
      } finally {
        errSpy.mockRestore();
      }
    });

    it("preserves original error, reports cleanup failure, and discards client if unlock or rollback fails", async () => {
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const release = vi.fn();
      const client = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes("pg_advisory_unlock")) throw new Error("socket closed during unlock");
          return { rows: [] };
        }),
        release,
      } as unknown as PoolClient;

      try {
        await expect(
          runWithAdvisoryLock(client, async (markUnsafe) => {
            markUnsafe("rollback", new Error("rollback failed"));
            throw new Error("primary migration failure");
          }),
        ).rejects.toThrow("primary migration failure");

        expect(release).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledWith(true);
        expect(errSpy).toHaveBeenCalledTimes(2);
      } finally {
        errSpy.mockRestore();
      }
    });
  });

  describe("isCliEntrypoint", () => {
    it("returns false on test import and does not throw when CommonJS globals are absent", () => {
      expect(isCliEntrypoint()).toBe(false);
      expect(isCliEntrypoint(["node"], undefined, undefined, undefined)).toBe(false);
      expect(
        isCliEntrypoint(
          ["node", getDefaultMigrationsDir()],
          undefined,
          undefined,
          undefined,
        ),
      ).toBe(false);
    });
  });
});
