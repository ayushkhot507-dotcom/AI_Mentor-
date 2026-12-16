import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import { googleLoginSchema, loginSchema, registerSchema } from "./auth.schema";
import { type AuthService, defaultAuthService } from "./auth.service";
import type { GoogleLoginInput, LoginInput, RegisterInput } from "./auth.types";

/** Authentication routes for email/password registration, login, and Firebase Google sign-in. */
export function createAuthRouter(authService: AuthService = defaultAuthService): Router {
  const router = Router();

  router.post("/register", validateBody(registerSchema), async (_req, res, next) => {
    try {
      const result = await authService.register(res.locals.body as RegisterInput);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post("/login", validateBody(loginSchema), async (_req, res, next) => {
    try {
      const result = await authService.login(res.locals.body as LoginInput);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  const handleGoogleLogin = async (
    _req: Parameters<Parameters<Router["post"]>[1]>[0],
    res: Parameters<Parameters<Router["post"]>[1]>[1],
    next: Parameters<Parameters<Router["post"]>[1]>[2],
  ): Promise<void> => {
    try {
      const result = await authService.googleLogin(res.locals.body as GoogleLoginInput);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };

  router.post("/google", validateBody(googleLoginSchema), handleGoogleLogin);
  router.post("/google-login", validateBody(googleLoginSchema), handleGoogleLogin);

  router.get("/me", requireAuth, (req, res) => {
    res.json({ user: req.claims });
  });

  return router;
}

export const authRouter = createAuthRouter();
