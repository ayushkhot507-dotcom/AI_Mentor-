import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { getPool } from "../../db/pool";
import { unauthorized } from "../../errors";
import { requireAuth } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import { dashboardHandler } from "../dashboard/dashboard.routes";
import { markTopicCompleteById } from "./content.service";
import {
  learningResources,
  learningSummary,
  markTopicDone,
  quizHistory,
} from "./learning.service";

const handle =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

/** Grouped dashboard read model and progress routes (SRS 4.4, layer "learning content"). */
export const learningRouter = Router();
learningRouter.use(requireAuth);

learningRouter.get("/dashboard", dashboardHandler);
learningRouter.get(
  "/summary",
  handle(async (req, res) => {
    res.json(await learningSummary(getPool(), req.claims!.sub));
  }),
);
learningRouter.get(
  "/history",
  handle(async (req, res) => {
    res.json({ attempts: await quizHistory(getPool(), req.claims!.sub) });
  }),
);
learningRouter.get(
  "/resources",
  handle(async (req, res) => {
    res.json(await learningResources(getPool(), req.claims!.sub));
  }),
);
learningRouter.post(
  "/topics/complete",
  validateBody(z.object({ pathId: z.string().uuid(), topic: z.string().min(1), skillKey: z.string().min(1).optional() })),
  handle(async (req, res) => {
    const { pathId, topic, skillKey } = res.locals.body as { pathId: string; topic: string; skillKey?: string };
    res.json(await markTopicDone(getPool(), req.claims!.sub, pathId, topic, skillKey));
  }),
);
learningRouter.post("/topics/:progressId/complete", async (req, res, next) => {
  try {
    const studentId = req.claims?.sub;
    if (!studentId) {
      next(unauthorized());
      return;
    }
    const result = await markTopicCompleteById(
      getPool(),
      studentId,
      req.params.progressId,
    );
    res.status(200).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});