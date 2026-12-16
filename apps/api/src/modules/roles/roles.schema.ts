import { z } from "zod";

export const selectRoleSchema = z.object({
  roleId: z.union([
    z.string().uuid(),
    z.literal("not_sure"),
  ]),
});

export type SelectRoleInput = z.infer<typeof selectRoleSchema>;