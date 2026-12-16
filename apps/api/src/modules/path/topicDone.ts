import type { PoolClient } from "pg";
import { query } from "../../db/pool";
import { badRequest } from "../../errors";

/**
 * Marks one topic of one skill done on a path. Migration 008 scopes uniqueness to
 * (path_id, skill_key, topic), so the upsert must name the skill as well.
 */
export async function upsertTopicDone(
  pathId: string,
  skillKey: string,
  topic: string,
  topicOrder = 1,
  client?: PoolClient,
): Promise<string> {
  const rows = await query<{ progress_id: string }>(
    `INSERT INTO topic_progress (path_id, skill_key, topic, topic_order, done)
     VALUES ($1, $2, $3, $4, true)
     ON CONFLICT (path_id, skill_key, topic) DO UPDATE SET done = true
     RETURNING progress_id`,
    [pathId, skillKey, topic, topicOrder],
    client,
  );
  return rows[0].progress_id;
}

/** Finds the skill a topic belongs to when the caller did not say which one it is. */
export async function resolveSkillKey(pathId: string, topic: string): Promise<string> {
  const existing = await query<{ skill_key: string }>(
    "SELECT skill_key FROM topic_progress WHERE path_id = $1 AND topic = $2 LIMIT 1",
    [pathId, topic],
  );
  if (existing[0]) return existing[0].skill_key;
  const lesson = await query<{ skill_key: string }>(
    "SELECT skill_key FROM lessons WHERE topic = $1 ORDER BY created_at DESC LIMIT 1",
    [topic],
  );
  if (lesson[0]) return lesson[0].skill_key;
  throw badRequest("A skillKey is required to complete this topic");
}
