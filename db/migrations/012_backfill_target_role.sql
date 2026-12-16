-- Renumbered from 010 (clashed with 010_workflow.sql).
-- Restore the selected role for legacy learners from their latest learning path.
-- Keep explicitly selected roles unchanged.
-- Learners without a learning path remain 'not_sure'.

WITH latest_learning_path AS (
  SELECT DISTINCT ON (lp.student_id)
    lp.student_id,
    r.role_name
  FROM learning_path lp
  JOIN roles r ON r.role_id = lp.role_id
  ORDER BY lp.student_id, lp.created_at DESC, lp.path_id DESC
)
UPDATE student_profile AS sp
SET target_role = latest_learning_path.role_name
FROM latest_learning_path
WHERE sp.user_id = latest_learning_path.student_id
  AND sp.target_role = 'not_sure';

-- +down
-- Intentionally retain backfilled values on rollback.
-- Reverting to 'not_sure' could overwrite a learner's later role selection.
SELECT 1;