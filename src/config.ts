// Environment configuration. No secrets in code (see .env.example).
import {
  SERVICE_ENV_VARS,
  type PeerAddresses,
  type ServiceName,
} from "./clients/grpc-clients.js";

export interface Config {
  port: number;
  jwtSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  /**
   * Explicitly configured gRPC peers (host:port). A service is called over
   * gRPC only when its *_SERVICE_ADDR var is set; unset = stub mode for
   * that service, so the gateway boots standalone and services can be
   * wired one by one.
   */
  peers: PeerAddresses;
  grpcDeadlineMs: number;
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

function loadPeers(): PeerAddresses {
  const peers: PeerAddresses = {};
  for (const name of Object.keys(SERVICE_ENV_VARS) as ServiceName[]) {
    const envVar = SERVICE_ENV_VARS[name];
    const value = process.env[envVar]?.trim();
    if (!value) continue; // unset/empty = stub mode for this service
    const match = /^([^\s:]+):(\d{1,5})$/.exec(value);
    const port = match ? Number(match[2]) : 0;
    if (!match || port < 1 || port > 65535) {
      throw new Error(`${envVar} must be host:port, got: ${value}`);
    }
    peers[name] = value;
  }
  return peers;
}

export function loadConfig(): Config {
  return {
    port: Number(process.env.PORT ?? 4000),
    jwtSecret: required("JWT_SECRET"),
    jwtIssuer: process.env.JWT_ISSUER ?? "",
    jwtAudience: process.env.JWT_AUDIENCE ?? "",
    peers: loadPeers(),
    grpcDeadlineMs: Number(process.env.GRPC_DEADLINE_MS ?? 5000),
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
