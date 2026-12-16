
import { Router } from "express";
import { selectRoleSchema, type SelectRoleInput } from "./roles.schema";
import { ensureCatalog, roleSkills } from "../../db/catalog";
import { query } from "../../db/pool";
import { forbidden } from "../../errors";
import { requireAuth } from "../../middleware/auth";
import { validateBody } from "../../middleware/validate";
import { suggestRoles, selectRole } from "./roles.service";

const handle =
  (fn: (req: import("express").Request, res: import("express").Response) => Promise<void>) =>
  (req: import("express").Request, res: import("express").Response, next: import("express").NextFunction): void => {
    fn(req, res).catch(next);
  };

export const rolesRouter = Router();

rolesRouter.use(requireAuth);

rolesRouter.get("/", handle(async (_req, res) => {
  await ensureCatalog();

  const rows = await query<{
    role_id: string;
    role_name: string;
    description: string;
  }>(
    "SELECT role_id, role_name, description FROM roles ORDER BY role_name",
  );

  const roles = await Promise.all(
    rows.map(async (role) => ({
      roleId: role.role_id,
      roleName: role.role_name,
      description: role.description,
      skills: await roleSkills(role.role_id),
    })),
  );

  res.json({ roles });
}));

rolesRouter.post("/suggest", handle(async (req, res) => {
  if (req.claims?.role !== "learner") {
    throw forbidden("Only learners can request role suggestions");
  }

  res.json(await suggestRoles(req.claims.sub));
}));

rolesRouter.post(
  "/select",
  validateBody(selectRoleSchema),
  handle(async (req, res) => {
    if (req.claims?.role !== "learner") {
      throw forbidden("Only learners can select a role");
    }

    const { roleId } = res.locals.body as SelectRoleInput;

    res.json(await selectRole(req.claims.sub, roleId));
  }),
);
