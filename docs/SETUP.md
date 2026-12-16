# Local setup (no Docker)

How to run the AI Mentor (STL) repo on your own machine with your own free Neon
PostgreSQL database. No Docker and no Redis are needed. All commands run from the
**repo root** unless stated otherwise.

## What was tested

Every command below was run on a clean clone of this branch (Node 22, Linux) on
2026-12-09. The one thing that could not be run in that environment is **Neon itself**:
the sandbox cannot reach neon.tech, so the database for the test run was a throwaway local
PostgreSQL 16. The steps that touch Neon (3, 4 and the `sslmode=require` connection) are
written from the Neon docs and have not been run against a real Neon project.

| Step | Command | Result |
|------|---------|--------|
| 8 | `npm install` | Passed |
| 9 | `npm run migrate` | Passed: `001`-`009` applied, ends with `[migrate] done` |
| 10 | `npm run seed` | Passed: `[seed] 35 skills and 7 roles loaded` |
| 11 | `npm run dev:api` | Passed: `[api] listening on http://localhost:4000` |
| 12 | `npm run dev:web` | Passed: `http://localhost:5173/` answered `200` |
| 13 | `npm run dev:token` | Passed: printed a JWT |
| 14 | `curl` health, `401` without token, roles and dashboard with token | Passed |
| 15 | `npm test` | Passed (see step 15 for counts) |
| 16 | `npm run lint` | Passed, no type errors |
| - | `npm run build` | Passed |
| 3-4 | Create Neon project, copy string | **Not run** (Neon unreachable from the test environment) |
| 6 | Neon string with `?sslmode=require` | **Not run** against Neon |
| - | Windows / macOS | **Not run** (Linux only). PowerShell variants are marked below |

The onboarding PR **is merged** into `manbir-2005/AI_Mentor-` `main`, so `npm run seed`
and `npm run dev:token` exist. If your fork is older, sync it first (step 2).

## What you need

| Needed | Why |
|--------|-----|
| Node.js 20 or later (`package.json` says `"node": ">=20"`) | Runs API, web app, tests |
| Git | Clone your fork |
| A free Neon account | Your own PostgreSQL database |
| A GitHub account | Fork the repo |

## 1. Install Node.js 20 and Git

1. Install Node.js 20 or later from <https://nodejs.org> (the LTS download is fine).
2. Install Git from <https://git-scm.com/downloads>.
3. Check both:

```bash
node -v    # v20.x.x or higher
npm -v
git --version
```

## 2. Clone the fork and enter the repository

Fork <https://github.com/manbir-2005/AI_Mentor-> to your own account, then clone **your**
fork (replace `YOUR_USERNAME`):

```bash
git clone https://github.com/YOUR_USERNAME/AI_Mentor-.git
cd AI_Mentor-
git checkout -b feat/my-task      # never work on or push to main
```

If your fork is behind, bring in the team repo first:

```bash
git remote add upstream https://github.com/manbir-2005/AI_Mentor-.git
git fetch upstream
git merge upstream/main
```

## 3. Create your own free Neon PostgreSQL database

Each person makes their own database. Never share a connection string.

1. Go to <https://neon.tech> and sign up (GitHub or email). The free plan needs no card.
2. Click **Create project**. Name it `ai-mentor`, pick the region closest to you and keep the
   default Postgres version.

## 4. Copy the Neon connection string

On the project dashboard click **Connect**, choose your database and role, and copy the URL:

```text
postgresql://USER:PASSWORD@ep-xxxx-xxxx.REGION.aws.neon.tech/neondb?sslmode=require
```

Keep `?sslmode=require` at the end and copy the whole string exactly as Neon shows it.
Treat it like a password: do not paste it in chat, an issue or a PR.

## 5. Copy `.env.example` to `.env`

```bash
cp .env.example .env
```

PowerShell: `Copy-Item .env.example .env`. `.env` is git-ignored (checked with
`git check-ignore .env`). **Never commit it.**

## 6. Configure `DATABASE_URL` and `JWT_SECRET`

Edit `.env` and set these two values:

```dotenv
DATABASE_URL=<your Neon connection string from step 4>
JWT_SECRET=<your generated secret>
```

Generate a strong secret, then paste the output into `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

If `JWT_SECRET` is missing the API falls back to a built-in development secret, so always
set your own. `dev:token` signs with the same secret, so set it **before** step 13.

| Variable | Needed? | Notes |
|----------|---------|-------|
| `DATABASE_URL` | **Yes** | Your Neon string, with `?sslmode=require` |
| `JWT_SECRET` | **Yes** | Long random value |
| `PORT` | No | API port, default `4000` |
| `VITE_API_URL` | No | Web app API base, default `/api/v1` (proxied to port 4000) |
| `AI_PROVIDER_MODE` | No | Keep `mock`. Never put real API keys in code or commits |
| everything else in `.env.example` | No | Redis, Docker and AI-service settings |

## 7. Redis and Docker are not required

- **Docker:** ignore `docker-compose.yml` and every `docker:*` npm script.
- **Redis:** `REDIS_URL` is in `.env.example`, but the API does not connect to it. Rate
  limiting uses an in-memory fallback. Leave the value as it is.
- **Python and the AI service** (`services/ai_service`) are not needed to run the app or the
  tests. With `AI_PROVIDER_MODE=mock` no AI keys are needed either.

## 8. Install dependencies

```bash
npm install
```

This installs all workspaces (`apps/api`, `apps/web`, `packages/shared`).

## 9. Run database migrations

```bash
npm run migrate
```

Expected output, one line per file and then `[migrate] done`:

```text
[migrate] up: 001_identity.sql
...
[migrate] up: 009_reviews.sql
[migrate] done
```

Never edit migrations `001`-`006`. New migrations take the next free number (check `db/migrations/`; open PR #14 already adds `010`), are additive, and need a
`-- +down` section.

## 10. Seed the database

```bash
npm run seed
```

Expected: `[seed] 35 skills and 7 roles loaded`. It is safe to run again.

## 11. Start the API (port 4000)

```bash
npm run dev:api
```

Expected: `[api] listening on http://localhost:4000`. Leave this terminal open.

