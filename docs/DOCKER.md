# Running the whole project with Docker

`docker-compose.yml` starts the complete Phase 1 stack with one command:

| Service | Container port | Host URL | Notes |
|---------|----------------|----------|-------|
| `postgres` | 5432 | `localhost:5432` | PostgreSQL 16, data in the `pgdata` volume |
| `redis` | 6379 | `localhost:6379` | Disposable counters/cache |
| `migrate` | – | – | One-shot job; applies new migrations, skips applied ones |
| `api` | 4000 | <http://localhost:4000/health> | Express User API, `/api/v1` |
| `ai` | 8000 | <http://localhost:8000/health> | FastAPI AI service, mock mode by default |
| `web` | 5173 | <http://localhost:5173> | React dev server with hot reload |

## Start

Prerequisites: Docker Desktop with Compose v2 (or Docker Engine with the Compose plugin).

```powershell
Copy-Item .env.example .env          # once; .env is required by Compose
npm run docker:up                    # docker compose up --build -d
```

Compose waits for PostgreSQL and Redis to become healthy, runs the migrations, waits for
the AI service, then starts the API and finally the web app. First start downloads images
and installs dependencies; later starts are much faster.

Open <http://localhost:5173>. The API health check is <http://localhost:4000/health>.

**No API keys are needed:** `AI_PROVIDER_MODE=mock` is the default in `.env.example`.
Check `docker compose logs ai` to confirm. Set `GEMINI_API_KEY` / `GROQ_API_KEY` in `.env`
only when switching provider modes (note the AI-service security findings in the audit;
do not expose `GEMINI_API_KEY` in generated error responses).

## Operate

From the repository root:

| Task | Command |
|------|---------|
| Status | `docker compose ps` |
| Follow all logs | `npm run docker:logs` |
| One service's logs | `docker compose logs -f api` |
| Restart a service | `docker compose restart api` |
| Stop without deleting data | `npm run docker:down` |
| Stop and **delete the database** | `docker compose down -v` |
| Rebuild after changing Dockerfiles/deps | `npm run docker:up` |
| Run a command inside the API container | `docker compose exec api sh` |
| Open a database shell | `docker compose exec postgres psql -U ai_mentor -d ai_mentor` |

Source folders are bind-mounted (`apps/api/src`, `apps/web/src`, `packages/shared/src`,
`config`, `db`, `services/ai_service/app`), so ordinary code edits are picked up by
`tsx watch`, Vite HMR and the Python process restart. Changes to `package.json`,
`requirements.txt` or a Dockerfile require `npm run docker:up` to rebuild the image.

## Demo data

The landing page reads real numbers and reviews from PostgreSQL. To seed 50 learner
accounts and 20 reviews (idempotent, password `DemoPass123` for the seeded accounts):

```powershell
npm run seed:demo
```

A ready-made account is `demo@aimentor.dev` / `DemoPass123`; it already has a DevOps
Engineer profile and path. `GET /api/v1/site/stats` and `/api/v1/site/reviews` are public.

## Environment and ports

Compose injects `.env` into every container and then overrides the values that must differ
inside Docker:

- `DATABASE_URL` → `postgres://ai_mentor:ai_mentor@postgres.internal:5432/ai_mentor`
- `REDIS_URL` → `redis://redis.internal:6379`
- `AI_SERVICE_URL` → `http://ai.internal:8000`

Services are reached by their `.internal` aliases, not bare names. When a service is stopped, a
bare name such as `ai` waits 5 s on Docker's DNS and could resolve to a public host (`.ai` is a
real top-level domain); an `.internal` name fails at once and never leaves the machine.
- `FEATURE_FLAGS_PATH` → `/app/config/feature-flags.json`
- `VITE_API_URL` → `http://localhost:4000/api/v1` (browser-side, host port)

Your `.env` values for `JWT_SECRET`, `AI_PROVIDER_MODE`, provider keys/models,
`PROMPT_VERSION` and `POSTGRES_PORT` still apply. If host port 5432, 4000, 5173, 6379 or
8000 is busy, change the left-hand side of the matching `ports` entry in
`docker-compose.yml` and update `VITE_API_URL` if the API port changes.

## Migrations

The `migrate` job keeps applied filenames and checksums in `schema_migrations`:

- first start applies `db/migrations/*.sql` in order;
- later starts are a no-op, so `docker compose up` is safe to repeat;
- editing an already applied file is rejected — add a new `NNN_...sql` instead;
- a database created by the old `npm run migrate` runner is baselined automatically.

`docker compose down -v` removes the `pgdata` volume and starts from an empty database.

## What works now

Open <http://localhost:5173> and create an account — the full learner flow is wired:
onboarding → role ranking → skill quiz → deterministic path → saved outline and lesson →
lesson check. Mock AI mode needs no keys. Admin CRUD routes still return
`501 NOT_IMPLEMENTED`, as does Google sign-in (it is reused from the existing provider code).

If you already have a token from an earlier build, sign out and sign in again: the API now
issues tokens from `/api/v1/auth/register` and `/api/v1/auth/login`, stored under
`localStorage["ai-mentor.token"]`. See [SETUP.md](SETUP.md) for the equivalent non-Docker flow.

## Troubleshooting

| Symptom | Cause / fix |
|---------|-------------|
| `env file /path/.env not found` | Run `Copy-Item .env.example .env` first. |
| `port is already allocated` | Change the host side of the port mapping or stop the other service. |
| `api` exits with `ECONNREFUSED postgres` | Wait for healthchecks; check `docker compose logs postgres`. |
| `migrate` fails with "changed after it was applied" | Restore the original migration file and add changes in a new file. |
| Web shows "Authentication required" on roles | Expected: there is no login yet; set a token in `localStorage` as described above. |
| Code edits not reflected | `docker compose restart <service>`; deps/Dockerfile changes need `npm run docker:up`. |
