-- Flags a learner whose verified level changed so the path is rebuilt on the next load (FR-B04).
-- Renumbered from 010 (clashed with 010_workflow.sql).
ALTER TABLE users
ADD COLUMN IF NOT EXISTS path_needs_rebuild
BOOLEAN NOT NULL DEFAULT false;

-- +down
ALTER TABLE users DROP COLUMN IF EXISTS path_needs_rebuild;
