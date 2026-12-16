import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../db/pool", () => ({ query: mocks.query }));

import { resolveSkillKey, upsertTopicDone } from "../modules/path/topicDone";

describe("topic progress writes", () => {
  beforeEach(() => mocks.query.mockReset());

  it("upserts on the (path_id, skill_key, topic) key from migration 008", async () => {
    mocks.query.mockResolvedValueOnce([{ progress_id: "p1" }]);
    const id = await upsertTopicDone("path", "docker", "Images", 2);
    expect(id).toBe("p1");
    const [sql, params] = mocks.query.mock.calls[0];
    expect(sql).toContain("ON CONFLICT (path_id, skill_key, topic)");
    expect(sql).toContain("skill_key");
    expect(params).toEqual(["path", "docker", "Images", 2]);
  });

  it("resolves the skill from existing progress first", async () => {
    mocks.query.mockResolvedValueOnce([{ skill_key: "linux" }]);
    await expect(resolveSkillKey("path", "Shell")).resolves.toBe("linux");
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("falls back to the lessons table, then fails clearly", async () => {
    mocks.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ skill_key: "git" }]);
    await expect(resolveSkillKey("path", "Branches")).resolves.toBe("git");
    mocks.query.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(resolveSkillKey("path", "Unknown")).rejects.toThrow(/skillKey/);
  });
});
