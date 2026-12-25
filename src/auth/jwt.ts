import jwt from "jsonwebtoken";

// JWT verification for access tokens issued by auth-service.
// The gateway only VERIFIES; it never issues tokens and never sees passwords.

export type PlatformRole =
  | "customer" | "delivery_person" | "support_agent"
  | "finance" | "platform_admin" | "super_admin";

export type StoreRole = "owner" | "manager" | "staff" | "delivery";

export interface StoreMembershipClaim {
  storeId: string;
  role: StoreRole;
}

export interface AuthContext {
  /** null = anonymous request. */
  userId: string | null;
  role: PlatformRole | null;
  /**
   * Explicit "resource:action" permissions from the token's `permissions`
   * claim (auth-service embeds them). Checked alongside the role map.
   */
  permissions: string[];
  /**
   * Store memberships for store-scope checks. auth-service does not embed
   * these yet: TODO(phase-1) populate via store-service CheckStoreAccess
   * (master/contracts/store.proto) or embed in the token at login.
   */
  storeMemberships: StoreMembershipClaim[];
}

export const ANONYMOUS: AuthContext = {
  userId: null,
  role: null,
  permissions: [],
  storeMemberships: [],
};

interface TokenClaims {
  sub: string;
  role: PlatformRole;
  permissions?: string[];
  storeMemberships?: StoreMembershipClaim[];
}

/**
 * Verify the Authorization header. Returns ANONYMOUS for a missing,
 * malformed, expired or wrongly-signed token - public fields still work,
 * protected fields then reject with FORBIDDEN (no information leak about
 * which check failed).
 */
export function verifyRequestAuth(
  authorizationHeader: string | null,
  secret: string,
  issuer: string,
  audience: string,
): AuthContext {
  if (!authorizationHeader?.startsWith("Bearer ")) return ANONYMOUS;
  const token = authorizationHeader.slice("Bearer ".length).trim();
  try {
    // auth-service tokens carry sub/role/permissions; iss/aud are only
    // enforced when configured (JWT_ISSUER / JWT_AUDIENCE env).
    const claims = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      ...(issuer ? { issuer } : {}),
      ...(audience ? { audience } : {}),
    }) as TokenClaims;
    return {
      userId: claims.sub,
      role: claims.role,
      permissions: claims.permissions ?? [],
      storeMemberships: claims.storeMemberships ?? [],
    };
  } catch {
    return ANONYMOUS;
  }
}
