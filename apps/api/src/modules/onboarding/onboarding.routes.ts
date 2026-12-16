import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { idempotent } from "../../middleware/idempotency";
import { validateBody } from "../../middleware/validate";
import { onboardingSchema, onboardingUpdateSchema } from "./onboarding.schema";
import { createForm, getForm, updateForm } from "./onboarding.service";

export const onboardingRouter = Router();
onboardingRouter.use(requireAuth);

// SRS 6.5.1. The learner is always taken from the token, never from the request body.
onboardingRouter.post(
  "/form",
  validateBody(onboardingSchema),
  idempotent(async (req, res) => ({
    status: 201,
    body: { success: true, data: await createForm(req.claims!.sub, res.locals.body) },
  })),
);

onboardingRouter.get("/form", async (req, res, next) => {
  try {
    res.json({ success: true, data: await getForm(req.claims!.sub) });
  } catch (error) {
    next(error);
  }
});

onboardingRouter.put(
  "/form",
  validateBody(onboardingUpdateSchema),
  idempotent(async (req, res) => ({
    status: 200,
    body: { success: true, data: await updateForm(req.claims!.sub, res.locals.body) },
  })),
);
