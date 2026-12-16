import type { Pool, QueryResultRow } from "pg";
import { getDashboard } from "../dashboard/dashboard.service";
import { completeTopic } from "../path/content.service";

interface HistoryRow extends QueryResultRow {
  quiz_id: string;
  skill_name: string;
  score: number;
  quiz_mode: string;
  verified_level: number | null;
  submitted_at: Date;
}

interface ResourceRow extends QueryResultRow {
  id: string;
  skill_key: string;
  skill_name: string;
  title: string;
  created_at: Date;
}

export async function quizHistory(db: Pick<Pool, "query">, studentId: string) {
  const rows = await db.query<HistoryRow>(
    `SELECT qr.quiz_id, s.skill_name, qr.score, qr.quiz_mode, qr.verified_level, qr.submitted_at
       FROM quiz_results qr JOIN skills s ON s.skill_id = qr.skill_id
      WHERE qr.student_id = $1 AND qr.submitted_at IS NOT NULL
      ORDER BY qr.submitted_at DESC`,
    [studentId],
  );
  return rows.rows.map((row) => ({
    quizId: row.quiz_id,
    skill: row.skill_name,
    score: row.score,
    questionCount: row.quiz_mode === "initial" ? 10 : 5,
    passed: row.verified_level !== null,
    mode: row.quiz_mode,
    submittedAt: row.submitted_at.toISOString(),
  }));
}

/** Saved AI content the learner can actually open — no placeholder resources. */
export async function learningResources(db: Pick<Pool, "query">, studentId: string) {
  const owned = `SELECT s.skill_key FROM student_skills ss JOIN skills s ON s.skill_id = ss.skill_id WHERE ss.student_id = $1`;
  const [outlines, lessons] = await Promise.all([
    db.query<ResourceRow>(
      `SELECT o.outline_id AS id, o.skill_key, s.skill_name, o.topics ->> 0 AS title, o.created_at
         FROM topic_outlines o JOIN skills s ON s.skill_key = o.skill_key
        WHERE o.skill_key IN (${owned}) ORDER BY o.created_at DESC`,
      [studentId],
    ),
    db.query<ResourceRow>(
      `SELECT l.lesson_id AS id, l.skill_key, s.skill_name, l.topic AS title, l.created_at
         FROM lessons l JOIN skills s ON s.skill_key = l.skill_key
        WHERE l.skill_key IN (${owned}) ORDER BY l.created_at DESC`,
      [studentId],
    ),
  ]);
  return {
    outlines: outlines.rows.map((r) => ({ ...r, type: "outline", createdAt: r.created_at.toISOString() })),
    lessons: lessons.rows.map((r) => ({ ...r, type: "lesson", createdAt: r.created_at.toISOString() })),
  };
}

export function markTopicDone(db: Pick<Pool, "query">, studentId: string, pathId: string, topic: string, skillKey?: string) {
  return completeTopic(studentId, pathId, topic, skillKey);
}

interface SummaryRow extends QueryResultRow {
  verified_skills: number;
  total_skills: number;
  quizzes_taken: number;
  quizzes_passed: number;
  average_score: string;
  topics_done: number;
  paths: number;
}

export interface LearningSummary {
  percentComplete: number | null;
  verifiedSkills: number;
  totalSkills: number;
  quizzesTaken: number;
  quizzesPassed: number;
  averageScore: number;
  topicsDone: number;
  pathItems: number;
  paths: number;
  rank: number | null;
  cohortSize: number;
}

/** Real per-learner numbers for the post-login dashboard cards. */
export async function learningSummary(db: Pick<Pool, "query">, studentId: string): Promise<LearningSummary> {
  const [dashboard, rows, cohortRows] = await Promise.all([
    getDashboard(db, studentId),
    db.query<SummaryRow>(
      `SELECT
         (SELECT COUNT(*) FROM student_skills WHERE student_id=$1 AND verified_level IS NOT NULL)::int AS verified_skills,
         (SELECT COUNT(*) FROM student_skills WHERE student_id=$1)::int AS total_skills,
         (SELECT COUNT(*) FROM quiz_results WHERE student_id=$1 AND submitted_at IS NOT NULL)::int AS quizzes_taken,
         (SELECT COUNT(*) FROM quiz_results WHERE student_id=$1 AND submitted_at IS NOT NULL AND verified_level IS NOT NULL)::int AS quizzes_passed,
         COALESCE((SELECT AVG(score) FROM quiz_results WHERE student_id=$1 AND submitted_at IS NOT NULL), 0) AS average_score,
         (SELECT COUNT(*) FROM topic_progress tp JOIN learning_path lp ON lp.path_id=tp.path_id WHERE lp.student_id=$1 AND tp.done)::int AS topics_done,
         (SELECT COUNT(*) FROM learning_path WHERE student_id=$1)::int AS paths`,
      [studentId],
    ),
    db.query<{ rank: number | null; cohort: number }>(
      `WITH cohort AS (
         SELECT u.user_id,
                COALESCE(SUM(LEAST(COALESCE(ss.verified_level, 0), rs.target_level))::numeric, 0) AS reached,
                COALESCE(SUM(rs.target_level)::numeric, 0) AS target
           FROM users u
           JOIN student_profile sp ON sp.user_id = u.user_id AND sp.target_role <> 'not_sure'
           JOIN roles r ON r.role_name = sp.target_role
           LEFT JOIN role_skills rs ON rs.role_id = r.role_id
           LEFT JOIN skills s ON s.skill_id = rs.skill_id
           LEFT JOIN student_skills ss ON ss.student_id = u.user_id AND ss.skill_id = s.skill_id
          GROUP BY u.user_id
       ), scored AS (
         SELECT user_id, CASE WHEN target > 0 THEN FLOOR(100 * reached / target)::int ELSE 0 END AS pct
           FROM cohort
       )
       SELECT
         CASE WHEN EXISTS (SELECT 1 FROM scored WHERE user_id = $1)
              THEN (SELECT COUNT(*) + 1 FROM scored WHERE pct > (SELECT pct FROM scored WHERE user_id = $1))
              ELSE NULL END AS rank,
         (SELECT COUNT(*) FROM scored) AS cohort`,
      [studentId],
    ),
  ]);
  const row = rows.rows[0];
  const cohort = cohortRows.rows[0];
  return {
    percentComplete: dashboard.percentComplete,
    verifiedSkills: row.verified_skills,
    totalSkills: row.total_skills,
    quizzesTaken: row.quizzes_taken,
    quizzesPassed: row.quizzes_passed,
    averageScore: Math.round(Number(row.average_score) * 10) / 10,
    topicsDone: row.topics_done,
    pathItems: dashboard.items.length,
    paths: row.paths,
    rank: cohort.rank === null ? null : Number(cohort.rank),
    cohortSize: Number(cohort.cohort),
  };
}
