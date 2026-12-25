import { GraphQLError } from "graphql";
import type { AuthContext, PlatformRole, StoreRole } from "./jwt.js";

// Field-level RBAC. Permissions are "resource:action" strings.
// - Platform permissions come from the user's platform role.
// - Store permissions come from the user's role IN A SPECIFIC STORE
//   (store-scope check): staff of store A has no rights in store B.
// The FIELD_PERMISSIONS map is the single place that declares which
// GraphQL field needs which permission; resolvers enforce it.

export type Permission =
  // platform
  | "profile:read" | "profile:update" | "address:read" | "address:write"
  | "wishlist:read" | "wishlist:write" | "store:approve" | "store:suspend"
  | "commission:update" | "user:moderate"
  // store-scoped
  | "store:read" | "store:update" | "store:member:invite"
  | "product:create" | "product:update" | "product:delete"
  | "order:read" | "payout:read";

const PLATFORM_ROLE_PERMISSIONS: Record<PlatformRole, readonly Permission[]> = {
  customer: [
    "profile:read", "profile:update", "address:read", "address:write",
    "wishlist:read", "wishlist:write",
  ],
  delivery_person: ["profile:read", "profile:update"],
  support_agent: ["profile:read", "user:moderate"],
  finance: ["profile:read"],
  platform_admin: ["profile:read", "user:moderate", "store:approve", "store:suspend"],
  super_admin: [
    "profile:read", "profile:update", "address:read", "address:write",
    "wishlist:read", "wishlist:write", "store:approve", "store:suspend",
    "commission:update", "user:moderate",
  ],
};

const STORE_ROLE_PERMISSIONS: Record<StoreRole, readonly Permission[]> = {
  owner: [
    "store:read", "store:update", "store:member:invite",
    "product:create", "product:update", "product:delete",
    "order:read", "payout:read",
  ],
  manager: [
    "store:read", "store:update",
    "product:create", "product:update", "product:delete", "order:read",
  ],
  staff: ["store:read", "product:create", "product:update", "order:read"],
  delivery: [],
};

/**
 * Field -> required permission. Fields absent from this map are public
 * (e.g. Product.title, Store.name, Query.products).
 * "store" scope = permission must be held in the target store.
 */
export const FIELD_PERMISSIONS: Record<
  string,
  { permission: Permission; scope: "platform" | "store" | "self" }
> = {
  "Query.me": { permission: "profile:read", scope: "self" },
  "Query.myAddresses": { permission: "address:read", scope: "self" },
  "Query.myWishlist": { permission: "wishlist:read", scope: "self" },
  "Query.myStores": { permission: "store:read", scope: "platform" },
  "User.phone": { permission: "profile:read", scope: "self" },
  "User.addresses": { permission: "address:read", scope: "self" },
  "Store.commissionRateBps": { permission: "commission:update", scope: "platform" },
  "Store.members": { permission: "store:read", scope: "store" },
  "Mutation.updateProfile": { permission: "profile:update", scope: "self" },
  "Mutation.addAddress": { permission: "address:write", scope: "self" },
  "Mutation.addToWishlist": { permission: "wishlist:write", scope: "self" },
  "Mutation.removeFromWishlist": { permission: "wishlist:write", scope: "self" },
  "Mutation.createStore": { permission: "profile:read", scope: "platform" },
  "Mutation.inviteStoreMember": { permission: "store:member:invite", scope: "store" },
  "Mutation.setCommissionRate": { permission: "commission:update", scope: "platform" },
  "Mutation.createProduct": { permission: "product:create", scope: "store" },
  "Mutation.updateProduct": { permission: "product:update", scope: "store" },
  "Mutation.deleteProduct": { permission: "product:delete", scope: "store" },
};

export function forbidden(message = "Forbidden"): GraphQLError {
  return new GraphQLError(message, { extensions: { code: "FORBIDDEN" } });
}

export function hasPlatformPermission(auth: AuthContext, permission: Permission): boolean {
  if (auth.permissions.includes(permission)) return true;
  if (!auth.role) return false;
  return PLATFORM_ROLE_PERMISSIONS[auth.role].includes(permission);
}

/** Store-scope check: permission must be held in THIS store. */
export function hasStorePermission(
  auth: AuthContext,
  storeId: string,
  permission: Permission,
): boolean {
  const member = auth.storeMemberships.find((m) => m.storeId === storeId);
  if (!member) return false;
  return STORE_ROLE_PERMISSIONS[member.role].includes(permission);
}

/**
 * Enforce the FIELD_PERMISSIONS entry for `field` (e.g. "Mutation.createProduct").
 * `storeId` is required for store-scoped fields; `ownerUserId` for self fields
 * when acting on someone else's record. Throws FORBIDDEN on failure.
 */
export function requireFieldPermission(
  auth: AuthContext,
  field: string,
  opts: { storeId?: string; ownerUserId?: string } = {},
): void {
  const rule = FIELD_PERMISSIONS[field];
  if (!rule) return; // public field
  if (!auth.userId) throw forbidden("Authentication required");

  if (rule.scope === "platform") {
    // createStore is open to any signed-in user (seller onboarding);
    // its map entry uses profile:read which every role holds.
    if (!hasPlatformPermission(auth, rule.permission)) {
      throw forbidden(`Missing permission: ${rule.permission}`);
    }
    return;
  }
  if (rule.scope === "self") {
    if (opts.ownerUserId && opts.ownerUserId !== auth.userId &&
        !hasPlatformPermission(auth, "user:moderate")) {
      throw forbidden("Cannot access another user's data");
    }
    if (!hasPlatformPermission(auth, rule.permission)) {
      throw forbidden(`Missing permission: ${rule.permission}`);
    }
    return;
  }
  // store scope
  if (!opts.storeId) throw forbidden("Store scope required");
  if (!hasStorePermission(auth, opts.storeId, rule.permission)) {
    throw forbidden(
      `Missing permission '${rule.permission}' in this store`,
    );
  }
}
