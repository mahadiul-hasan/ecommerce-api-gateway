import { createServer } from "node:http";
import type { ValidationRule } from "graphql";
import { createSchema, createYoga } from "graphql-yoga";
import { verifyRequestAuth } from "./auth/jwt.js";
import { createClients, describeModes } from "./clients/index.js";
import { loadConfig } from "./config.js";
import { createRateLimiter } from "./rate-limit.js";
import { createGatewayContext, resolvers, type GatewayContext } from "./schema/resolvers.js";
import { typeDefs } from "./schema/typeDefs.js";
import { createLimitRules } from "./validation/limits.js";

// API Gateway: the single public entry point (GraphQL over HTTPS).
// Pipeline per request: rate limit -> JWT verify -> GraphQL validation
// (depth/complexity/pagination) -> field-permission checks in resolvers ->
// gRPC fan-out to services (DataLoader-batched).

const config = loadConfig();
const clients = createClients(config.peers, { deadlineMs: config.grpcDeadlineMs });
const rateLimiter = createRateLimiter(config.redisUrl, config.rateLimitPerMinute);

const yoga = createYoga({
  schema: createSchema<GatewayContext>({ typeDefs, resolvers }),
  graphqlEndpoint: "/graphql",
  // Depth / complexity / pagination validation rules.
  plugins: [
    {
      onValidate({ addValidationRule }: { addValidationRule: (rule: ValidationRule) => void }) {
        for (const rule of createLimitRules({
          maxDepth: config.maxDepth,
          maxComplexity: config.maxComplexity,
          maxPageSize: config.maxPageSize,
        })) {
          addValidationRule(rule);
        }
      },
    },
  ],
  context: ({ request }) =>
    createGatewayContext({
      auth: verifyRequestAuth(
        request.headers.get("authorization"),
        config.jwtSecret,
        config.jwtIssuer,
        config.jwtAudience,
      ),
      clients,
      maxPageSize: config.maxPageSize,
      ip: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined,
      userAgent: request.headers.get("user-agent") ?? undefined,
    }),
});

const server = createServer(async (req, res) => {
  try {
  if (req.url === "/healthz" || req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", service: "api-gateway", services: clients.modes }));
    return;
  }

  // Rate limit before any expensive work. Key: signed-in user when a
  // (verified) token is present, else client IP.
  const auth = verifyRequestAuth(
    req.headers.authorization ?? null,
    config.jwtSecret,
    config.jwtIssuer,
    config.jwtAudience,
  );
  const key = auth.userId ?? req.socket.remoteAddress ?? "unknown";
  if (!(await rateLimiter.consume(key))) {
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ errors: [{ message: "Too many requests" }] }));
    return;
  }

  return yoga(req, res);
  } catch (err) {
    console.error("gateway request error:", err);
    if (!res.headersSent) {
      res.writeHead(500, { "content-type": "application/json" });
    }
    res.end(JSON.stringify({ errors: [{ message: "Internal server error" }] }));
  }
});

server.listen(config.port, () => {
  console.log(
    `api-gateway listening on :${config.port} (GraphQL: /graphql, health: /healthz)`,
  );
  console.log("downstream services (grpc only when *_SERVICE_ADDR is set):");
  for (const line of describeModes(config.peers)) console.log(line);
});
