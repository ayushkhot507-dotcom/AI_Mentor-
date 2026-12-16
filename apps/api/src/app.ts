import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { env } from "./config/env";
import { getFlags } from "./config/flags";
import { getPool } from "./db/pool";
import { notFound } from "./errors";
import { adminRouter } from "./modules/admin/admin.routes";
import { aiRouter } from "./modules/ai/ai.routes";
import { createAuthRouter } from "./modules/auth/auth.routes";
import type { AuthService } from "./modules/auth/auth.service";
import { learningRouter } from "./modules/learning/learning.routes";
import { onboardingRouter } from "./modules/onboarding/onboarding.routes";
import { pathRouter } from "./modules/path/path.routes";
import { publicRouter } from "./modules/public/public.routes";
import { quizRouter } from "./modules/quiz/quiz.routes";
import { rolesRouter } from "./modules/roles/roles.routes";
import { errorHandler, notFoundHandler } from "./middleware/error";
import { requestContext } from "./middleware/requestContext";

/** Phase 2 features stay unreachable while their settings are off (IF-10). */
function disabledFeatureGuard(req: Request, _res: Response, next: NextFunction): void {
  const flags = getFlags();
  const prefix = req.path.split("/")[1];
  const flagByPrefix: Record<string, keyof typeof flags> = {
    video: "video",
    voice: "voice",
    catalog: "catalog",
    payments: "payments",
  };
  const flag = flagByPrefix[prefix];
  if (flag && !flags[flag]) {
    next(notFound("Feature is not available"));
    return;
  }
  next();
}

export interface AppDependencies {
  authService?: AuthService;
}

export function createApp(deps: AppDependencies = {}): express.Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(requestContext);
  app.use(helmet());
  // Production only allows the origins listed in CORS_ORIGINS; development stays open.
  app.use(cors(env.nodeEnv === "production" || env.corsOrigins.length
    ? { origin: env.corsOrigins }
    : undefined));
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "user-api", version: "0.1.0" });
  });

  // Readiness names what is down. Only the database makes the API unready: without the AI
  // service, saved lessons, the dashboard and sign-in still work.
  app.get("/health/ready", async (_req, res) => {
    const [db, ai] = await Promise.all([
      getPool().query("SELECT 1").then(() => "up", () => "down"),
      fetch(`${env.aiServiceUrl}/health`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => (r.ok ? "up" : "down"),
        () => "down",
      ),
    ]);
    const status = db === "down" ? "down" : ai === "down" ? "degraded" : "ok";
    res.status(db === "down" ? 503 : 200).json({ status, checks: { db, ai } });
  });

  app.use("/api/v1", disabledFeatureGuard);
  app.use("/api/v1/site", publicRouter);
  app.use("/api/v1/auth", createAuthRouter(deps.authService));
  app.use("/api/v1/ai", aiRouter);
  app.use("/api/v1/onboarding", onboardingRouter);
  app.use("/api/v1/roles", rolesRouter);
  app.use("/api/v1/quiz", quizRouter);
  app.use("/api/v1/path", pathRouter);
  app.use("/api/v1/learning", learningRouter);
  app.use("/api/v1/admin", adminRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
