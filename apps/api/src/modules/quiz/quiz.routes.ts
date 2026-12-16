import { Router } from "express";
import { notImplemented } from "../../errors";
import { requireAuth } from "../../middleware/auth";
import { aiLimit } from "../../middleware/aiLimit";
import { idempotent } from "../../middleware/idempotency";
import { getResult, submitQuiz } from "./quiz.service";

export const quizRouter = Router();
quizRouter.use(requireAuth);

quizRouter.post("/generate", aiLimit, (_req, _res, next) => {
  next(notImplemented("Generate skill quiz"));
});

quizRouter.post(
  "/:quizId/submit",
  idempotent(async (req) => ({
    status: 200,
    body: {
      success: true,
      data: await submitQuiz(req.claims!.sub, String(req.params.quizId), req.body?.answers),
    },
  })),
);

quizRouter.get("/:quizId/result", async (req, res, next) => {
  try {
    res.json({
      success: true,
      data: await getResult(req.claims!.sub, String(req.params.quizId)),
    });
  } catch (error) {
    next(error);
  }
});