## 12. Start the web app (port 5173)

Open a **second terminal** in the repo root:

```bash
npm run dev:web
```

Open <http://localhost:5173>. The dev server proxies `/api` to port 4000.

## 13. Create a development token

Open a **third terminal** in the repo root:

```bash
npm run dev:token
```

This creates (or reuses) the learner `dev-learner@example.com` and prints a JWT, valid for
7 days. To use another email: `npm run dev:token -- you@example.com`.

To be signed in in the browser, open <http://localhost:5173>, open the browser console and run
(paste your token between the quotes):

```js
localStorage.setItem("ai-mentor.token", "<token>")
```

Reload the page. The web app reads the token from the `ai-mentor.token` key.

## 14. Check that the API responds

The health route needs no token:

```bash
curl http://localhost:4000/health
# {"status":"ok","service":"user-api","version":"0.1.0"}
```

A protected route without a token returns `401`; with the token it returns data:

```bash
curl -i http://localhost:4000/api/v1/roles                      # 401 UNAUTHORIZED
TOKEN=$(npm run dev:token --silent | tail -1)
curl -H "Authorization: Bearer $TOKEN" http://localhost:4000/api/v1/roles
```

PowerShell: `$TOKEN = (npm run dev:token --silent | Select-Object -Last 1)`.

Some lesson routes are still scaffolded and answer `501 NOT_IMPLEMENTED`
(`/path/:pathId/lessons/:lessonId`, its `/check`, and `/quiz/:quizId/submit`). That is
expected until those PRs are merged; the Lesson page shows a labelled preview lesson in the
meantime.

## 15. Run the tests

```bash
npm test
```

- It runs the `shared`, `api` and `web` suites with `vitest`.
- Without a reachable database the database integration tests skip themselves: on the test
  run, `93 passed, 37 skipped`. With `DATABASE_URL` set to a migrated database more of them
  run: `107 passed, 23 skipped` (API) plus the web suite.
- Use `AI_PROVIDER_MODE=mock` (the `.env.example` default).

## 16. Run lint

```bash
npm run lint
```

This is a TypeScript type check (`tsc --noEmit`) for `api` and `web`; it must print no errors.
Before opening a PR also run `npm run build`.

## 17. Troubleshooting

Every error here was produced and fixed while testing this guide, unless marked *(from the
code, not reproduced)*.

| Error text | Cause | Fix |
|------------|-------|-----|
| `[migrate] failed Error: connect ECONNREFUSED 127.0.0.1:5999` | `DATABASE_URL` points at a host or port where no database is listening, or `.env` was not saved | Re-copy the full string from Neon into `.env` and run `npm run migrate` again |
| `Error: listen EADDRINUSE: address already in use 0.0.0.0:4000` | Another API (or program) is already using port 4000 | Stop the other process, or set `PORT=4001` in `.env` and also point the web proxy/`VITE_API_URL` at it |
| `curl http://localhost:4000/api/v1/roles` returns `{"success":false,"error":{"code":"UNAUTHORIZED",...}}` | No `Authorization` header | Send `-H "Authorization: Bearer $TOKEN"` using the output of `npm run dev:token` |
| `501` with `NOT_IMPLEMENTED` on `/path/.../lessons/...` or `/quiz/.../submit` | Those routes are not implemented in the API yet | Expected for now; not a setup problem |
| `Missing script: "seed"` or `"dev:token"` | Your fork is older than the merged onboarding PR | Merge `upstream/main` (step 2) and run `npm install` again *(from the code, not reproduced)* |
| Connection rejected or "SSL/TLS required" with Neon | `?sslmode=require` was dropped from the string | Paste the full string from Neon, including `?sslmode=require` *(from Neon docs, not reproduced)* |
| Web app keeps sending you to the login page | No valid token in the browser | Run step 13 again and set `ai-mentor.token` in the console |

Note for the team: two migrations share the number `007` (`007_auth.sql`,
`007_auth_columns.sql`) and two share `008` (`008_phase1_schema_fixes.sql`,
`008_workflow.sql`). They apply cleanly in file-name order, but the next new migration
needs the next free number (open PR #14 already adds `010`).

## Rules to keep

- Never commit `.env` or any secret. CI runs a secret scan (gitleaks).
- One small PR per task, from your fork and your own branch. Never push to `main`.
