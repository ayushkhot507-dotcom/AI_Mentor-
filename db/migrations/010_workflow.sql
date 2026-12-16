-- Workflow persistence for onboarding, quizzes and topic checks. Additive and reversible.
-- Renumbered from 008 (clashed with 008_phase1_schema_fixes.sql); guards make it safe to re-run on databases that already applied it.
ALTER TABLE student_profile ADD COLUMN IF NOT EXISTS target_role text NOT NULL DEFAULT 'not_sure';

ALTER TABLE quiz_results
  ADD COLUMN IF NOT EXISTS quiz_mode text NOT NULL DEFAULT 'initial'
    CHECK (quiz_mode IN ('initial', 'retest', 'lesson_check')),
  ADD COLUMN IF NOT EXISTS quiz_level integer CHECK (quiz_level BETWEEN 0 AND 3),
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS path_id uuid REFERENCES learning_path(path_id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS topic text;

CREATE INDEX IF NOT EXISTS idx_quiz_results_mode ON quiz_results(student_id, quiz_mode, created_at DESC);

-- +down
DROP INDEX IF EXISTS idx_quiz_results_mode;
ALTER TABLE quiz_results
  DROP COLUMN IF EXISTS topic,
  DROP COLUMN IF EXISTS path_id,
  DROP COLUMN IF EXISTS submitted_at,
  DROP COLUMN IF EXISTS quiz_level,
  DROP COLUMN IF EXISTS quiz_mode;
ALTER TABLE student_profile DROP COLUMN IF EXISTS target_role;
