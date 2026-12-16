import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/** NFR-03: one request gets 60 s in total, however many AI calls it makes. */
export const REQUEST_BUDGET_MS = 60_000;

export interface RequestContext {
  requestId: string;
  /** Epoch ms after which nobody is waiting for this request any more. */
  deadline: number;
}

/** Lets deep code (the AI client) read the request id and deadline without threading them through. */
export const requestStore = new AsyncLocalStorage<RequestContext>();

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const ctx: RequestContext = { requestId: randomUUID(), deadline: Date.now() + REQUEST_BUDGET_MS };
  const started = performance.now();
  res.setHeader("X-Request-Id", ctx.requestId);
  res.on("finish", () => {
    // Path without the query string, no bodies, no user ids: nothing personal reaches the logs.
    console.log(
      JSON.stringify({
        requestId: ctx.requestId,
        method: req.method,
        route: req.originalUrl.split("?")[0],
        status: res.statusCode,
        ms: Math.round(performance.now() - started),
      }),
    );
  });
  requestStore.run(ctx, next);
}
