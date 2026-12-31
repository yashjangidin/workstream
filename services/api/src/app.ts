import cors from "@fastify/cors";
import Fastify, { type FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { companyRoutes } from "./company.js";
import { config } from "./config.js";
import { correctionRoutes } from "./corrections.js";
import { deviceRoutes } from "./device-api.js";
import { employeeRoutes } from "./employees.js";
import { jobsRoutes } from "./jobs.js";
import { digest } from "./repository.js";
import { signupRoutes } from "./signup.js";

/** Requests a minute, counted per sign-in, so a whole office behind one address does not share one limit. */
function limits() {
  const counts = new Map<string, { count: number; until: number }>();
  const over = (key: string, limit: number) => {
    const now = Date.now(), known = counts.get(key);
    if (known && known.until > now) return ++known.count > limit;
    if (counts.size > 20000) for (const [name, item] of counts) if (item.until <= now) counts.delete(name);
    counts.set(key, { count: 1, until: now + 60000 });
    return false;
  };
  return (request: FastifyRequest) => {
    // Render sits behind Cloudflare, which sets this header itself; without it every visitor has the proxy's address.
    const visitor = String(request.headers["cf-connecting-ip"] ?? request.ip), signIn = request.headers.authorization;
    if (request.url.startsWith("/v1/signup")) return over("signup:" + visitor, 10);
    if (request.url.startsWith("/v1/device/enroll")) return over("enroll:" + visitor, 60); // a team set up in one go
    return over("ip:" + visitor, 3000) || over(signIn ? "key:" + digest(signIn) : "anonymous:" + visitor, 300);
  };
}

export async function buildApp(logger = false) {
  const app = Fastify({ logger, bodyLimit: 100_000 }), overLimit = limits();
  app.addHook("onRequest", async (request, reply) => {
    reply.headers({
      "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains", "Cache-Control": "no-store",
    });
    if (overLimit(request)) return reply.code(429).header("Retry-After", "60").send({ message: "Too many requests. Please wait one minute." });
  });
  await app.register(cors, { origin: config.APP_BASE_URL, methods: ["GET", "POST", "PUT", "PATCH", "DELETE"], maxAge: 86400 });
  // Must come before the routes: Fastify gives each route the handler that exists when it is registered.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ message: error.issues.find(issue => issue.code === "custom" || issue.code === "invalid_string")?.message ?? `Check: ${[...new Set(error.issues.map(issue => issue.path.join(".") || "request"))].join(", ")}.` });
    const { statusCode = 500, publicCode } = error as { statusCode?: number; publicCode?: string };
    if (statusCode >= 500) request.log.error({ err: error }, "Request failed");
    return reply.code(statusCode).send({ message: statusCode < 500 && error instanceof Error ? error.message : "Something went wrong. Please try again.", ...(publicCode ? { code: publicCode } : {}) });
  });
  app.get("/", async () => ({ service: "Workstream API", status: "ok", health: "/healthz" }));
  app.get("/healthz", async () => ({ status: "ok" }));
  for (const routes of [signupRoutes, deviceRoutes, employeeRoutes, companyRoutes, correctionRoutes, jobsRoutes]) await app.register(routes);
  return app;
}
