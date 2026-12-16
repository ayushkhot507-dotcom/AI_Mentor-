import { z } from "zod";

/**
 * POST /path/generate body. roleId is optional: without it the learner is undecided and
 * gets the six Foundation skills (FR-B14). Once onboarding stores the target role, the
 * service can read it from the profile instead (see TODO in path.service.ts).
 */
export const generatePathSchema = z
  .object({ roleId: z.string().uuid().nullable().optional() })
  .strict();

export type GeneratePathBody = z.infer<typeof generatePathSchema>;
