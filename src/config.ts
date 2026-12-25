// Environment configuration. No secrets in code (see .env.example).
export interface Config {
  port: number;
  jwtSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  grpcMode: "stub" | "grpc";
  redisUrl: string | null;
  rateLimitPerMinute: number;
  maxDepth: number;
  maxComplexity: number;
  maxPageSize: number;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function loadConfig(): Config {
  return {
    port: Number(process.env.PORT ?? 4000),
    jwtSecret: required("JWT_SECRET"),
    jwtIssuer: process.env.JWT_ISSUER ?? "",
    jwtAudience: process.env.JWT_AUDIENCE ?? "",
    grpcMode: process.env.GRPC_MODE === "grpc" ? "grpc" : "stub",
    redisUrl: process.env.REDIS_URL ? process.env.REDIS_URL : null,
    rateLimitPerMinute: Number(
      process.env.RATE_LIMIT_PER_MINUTE ?? process.env.RATE_LIMIT_MAX_REQUESTS ?? 300,
    ),
    maxDepth: Number(process.env.GRAPHQL_MAX_DEPTH ?? 7),
    maxComplexity: Number(
      process.env.GRAPHQL_MAX_COMPLEXITY ?? process.env.GRAPHQL_COST_LIMIT ?? 1000,
    ),
    maxPageSize: Math.min(Number(process.env.GRAPHQL_MAX_PAGE_SIZE ?? 50), 50),
  };
}
