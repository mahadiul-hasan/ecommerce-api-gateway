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
  // Phase 2 platform (cart / checkout / orders / payment / shipping)
  | "cart:read" | "cart:write" | "order:create" | "order:cancel"
  | "payment:read" | "payment:initiate" | "payment:confirm_collection"
  | "payment:manage_methods" // super-admin; method management is NOT
                             // exposed in GraphQL (see README)
  | "shipping:read" | "delivery:update_status" | "shipping:assign"
  | "shipping:manage_zones" | "delivery:read_own"
  // store-scoped
  | "store:read" | "store:update" | "store:member:invite"
  | "product:create" | "product:update" | "product:delete"
  | "order:read" | "order:update_status" | "payout:read";

const PLATFORM_ROLE_PERMISSIONS: Record<PlatformRole, readonly Permission[]> = {
  customer: [
    "profile:read", "profile:update", "address:read", "address:write",
    "wishlist:read", "wishlist:write",
    "cart:read", "cart:write", "order:create", "order:read", "order:cancel",
    "payment:read", "payment:initiate", "shipping:read",
  ],
  delivery_person: [
    "profile:read", "profile:update",
    "delivery:read_own", "shipping:read", "delivery:update_status",
    "payment:confirm_collection",
  ],
  support_agent: ["profile:read", "user:moderate", "order:read", "shipping:read"],
  finance: ["profile:read", "payment:read", "payment:confirm_collection"],
  platform_admin: [
    "profile:read", "user:moderate", "store:approve", "store:suspend",
    "order:read", "payment:read", "shipping:read", "shipping:assign",
    "shipping:manage_zones", "delivery:update_status",
  ],
  super_admin: [
    "profile:read", "profile:update", "address:read", "address:write",
    "wishlist:read", "wishlist:write", "store:approve", "store:suspend",
    "commission:update", "user:moderate",
    "cart:read", "cart:write", "order:create", "order:read", "order:cancel",
    "payment:read", "payment:initiate", "payment:confirm_collection",
    "payment:manage_methods",
    "shipping:read", "delivery:update_status", "shipping:assign",
    "shipping:manage_zones", "delivery:read_own",
  ],
};

const STORE_ROLE_PERMISSIONS: Record<StoreRole, readonly Permission[]> = {
  owner: [
    "store:read", "store:update", "store:member:invite",
    "product:create", "product:update", "product:delete",
    "order:read", "order:update_status", "payout:read",
    "shipping:read", "shipping:assign", "shipping:manage_zones",
    "delivery:update_status",
  ],
  manager: [
    "store:read", "store:update",
    "product:create", "product:update", "product:delete",
    "order:read", "order:update_status",
    "shipping:read", "shipping:assign", "shipping:manage_zones",
    "delivery:update_status",
  ],
  staff: [
    "store:read", "product:create", "product:update",
    "order:read", "order:update_status", "shipping:read", "shipping:assign",
  ],
  // Store delivery staff: own-assigned shipments only (resolver + service
  // enforce own-only; this bundle alone grants no store-wide access).
  delivery: ["shipping:read", "delivery:update_status"],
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
  // --- Phase 2: cart (own-data) ---
  "Query.myCart": { permission: "cart:read", scope: "self" },
  "Mutation.addToCart": { permission: "cart:write", scope: "self" },
  "Mutation.updateCartItem": { permission: "cart:write", scope: "self" },
  "Mutation.removeCartItem": { permission: "cart:write", scope: "self" },
  "Mutation.mergeGuestCart": { permission: "cart:write", scope: "self" },
  // --- Phase 2: checkout + orders (customer own-data; seller store-scoped).
  // Query.order / Mutation.cancelOrder also allow the order's store members;
  // the resolver checks that path after loading the order. ---
  "Mutation.checkout": { permission: "order:create", scope: "self" },
  "Mutation.checkoutMultiStore": { permission: "order:create", scope: "self" },
  "Query.myOrders": { permission: "order:read", scope: "self" },
  "Query.order": { permission: "order:read", scope: "self" },
  "Query.storeOrders": { permission: "order:read", scope: "store" },
  "Mutation.updateOrderStatus": { permission: "order:update_status", scope: "store" },
  "Mutation.cancelOrder": { permission: "order:cancel", scope: "self" },
  // --- Phase 2: payment (method management stays out of GraphQL) ---
  "Query.paymentMethods": { permission: "payment:read", scope: "platform" },
  "Mutation.initiatePayment": { permission: "payment:initiate", scope: "self" },
  "Mutation.confirmCodCollection": { permission: "payment:confirm_collection", scope: "platform" },
  // --- Phase 2: shipments (customer own; delivery own-assigned only).
  // Query.shipment / Mutation.updateShipmentStatus also allow the assigned
  // delivery person and the shipment's store members; resolver-checked. ---
  "Query.myShipments": { permission: "shipping:read", scope: "self" },
  "Query.shipment": { permission: "shipping:read", scope: "self" },
  "Query.myDeliveries": { permission: "delivery:read_own", scope: "self" },
  "Mutation.updateShipmentStatus": { permission: "delivery:update_status", scope: "platform" },
  "Shipment.customerPhone": { permission: "shipping:read", scope: "self" },
};

/**
 * Query/Mutation fields that are intentionally public (no permission
 * entry). Every other Query/Mutation field MUST have a FIELD_PERMISSIONS
 * entry - enforced by src/auth/permissions.test.ts.
 */
export const PUBLIC_FIELDS: ReadonlySet<string> = new Set([
  "Query.store",
  "Query.stores",
  "Query.product",
  "Query.products",
  "Query.searchProducts",
  "Query.categories",
  "Query.brands",
  "Mutation.register",
  "Mutation.login",
  "Mutation.refreshToken",
  "Mutation.logout",
]);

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
  // Permissions reported by store-service CheckStoreAccess win over the
  // role bundle (the service is the source of truth for membership).
  if (member.permissions) return member.permissions.includes(permission);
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
