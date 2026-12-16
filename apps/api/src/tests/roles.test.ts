
import request from "supertest";
import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockQuery, mockRoleSkills, mockEnsureCatalog } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockRoleSkills: vi.fn(),
  mockEnsureCatalog: vi.fn(),
}));

vi.mock("../db/pool", () => ({
  query: mockQuery,
}));

vi.mock("../db/catalog", () => ({
  ensureCatalog: mockEnsureCatalog,
  roleSkills: mockRoleSkills,
}));

import { createApp } from "../app";
import { env } from "../config/env";

const app = createApp();

const roleId = "11111111-1111-4111-8111-111111111111";

const roleRows = [
  "Data Analyst",
  "Cybersecurity Analyst",
  "Software Engineer",
  "DevOps Engineer",
  "Data Scientist",
  "AI Engineer",
  "Cloud Engineer",
].map((roleName, index) => ({
  role_id: `11111111-1111-4111-8111-${String(index + 1).padStart(12, "0")}`,
  role_name: roleName,
  description: `${roleName} role`,
}));

function createToken(role: "learner" | "admin") {
  return jwt.sign(
    {
      sub: "test-user-id",
      email: "test@example.com",
      role,
    },
    env.jwtSecret,
  );
}

beforeEach(() => {
  mockQuery.mockReset();
  mockRoleSkills.mockReset();
  mockEnsureCatalog.mockReset();

  mockEnsureCatalog.mockResolvedValue(undefined);
  mockRoleSkills.mockResolvedValue([]);

  mockQuery.mockImplementation(async (sql: string) => {
    if (sql.includes("SELECT role_id, role_name, description FROM roles")) {
      return roleRows;
    }

    if (sql.includes("FROM student_skills")) {
      return [];
    }

    if (sql.includes("SELECT role_id, role_name FROM roles WHERE role_id = $1")) {
      return [{ role_id: roleId, role_name: "Data Analyst" }];
    }

    return [];
  });
});

describe("Roles API authentication", () => {
  it("rejects unauthenticated role suggestions", async () => {
    const response = await request(app).post("/api/v1/roles/suggest");

    expect(response.status).toBe(401);
  });

  it("rejects unauthenticated role selection", async () => {
    const response = await request(app)
      .post("/api/v1/roles/select")
      .send({ roleId });

    expect(response.status).toBe(401);
  });

  it("rejects admin role suggestions", async () => {
    const response = await request(app)
      .post("/api/v1/roles/suggest")
      .set("Authorization", `Bearer ${createToken("admin")}`);

    expect(response.status).toBe(403);
  });

  it("rejects admin role selection", async () => {
    const response = await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", `Bearer ${createToken("admin")}`)
      .send({ roleId });

    expect(response.status).toBe(403);
  });

  it("rejects an unknown role ID", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT role_id, role_name FROM roles WHERE role_id = $1")) {
        return [];
      }
      return [];
    });

    const response = await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", `Bearer ${createToken("learner")}`)
      .send({ roleId: "22222222-2222-4222-8222-222222222222" });

    expect(response.status).toBe(400);
  });

  it("returns seven role suggestions for an authenticated learner", async () => {
    const response = await request(app)
      .post("/api/v1/roles/suggest")
      .set("Authorization", `Bearer ${createToken("learner")}`);

    expect(response.status).toBe(200);
    expect(response.body.suggestions).toHaveLength(7);
    expect(response.body.suggestions[0]).toHaveProperty("roleId");
    expect(response.body.suggestions[0]).toHaveProperty("title");
    expect(response.body.suggestions[0]).toHaveProperty("fitPercent");
    expect(response.body.suggestions[0]).toHaveProperty("bestFit", true);
  });

  it("saves a valid selected role", async () => {
    const response = await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", `Bearer ${createToken("learner")}`)
      .send({ roleId });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      roleId,
      roleName: "Data Analyst",
    });
  });

  it("supports selecting not sure yet", async () => {
    const response = await request(app)
      .post("/api/v1/roles/select")
      .set("Authorization", `Bearer ${createToken("learner")}`)
      .send({ roleId: "not_sure" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      roleId: "not_sure",
      roleName: "Not sure yet",
    });
  });
});
