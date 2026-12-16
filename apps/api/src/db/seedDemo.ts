/**
 * Demo data for the landing page: 50 placeholder learners and 20 sample reviews.
 * These are NOT real customers; never run this against production data.
 * Idempotent — safe to run repeatedly. Every seeded learner uses DEMO_SEED_PASSWORD
 * (default DemoPass123, development only).
 */
import { query } from "./pool";
import { defaultPasswordHasher } from "../modules/auth/password.service";

const PASSWORD = process.env.DEMO_SEED_PASSWORD ?? "DemoPass123";

const reviews: Array<{ rating: number; title: string; body: string; role: string }> = [
  { rating: 5, title: "Finally, a plan I could follow", body: "I came in guessing at DevOps. The quiz told me exactly where I actually was, and the path gave me a reason for every step. No more random tutorial hopping.", role: "DevOps Engineer" },
  { rating: 5, title: "The 'not sure yet' path saved me", body: "I had no idea what role fit me. Rating six basics and seeing seven paths ranked by fit made the choice feel obvious instead of scary.", role: "Undecided learner" },
  { rating: 5, title: "Lessons feel written for me", body: "The five-part lessons explain things at my level and the code examples are actually relevant. I reopened one the next day and it loaded instantly.", role: "Backend Development" },
  { rating: 4, title: "Honest feedback, no flattery", body: "I claimed Intermediate and scored below the pass mark. Getting placed at the right level was humbling but far more useful than a fake confidence boost.", role: "Full-Stack Web" },
  { rating: 5, title: "I can see my progress", body: "The dashboard shows verified levels, the next topic and a real percentage. It's the first learning app where I know what 'done' means.", role: "Data Analyst" },
  { rating: 5, title: "Prerequisites actually matter", body: "The path would not put Kubernetes before Docker and Linux. That order made the whole topic click for me.", role: "DevOps Engineer" },
  { rating: 4, title: "Quick to get started", body: "Five short onboarding steps, then a quiz. I was looking at my path within ten minutes of signing up.", role: "Software Engineer" },
  { rating: 5, title: "The lesson check is low pressure", body: "Five questions at the end, and passing just marks the topic done. It never quietly changes my verified level, which I appreciate.", role: "AI and ML" },
  { rating: 5, title: "Switching roles didn't lose my work", body: "I moved from Backend to DevOps after a month. Every verified skill carried over and the gaps were rebuilt for the new role.", role: "DevOps Engineer" },
  { rating: 4, title: "Clean, focused interface", body: "No flashing badges or endless menus. I always know what to do next. The dark layout with the lime accents is easy on the eyes at night.", role: "Cybersecurity" },
  { rating: 5, title: "Good for final-year students", body: "I needed to show a concrete skill plan for placement prep. The ordered path and reasons gave me exactly that.", role: "Software Engineer" },
  { rating: 5, title: "Safety checks are visible", body: "It rejected a lesson with a sketchy link and regenerated it. I didn't have to think about whether the content was safe.", role: "Full-Stack Web" },
  { rating: 4, title: "The syllabus tick-boxes help", body: "Tick Operating Systems and Linux gets a beginner head start. Still unverified, but it removed the blank-page problem.", role: "Backend Development" },
  { rating: 5, title: "No AI guesswork in the important parts", body: "Gaps, fit and ordering are calculated by code. I trust the plan because the same answers always give the same path.", role: "Data Analyst" },
  { rating: 5, title: "Re-tests are fair", body: "Failing a quiz didn't feel like a dead end. It offered a shorter re-test one level down and I passed that.", role: "DevOps Engineer" },
  { rating: 4, title: "Strong foundation list", body: "The six foundation skills are a sensible starting point if you're in first or second year and haven't specialised yet.", role: "Undecided learner" },
  { rating: 5, title: "Saved lessons are a big deal", body: "I'm on a limited connection. Knowing a lesson is cached and won't call the model again makes it reliable.", role: "AI and ML" },
  { rating: 5, title: "Clear next topic", body: "The dashboard always tells me the exact topic to open. No deciding, no procrastinating.", role: "Cybersecurity" },
  { rating: 4, title: "Role seeds make sense", body: "Each role is just a data file with skills, targets and importance. Adding a role shouldn't need a code change — that's a smart design.", role: "Software Engineer" },
  { rating: 5, title: "It respects what I already know", body: "Proven skills count toward the percentage, so I didn't start at zero just because I was new here.", role: "Backend Development" },
];

export async function seedDemo(): Promise<void> {
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_SEED !== "true") {
    throw new Error("Refusing to seed demo users in production (set ALLOW_DEMO_SEED=true to override)");
  }
  const passwordHash = await defaultPasswordHasher.hash(PASSWORD);

  for (let index = 1; index <= 50; index += 1) {
    const email = `learner${String(index).padStart(2, "0")}@aimentor.dev`;
    await query(
      `INSERT INTO users (email, login_provider, password_hash)
       VALUES ($1, 'email', $2) ON CONFLICT (email) DO NOTHING`,
      [email, passwordHash],
    );
  }

  const existing = await query<{ count: string }>("SELECT COUNT(*)::text AS count FROM reviews");
  if (Number(existing[0].count) > 0) {
    console.log(`[seed] ${existing[0].count} reviews already present; skipping review insert`);
    return;
  }

  for (let index = 0; index < reviews.length; index += 1) {
    const review = reviews[index];
    const email = `learner${String(index + 1).padStart(2, "0")}@aimentor.dev`;
    const users = await query<{ user_id: string }>("SELECT user_id FROM users WHERE email = $1", [email]);
    await query(
      `INSERT INTO reviews (user_id, role, rating, title, body)
       VALUES ($1, $2, $3, $4, $5)`,
      [users[0].user_id, review.role, review.rating, review.title, review.body],
    );
  }
  console.log(`[seed] inserted ${reviews.length} reviews`);
}

if (require.main === module) {
  seedDemo()
    .then(async () => {
      const counts = await query<{ users: string; reviews: string }>(
        "SELECT (SELECT COUNT(*) FROM users)::text AS users, (SELECT COUNT(*) FROM reviews)::text AS reviews",
      );
      console.log(`[seed] done — ${counts[0].users} users, ${counts[0].reviews} reviews`);
      process.exit(0);
    })
    .catch((error: unknown) => {
      console.error("[seed] failed", error);
      process.exit(1);
    });
}
