import http from "node:http";
import net, { type AddressInfo } from "node:net";
import type { Response } from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generate } from "../ai/client";
import { createApp } from "../app";
import { env } from "../config/env";
import { closePool } from "../db/pool";
import { ApiError } from "../errors";
import { errorHandler } from "../middleware/error";
import { requestStore } from "../middleware/requestContext";

/**
 * Floor 0 (foundation): every dependency failure becomes a fast, named, retryable answer.
 * Only the outer boundary is faked: a stand-in AI service, a closed port, a socket that never answers.
 */

const originalDb = env.databaseUrl;
const originalAi = env.aiServiceUrl;

afterEach(async () => {
  env.databaseUrl = originalDb;
  env.aiServiceUrl = originalAi;
  await closePool();
  vi.restoreAllMocks();
});

async function listen(server: http.Server | net.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

function stop(server: http.Server | net.Server): Promise<void> {
  if (server instanceof http.Server) server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

/** A port nothing listens on: connections are refused at once, like a stopped container. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  const port = await listen(server);
  await stop(server);
  return port;
}

async function fakeAi(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, close: () => stop(server) };
}

function runHandler(err: unknown): { status: number; body: { error: Record<string, unknown> } } {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  errorHandler(err, {} as never, res as unknown as Response, () => undefined);
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
}

const pgError = (code: string) => Object.assign(new Error(`pg ${code}`), { code });

describe("error contract", () => {
  it.each([
    ["connection refused", pgError("ECONNREFUSED"), 503, "SERVICE_UNAVAILABLE"],
    ["pool connect timeout", new Error("timeout exceeded when trying to connect"), 503, "SERVICE_UNAVAILABLE"],
    ["server went away", pgError("08006"), 503, "SERVICE_UNAVAILABLE"],
    ["statement_timeout", pgError("57014"), 504, "TIMEOUT"],
    ["lock_timeout", pgError("55P03"), 503, "SERVICE_UNAVAILABLE"],
    ["deadlock", pgError("40P01"), 503, "SERVICE_UNAVAILABLE"],
    ["serialization failure", pgError("40001"), 503, "SERVICE_UNAVAILABLE"],
  ])("maps a Postgres %s to %i naming the database", (_name, err, status, code) => {
    const out = runHandler(err);
    expect(out.status).toBe(status);
    expect(out.body.error).toMatchObject({ code, service: "db", retryable: true });
  });

  it("keeps client errors and unknown failures non-retryable and unnamed", () => {
    expect(new ApiError(400, "VALIDATION_ERROR", "bad").toBody().error).toMatchObject({ retryable: false });
    expect(new ApiError(400, "VALIDATION_ERROR", "bad").toBody().error.service).toBeUndefined();

    const out = runHandler(new Error("boom"));
    expect(out.status).toBe(500);
    expect(out.body.error).toMatchObject({ code: "INTERNAL_ERROR", retryable: false });
    expect(out.body.error.service).toBeUndefined();
  });

  it("answers a malformed id that reaches Postgres (22P02) with 400, not 500", () => {
    const out = runHandler(pgError("22P02"));
    expect(out.status).toBe(400);
    expect(out.body.error).toMatchObject({ code: "VALIDATION_ERROR", retryable: false });
    expect(out.body.error.service).toBeUndefined();
  });

  // Milestone security pass: a bad or huge request body is the client's mistake, not a 500.
  it("answers malformed JSON with 400 VALIDATION_ERROR", async () => {
    const res = await request(createApp())
      .post("/api/v1/roles/suggest")
      .set("Content-Type", "application/json")
      .send('{"a":');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", retryable: false });
  });

  it("answers a body over 1 MB with 400 VALIDATION_ERROR", async () => {
    const res = await request(createApp())
      .post("/api/v1/roles/suggest")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ x: "A".repeat(1_100_000) }));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", message: "Request body is too large" });
  });
});

describe("request context", () => {
  it("tags each response with a request id and logs one line without the query string", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await request(createApp()).get("/health?email=learner@example.com");

    const requestId = res.headers["x-request-id"];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes(requestId));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({ requestId, method: "GET", route: "/health", status: 200 });
    expect(line).not.toContain("learner@example.com");
  });
});

describe("AI client against a stand-in AI service", () => {
  it("passes the remaining request budget and the request id to the AI service", async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    const ai = await fakeAi((req, res) => {
      seen.push(req.headers);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ success: true, data: {} }));
    });
    env.aiServiceUrl = ai.url;
    try {
      await requestStore.run({ requestId: "req-1", deadline: Date.now() + 5000 }, () =>
        generate("outline", { task: "outline", skillKey: "python", level: 1, promptVersion: "v1" }),
      );
    } finally {
      await ai.close();
    }
    const budget = Number(seen[0]["x-request-timeout-ms"]);
    expect(budget).toBeGreaterThan(4000);
    expect(budget).toBeLessThanOrEqual(5000);
    expect(seen[0]["x-request-id"]).toBe("req-1");
  });

  it("turns a non-JSON reply into a 503 naming the AI service instead of crashing", async () => {
    const ai = await fakeAi((_req, res) => {
      res.statusCode = 502;
      res.end("<html>bad gateway</html>");
    });
    env.aiServiceUrl = ai.url;
    try {
      await expect(
        generate("outline", { task: "outline", skillKey: "python", level: 1, promptVersion: "v1" }),
      ).rejects.toMatchObject({ status: 503, service: "ai" });
    } finally {
      await ai.close();
    }
  });

  it("answers 504 TIMEOUT once the request deadline passes while the AI service hangs", async () => {
    const ai = await fakeAi(() => undefined);
    env.aiServiceUrl = ai.url;
    const started = Date.now();
    try {
      await expect(
        requestStore.run({ requestId: "req-2", deadline: Date.now() + 300 }, () =>
          generate("outline", { task: "outline", skillKey: "python", level: 1, promptVersion: "v1" }),
        ),
      ).rejects.toMatchObject({ status: 504, code: "TIMEOUT", service: "ai" });
    } finally {
      await ai.close();
    }
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("answers 503 at once when the AI service is stopped", async () => {
    env.aiServiceUrl = `http://127.0.0.1:${await closedPort()}`;
    const started = Date.now();
    await expect(
      generate("outline", { task: "outline", skillKey: "python", level: 1, promptVersion: "v1" }),
    ).rejects.toMatchObject({ status: 503, service: "ai" });
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("Gate 0: the API answers within 3 s when the database is stopped or hanging", () => {
  it("database stopped: 503 naming the database", async () => {
    env.databaseUrl = `postgres://ai_mentor:ai_mentor@127.0.0.1:${await closedPort()}/ai_mentor`;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const started = Date.now();
    const res = await request(createApp()).get("/api/v1/site/stats");
    expect(Date.now() - started).toBeLessThan(3000);
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ service: "db", retryable: true });
  });

  it("database hanging (accepts, never answers): 503 after the 2 s connection wait", async () => {
    const sockets: net.Socket[] = [];
    const blackhole = net.createServer((socket) => sockets.push(socket));
    const port = await listen(blackhole);
    env.databaseUrl = `postgres://ai_mentor:ai_mentor@127.0.0.1:${port}/ai_mentor`;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const started = Date.now();
    try {
      const res = await request(createApp()).get("/api/v1/site/stats");
      expect(Date.now() - started).toBeLessThan(3000);
      expect(res.status).toBe(503);
      expect(res.body.error).toMatchObject({ service: "db", retryable: true });
    } finally {
      sockets.forEach((s) => s.destroy());
      await stop(blackhole);
    }
  });

  it("readiness names each dependency that is down", async () => {
    env.databaseUrl = `postgres://ai_mentor:ai_mentor@127.0.0.1:${await closedPort()}/ai_mentor`;
    env.aiServiceUrl = `http://127.0.0.1:${await closedPort()}`;
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await request(createApp()).get("/health/ready");
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: "down", checks: { db: "down", ai: "down" } });
  });
});
