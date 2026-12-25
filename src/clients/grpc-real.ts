// Real gRPC clients built from the vendored .proto contracts
// (../../contracts/, copied from master/contracts/ — master is the source
// of truth, see contracts/README.md). No code generation: contracts are
// loaded at runtime with @grpc/proto-loader + @grpc/grpc-js.
//
// Every raw client method takes a trailing CallContext (verified JWT
// identity). src/clients/index.ts binds it per request; resolvers never
// pass it explicitly. Identity is forwarded as gRPC metadata:
// x-user-id, x-permissions, x-store-ids, x-roles (comma-separated).
// Every call carries a deadline (GRPC_DEADLINE_MS, default 5000).
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { GraphQLError } from "graphql";
import jwt from "jsonwebtoken";
import type { StoreRole } from "../auth/jwt.js";
import type {
  AddressDTO, AuthClient, BrandDTO, CallContext, CartClient, CartDTO,
  CartItemDTO, CartItemInputDTO, CategoryDTO, InventoryClient,
  NotificationClient, OrderClient, OrderDTO, PaymentClient, PaymentDTO,
  PaymentMethodDTO, ProductClient, ProductDTO, ShipmentDTO, ShippingClient,
  StockDTO, StoreAccessResult, StoreClient, StoreDTO, StoreMemberDTO,
  UserClient, UserDTO,
} from "./grpc-clients.js";

/** Raw client: same methods as the DTO interface, plus trailing CallContext. */
export type WithCall<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: [...A, CallContext]) => R
    : T[K];
};

export interface RealPeer<T> {
  client: WithCall<T>;
  close(): void;
}

// ---------------------------------------------------------------------------
// Contract loading (shared with the fake-server tests)
// ---------------------------------------------------------------------------

export const CONTRACTS_DIR = fileURLToPath(new URL("../../contracts/", import.meta.url));

type ProtoPackage = Record<string, grpc.ServiceClientConstructor>;

let cachedPackage: ProtoPackage | null = null;

export function loadContracts(): ProtoPackage {
  if (cachedPackage) return cachedPackage;
  const files = readdirSync(CONTRACTS_DIR).filter((f) => f.endsWith(".proto")).sort();
  const definition = protoLoader.loadSync(files, {
    keepCase: false,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
    includeDirs: [CONTRACTS_DIR],
  });
  const loaded = grpc.loadPackageDefinition(definition) as unknown as {
    platform: { v1: ProtoPackage };
  };
  cachedPackage = loaded.platform.v1;
  return cachedPackage;
}

// ---------------------------------------------------------------------------
// Error mapping: gRPC status -> GraphQL error with a safe message.
// Peer down / deadline -> UNAVAILABLE "service temporarily unavailable";
// the gateway itself never crashes on a peer failure.
// ---------------------------------------------------------------------------

function gqlError(code: string, message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}

/** Peer-supplied detail, only for client-error statuses, length-capped. */
function safeDetail(err: grpc.ServiceError, fallback: string): string {
  const detail = (err.details ?? "").trim();
  if (!detail || detail.length > 200 || /[\r\n]/.test(detail)) return fallback;
  return detail;
}

export function mapGrpcError(err: unknown): GraphQLError {
  if (err instanceof GraphQLError) return err;
  const serviceError = err as Partial<grpc.ServiceError>;
  switch (serviceError.code) {
    case grpc.status.NOT_FOUND:
      return gqlError("NOT_FOUND", safeDetail(serviceError as grpc.ServiceError, "Not found"));
    case grpc.status.PERMISSION_DENIED:
      return gqlError("FORBIDDEN", safeDetail(serviceError as grpc.ServiceError, "Forbidden"));
    case grpc.status.UNAUTHENTICATED:
      return gqlError("FORBIDDEN", safeDetail(serviceError as grpc.ServiceError, "Authentication failed"));
    case grpc.status.INVALID_ARGUMENT:
    case grpc.status.FAILED_PRECONDITION:
    case grpc.status.ALREADY_EXISTS:
    case grpc.status.OUT_OF_RANGE:
      return gqlError("BAD_USER_INPUT", safeDetail(serviceError as grpc.ServiceError, "Invalid input"));
    case grpc.status.UNAVAILABLE:
    case grpc.status.DEADLINE_EXCEEDED:
      return gqlError("UNAVAILABLE", "service temporarily unavailable");
    default:
      return gqlError("INTERNAL", "Internal error");
  }
}

function isNotFound(err: unknown): boolean {
  return (err as Partial<grpc.ServiceError>)?.code === grpc.status.NOT_FOUND;
}

/** NOT_FOUND -> null (single-entity reads); every other error propagates. */
async function orNull<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Peer plumbing
// ---------------------------------------------------------------------------

type ProtoMessage = Record<string, unknown>;

class Peer {
  private readonly client: grpc.Client;

  constructor(
    serviceName: string,
    address: string,
    private readonly deadlineMs: number,
  ) {
    const ctor = loadContracts()[serviceName];
    if (!ctor) throw new Error(`Unknown gRPC service in contracts: ${serviceName}`);
    // Private-network service-to-service traffic; TLS termination is a
    // deployment concern (mesh / reverse proxy), see README.
    this.client = new ctor(address, grpc.credentials.createInsecure());
  }

  call<T = ProtoMessage>(method: string, request: ProtoMessage, ctx: CallContext): Promise<T> {
    const metadata = new grpc.Metadata();
    const { auth } = ctx;
    if (auth.userId) metadata.set("x-user-id", auth.userId);
    if (auth.permissions.length > 0) {
      metadata.set("x-permissions", auth.permissions.join(","));
    }
    if (auth.storeMemberships.length > 0) {
      metadata.set("x-store-ids", auth.storeMemberships.map((m) => m.storeId).join(","));
    }
    const roles: string[] = [
      ...(auth.role ? [auth.role] : []),
      ...auth.storeMemberships.map((m) => m.role),
    ];
    if (roles.length > 0) metadata.set("x-roles", roles.join(","));

    const fn = (this.client as unknown as Record<string, Function>)[method];
    return new Promise<T>((resolve, reject) => {
      fn.call(
        this.client,
        request,
        metadata,
        { deadline: Date.now() + this.deadlineMs },
        (err: grpc.ServiceError | null, response: T) => {
          if (err) reject(mapGrpcError(err));
          else resolve(response);
        },
      );
    });
  }

  close(): void {
    this.client.close();
  }
}

// ---------------------------------------------------------------------------
// Proto <-> DTO mapping helpers (longs/enums arrive as strings)
// ---------------------------------------------------------------------------

function num(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function moneyMinor(money: unknown): number {
  return num((money as ProtoMessage | null)?.amountMinor);
}

function moneyCurrency(money: unknown, fallback = "BDT"): string {
  return str((money as ProtoMessage | null)?.currency) || fallback;
}

function toMoney(amountMinor: number, currency = "BDT"): ProtoMessage {
  return { amountMinor: String(Math.trunc(amountMinor)), currency };
}

function unixToIso(value: unknown): string {
  const seconds = num(value);
  return seconds > 0 ? new Date(seconds * 1000).toISOString() : new Date(0).toISOString();
}

/** GraphQL limit/offset -> proto 1-based page/pageSize. */
function pagination(limit: number, offset: number): ProtoMessage {
  const pageSize = Math.max(1, limit);
  return { page: Math.floor(Math.max(0, offset) / pageSize) + 1, pageSize };
}

/** "PRODUCT_STATUS_ACTIVE" -> "active"; "ORDER_STATUS_PENDING" -> "pending". */
function enumToStatus(value: unknown, prefix: string): string {
  const raw = str(value);
  return raw.startsWith(prefix) ? raw.slice(prefix.length).toLowerCase() : raw.toLowerCase();
}

const ROLE_FROM_PROTO: Record<string, string> = {
  ROLE_CUSTOMER: "customer",
  ROLE_SELLER: "seller",
  ROLE_STORE_STAFF: "store_staff",
  ROLE_ADMIN: "platform_admin",
  ROLE_SUPER_ADMIN: "super_admin",
};

function mapUser(proto: ProtoMessage): UserDTO {
  return {
    id: str(proto.userId),
    displayName: str(proto.fullName),
    phone: str(proto.phone) || null,
    avatarUrl: str(proto.avatarUrl) || null,
    role: ROLE_FROM_PROTO[str(proto.role)] ?? "customer",
  };
}

function mapAddress(proto: ProtoMessage): AddressDTO {
  // user.proto: division/district/area/streetAddress.
  // GraphQL DTO: city/district/line2/line1 (lossy but stable, see README).
  return {
    id: str(proto.addressId),
    label: str(proto.label),
    recipientName: str(proto.recipientName),
    phone: str(proto.phone),
    line1: str(proto.streetAddress),
    line2: str(proto.area) || null,
    city: str(proto.division),
    district: str(proto.district),
    postalCode: str(proto.postalCode) || null,
    isDefault: Boolean(proto.isDefault),
  };
}

function mapStore(proto: ProtoMessage): StoreDTO {
  return {
    id: str(proto.storeId),
    slug: str(proto.slug),
    name: str(proto.name),
    description: str(proto.description) || null,
    logoUrl: str(proto.logoUrl) || null,
    status: enumToStatus(proto.status, "STORE_STATUS_") || "pending",
    commissionRateBps: num(proto.commissionBasisPoints),
    rating: null, // store.proto has no rating field yet
  };
}

function mapProduct(proto: ProtoMessage): ProductDTO {
  const variants = (proto.variants as ProtoMessage[] | undefined) ?? [];
  return {
    id: str(proto.productId),
    storeId: str(proto.storeId),
    categoryId: str(proto.categoryId),
    brandId: null, // product.proto carries brand as free text, not an ID
    brandName: str(proto.brand) || null,
    slug: str(proto.slug),
    title: str(proto.name),
    description: str(proto.description),
    status: enumToStatus(proto.status, "PRODUCT_STATUS_") || "draft",
    priceMinor: moneyMinor(proto.price),
    compareAtPriceMinor: proto.compareAtPrice ? moneyMinor(proto.compareAtPrice) : null,
    currency: moneyCurrency(proto.price),
    variants: variants.map((v) => ({
      id: str(v.variantId),
      sku: str(v.sku),
      attributes: JSON.stringify((v.options as Record<string, string>) ?? {}),
      priceMinor: v.price ? moneyMinor(v.price) : null,
      isActive: true, // product.proto variants have no active flag yet
    })),
  };
}

function mapCategory(proto: ProtoMessage): CategoryDTO {
  return {
    id: str(proto.categoryId),
    parentId: str(proto.parentCategoryId) || null,
    slug: str(proto.slug),
    name: str(proto.name),
  };
}

const ORDER_PAYMENT_FROM_PROTO: Record<string, string> = {
  ORDER_PAYMENT_STATUS_UNPAID: "pending",
  ORDER_PAYMENT_STATUS_PENDING: "pending",
  ORDER_PAYMENT_STATUS_AWAITING_COLLECTION: "pending_collection",
  ORDER_PAYMENT_STATUS_PAID: "paid",
  ORDER_PAYMENT_STATUS_FAILED: "failed",
  ORDER_PAYMENT_STATUS_REFUNDED: "refunded",
};

function mapOrder(proto: ProtoMessage): OrderDTO {
  const orderId = str(proto.orderId);
  const items = ((proto.items as ProtoMessage[] | undefined) ?? []).map((item) => ({
    // order.proto items have no item_id; synthesize a stable one.
    id: `${orderId}:${str(item.productId)}:${str(item.variantId)}`,
    productId: str(item.productId),
    variantId: str(item.variantId) || null,
    title: str(item.nameSnapshot),
    quantity: num(item.quantity),
    unitPriceMinor: moneyMinor(item.unitPrice),
    lineTotalMinor: moneyMinor(item.lineTotal),
  }));
  const address = (proto.deliveryAddress as ProtoMessage | null) ?? {};
  return {
    id: orderId,
    customerId: str(proto.customerUserId),
    storeId: str(proto.storeId),
    addressId: str(address.addressId),
    status: enumToStatus(proto.status, "ORDER_STATUS_") || "pending",
    items,
    subtotalMinor: moneyMinor(proto.subtotal),
    shippingChargeMinor: moneyMinor(proto.deliveryCharge),
    totalMinor: moneyMinor(proto.grandTotal),
    currency: moneyCurrency(proto.grandTotal),
    paymentMethodCode: str(proto.paymentMethodCode),
    paymentStatus: ORDER_PAYMENT_FROM_PROTO[str(proto.paymentStatus)] ?? "pending",
    createdAt: unixToIso(proto.placedAt),
  };
}

const SHIPMENT_FROM_PROTO: Record<string, string> = {
  SHIPMENT_STATUS_PENDING: "created",
  SHIPMENT_STATUS_ASSIGNED: "assigned",
  SHIPMENT_STATUS_PICKED_UP: "picked_up",
  SHIPMENT_STATUS_IN_TRANSIT: "in_transit",
  SHIPMENT_STATUS_OUT_FOR_DELIVERY: "out_for_delivery",
  SHIPMENT_STATUS_DELIVERED: "delivered",
  SHIPMENT_STATUS_FAILED_ATTEMPT: "failed",
  SHIPMENT_STATUS_RETURNED: "returned",
  SHIPMENT_STATUS_CANCELLED: "cancelled",
};

const SHIPMENT_TO_PROTO: Record<string, string> = {
  created: "SHIPMENT_STATUS_PENDING",
  assigned: "SHIPMENT_STATUS_ASSIGNED",
  picked_up: "SHIPMENT_STATUS_PICKED_UP",
  in_transit: "SHIPMENT_STATUS_IN_TRANSIT",
  out_for_delivery: "SHIPMENT_STATUS_OUT_FOR_DELIVERY",
  delivered: "SHIPMENT_STATUS_DELIVERED",
  failed: "SHIPMENT_STATUS_FAILED_ATTEMPT",
  returned: "SHIPMENT_STATUS_RETURNED",
  cancelled: "SHIPMENT_STATUS_CANCELLED",
};

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

function mapAuthResponse(proto: ProtoMessage): {
  accessToken: string; refreshToken: string; user: UserDTO;
} {
  const tokens = (proto.tokens as ProtoMessage | null) ?? {};
  const user = (proto.user as ProtoMessage | null) ?? {};
  return {
    accessToken: str(tokens.accessToken),
    refreshToken: str(tokens.refreshToken),
    user: mapUser(user),
  };
}

export function createRealAuth(address: string, deadlineMs: number): RealPeer<AuthClient> {
  const peer = new Peer("AuthService", address, deadlineMs);
  return {
    close: () => peer.close(),
    client: {
      login: async (email, password, ctx) =>
        mapAuthResponse(await peer.call("login", {
          email,
          password,
          ipAddress: ctx.ip ?? "",
          userAgent: ctx.userAgent ?? "",
        }, ctx)),
      register: async (email, password, displayName, ctx) =>
        mapAuthResponse(await peer.call("register", {
          email,
          password,
          fullName: displayName,
          requestedRole: "ROLE_CUSTOMER",
        }, ctx)),
      refresh: async (refreshToken, ctx) => {
        const tokens = await peer.call("refresh", { refreshToken }, ctx);
        const accessToken = str(tokens.accessToken);
        // Refresh returns only a TokenPair; resolve the user for AuthPayload
        // via ValidateToken, falling back to the (already peer-issued)
        // access token's claims if that call fails.
        let user: UserDTO | null = null;
        try {
          const validated = await peer.call("validateToken", { accessToken }, ctx);
          if (validated.valid && validated.user) {
            user = mapUser(validated.user as ProtoMessage);
          }
        } catch {
          user = null;
        }
        if (!user) {
          const claims = jwt.decode(accessToken) as
            | { sub?: string; role?: string; name?: string }
            | null;
          user = {
            id: claims?.sub ?? "",
            displayName: claims?.name ?? "",
            phone: null,
            avatarUrl: null,
            role: claims?.role ?? "customer",
          };
        }
        return { accessToken, refreshToken: str(tokens.refreshToken), user };
      },
      logout: async (refreshToken, ctx) => {
        await peer.call("logout", { refreshToken }, ctx);
        return true;
      },
    },
  };
}

// ---------------------------------------------------------------------------
// User
// ---------------------------------------------------------------------------

export function createRealUsers(address: string, deadlineMs: number): RealPeer<UserClient> {
  const peer = new Peer("UserService", address, deadlineMs);
  const getUser = async (userId: string, ctx: CallContext): Promise<UserDTO | null> =>
    orNull(peer.call("getUser", { userId }, ctx).then(mapUser));
  return {
    close: () => peer.close(),
    client: {
      getUser,
      // No batch RPC in user.proto; DataLoader still collapses a GraphQL
      // request into one getUsers call, fanned out in parallel here.
      getUsers: (userIds, ctx) => Promise.all(userIds.map((id) => getUser(id, ctx))),
      updateProfile: async (userId, patch, ctx) =>
        mapUser(await peer.call("updateProfile", {
          userId,
          fullName: patch.displayName ?? "",
          phone: patch.phone ?? "",
          avatarUrl: "",
        }, ctx)),
      listAddresses: async (userId, ctx) => {
        const res = await peer.call("listAddresses", { userId }, ctx);
        return ((res.addresses as ProtoMessage[]) ?? []).map(mapAddress);
      },
      addAddress: async (userId, input, ctx) =>
        mapAddress(await peer.call("createAddress", {
          userId,
          address: {
            label: input.label,
            recipientName: input.recipientName,
            phone: input.phone,
            division: input.city,
            district: input.district,
            area: input.line2 ?? "",
            streetAddress: input.line1,
            postalCode: input.postalCode ?? "",
            isDefault: input.isDefault,
          },
        }, ctx)),
      listWishlistProductIds: async (userId, limit, offset, ctx) => {
        const res = await peer.call("listWishlist", {
          userId,
          pagination: pagination(limit, offset),
        }, ctx);
        return ((res.productIds as string[]) ?? []).map(String);
      },
      addToWishlist: async (userId, productId, ctx) => {
        await peer.call("addToWishlist", { userId, productId }, ctx);
      },
      removeFromWishlist: async (userId, productId, ctx) => {
        await peer.call("removeFromWishlist", { userId, productId }, ctx);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Store (+ CheckStoreAccess for store-scope verification)
// ---------------------------------------------------------------------------

// Permission bundles granted when inviting a member with a GraphQL role
// string; mirrors STORE_ROLE_PERMISSIONS in src/auth/permissions.ts.
const INVITE_PERMISSIONS: Record<string, string[]> = {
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
  delivery: ["shipping:read", "delivery:update_status"],
};

function mapStoreMember(proto: ProtoMessage): StoreMemberDTO {
  return {
    userId: str(proto.userId),
    role: str(proto.role) === "ROLE_SELLER" ? "owner" : "staff",
    permissions: ((proto.permissions as string[]) ?? []).map(String),
  };
}

export interface RealStorePeer extends RealPeer<StoreClient> {
  checkStoreAccess(
    storeId: string,
    permission: string,
    ctx: CallContext,
  ): Promise<StoreAccessResult>;
}

export function createRealStores(address: string, deadlineMs: number): RealStorePeer {
  const peer = new Peer("StoreService", address, deadlineMs);
  const getStore = async (storeId: string, ctx: CallContext): Promise<StoreDTO | null> =>
    orNull(peer.call("getStore", { storeId }, ctx).then(mapStore));
  return {
    close: () => peer.close(),
    checkStoreAccess: async (storeId, permission, ctx) => {
      const res = await peer.call("checkStoreAccess", {
        storeId,
        userId: ctx.auth.userId ?? "",
        permission,
      }, ctx);
      const member = res.member as ProtoMessage | null;
      return {
        allowed: Boolean(res.allowed),
        role: member
          ? ((str(member.role) === "ROLE_SELLER" ? "owner" : "staff") as StoreRole)
          : null,
        permissions: member
          ? ((member.permissions as string[]) ?? []).map(String)
          : [],
      };
    },
    client: {
      getStore,
      getStores: (storeIds, ctx) => Promise.all(storeIds.map((id) => getStore(id, ctx))),
      listStores: async (limit, offset, ctx) => {
        const res = await peer.call("listStores", {
          pagination: pagination(limit, offset),
          status: "STORE_STATUS_ACTIVE",
        }, ctx);
        return ((res.stores as ProtoMessage[]) ?? []).map(mapStore);
      },
      // store.proto filters by owner only; stores the user merely belongs
      // to as staff are not returned (contract gap, see README).
      listStoresForUser: async (userId, ctx) => {
        const res = await peer.call("listStores", {
          pagination: pagination(50, 0),
          ownerUserId: userId,
        }, ctx);
        return ((res.stores as ProtoMessage[]) ?? []).map(mapStore);
      },
      createStore: async (ownerUserId, input, ctx) =>
        mapStore(await peer.call("createStore", {
          ownerUserId,
          name: input.name,
          slug: input.slug,
          description: input.description ?? "",
        }, ctx)),
      inviteMember: async (storeId, userId, role, invitedBy, ctx) => {
        const permissions = INVITE_PERMISSIONS[role];
        if (!permissions) {
          throw gqlError("BAD_USER_INPUT", `Unknown store role: ${role}`);
        }
        await peer.call("addStoreMember", {
          storeId,
          actorUserId: invitedBy,
          userId,
          permissions,
        }, ctx);
      },
      // store.proto has no commission RPC (UpdateStore carries no
      // commission field); fail loudly instead of faking success.
      setCommissionRate: async () => {
        throw gqlError(
          "UNAVAILABLE",
          "setCommissionRate is not available: store contract has no commission RPC yet",
        );
      },
      listMembers: async (storeId, ctx) => {
        const res = await peer.call("listStoreMembers", { storeId }, ctx);
        return ((res.members as ProtoMessage[]) ?? []).map(mapStoreMember);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Product
// ---------------------------------------------------------------------------

export function createRealProducts(address: string, deadlineMs: number): RealPeer<ProductClient> {
  const peer = new Peer("ProductService", address, deadlineMs);
  const getProduct = async (productId: string, ctx: CallContext): Promise<ProductDTO | null> =>
    orNull(peer.call("getProduct", { productId }, ctx).then(mapProduct));
  const list = async (request: ProtoMessage, ctx: CallContext): Promise<ProductDTO[]> => {
    const res = await peer.call("listProducts", request, ctx);
    return ((res.products as ProtoMessage[]) ?? []).map(mapProduct);
  };
  return {
    close: () => peer.close(),
    client: {
      getProduct,
      getProducts: (productIds, ctx) =>
        Promise.all(productIds.map((id) => getProduct(id, ctx))),
      listProducts: ({ categoryId, storeId, limit, offset }, ctx) =>
        list({
          pagination: pagination(limit, offset),
          storeId: storeId ?? "",
          categoryId: categoryId ?? "",
          status: "PRODUCT_STATUS_ACTIVE",
        }, ctx),
      searchProducts: (query, limit, offset, ctx) =>
        list({
          pagination: pagination(limit, offset),
          search: query,
          status: "PRODUCT_STATUS_ACTIVE",
        }, ctx),
      listCategories: async (ctx) => {
        const res = await peer.call("listCategories", { onlyActive: true }, ctx);
        return ((res.categories as ProtoMessage[]) ?? []).map(mapCategory);
      },
      // product.proto has no brand registry (brand is free text on the
      // product), so there is nothing to list; Product.brand resolves from
      // the product's brandName instead.
      listBrands: async (): Promise<BrandDTO[]> => [],
      createProduct: async (input, ctx) =>
        mapProduct(await peer.call("createProduct", {
          actorUserId: ctx.auth.userId ?? "",
          storeId: input.storeId,
          categoryId: input.categoryId,
          brand: input.brandName ?? input.brandId ?? "",
          name: input.title,
          slug: input.slug,
          description: input.description,
          price: toMoney(input.priceMinor, input.currency),
          ...(input.compareAtPriceMinor != null
            ? { compareAtPrice: toMoney(input.compareAtPriceMinor, input.currency) }
            : {}),
        }, ctx)),
      updateProduct: async (productId, patch, ctx) =>
        mapProduct(await peer.call("updateProduct", {
          actorUserId: ctx.auth.userId ?? "",
          productId,
          ...(patch.categoryId ? { categoryId: patch.categoryId } : {}),
          ...(patch.brandName ? { brand: patch.brandName } : {}),
          ...(patch.title ? { name: patch.title } : {}),
          ...(patch.description ? { description: patch.description } : {}),
          ...(patch.status
            ? { status: `PRODUCT_STATUS_${patch.status.toUpperCase()}` }
            : {}),
          ...(patch.priceMinor != null
            ? { price: toMoney(patch.priceMinor, patch.currency ?? "BDT") }
            : {}),
          ...(patch.compareAtPriceMinor != null
            ? { compareAtPrice: toMoney(patch.compareAtPriceMinor, patch.currency ?? "BDT") }
            : {}),
        }, ctx)),
      deleteProduct: async (productId, ctx) => {
        try {
          await peer.call("deleteProduct", {
            actorUserId: ctx.auth.userId ?? "",
            productId,
          }, ctx);
          return true;
        } catch (err) {
          if ((err as GraphQLError).extensions?.code === "NOT_FOUND") return false;
          throw err;
        }
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Cart. cart.proto deliberately carries no prices: display prices are joined
// here from product-service (live server-side price, variant override wins).
// The client only ever sends product IDs + quantities.
// ---------------------------------------------------------------------------

export type ProductLookup = (
  productIds: readonly string[],
  ctx: CallContext,
) => Promise<Array<ProductDTO | null>>;

export function createRealCart(
  address: string,
  deadlineMs: number,
  lookupProducts: ProductLookup,
): RealPeer<CartClient> {
  const peer = new Peer("CartService", address, deadlineMs);

  const priceCart = async (proto: ProtoMessage, ctx: CallContext): Promise<CartDTO> => {
    const groups = (proto.groups as ProtoMessage[] | undefined) ?? [];
    const rawItems = groups.flatMap(
      (g) => (g.items as ProtoMessage[] | undefined) ?? [],
    );
    const productIds = [...new Set(rawItems.map((i) => str(i.productId)))];
    const products = productIds.length > 0
      ? await lookupProducts(productIds, ctx)
      : [];
    const byId = new Map(products.filter(Boolean).map((p) => [p!.id, p!]));
    let currency = "BDT";
    const items: CartItemDTO[] = rawItems.map((item) => {
      const product = byId.get(str(item.productId));
      const variantId = str(item.variantId) || null;
      const variant = variantId
        ? product?.variants?.find((v) => v.id === variantId)
        : undefined;
      if (product) currency = product.currency;
      return {
        id: str(item.itemId),
        productId: str(item.productId),
        variantId,
        quantity: num(item.quantity),
        // Deleted/unavailable product: price unknown, shown as 0 rather
        // than inventing one; checkout re-reads prices server-side anyway.
        unitPriceMinor: variant?.priceMinor ?? product?.priceMinor ?? 0,
        currency: product?.currency ?? currency,
      };
    });
    return {
      id: str(proto.cartId),
      userId: str(proto.userId),
      items,
      subtotalMinor: items.reduce((sum, i) => sum + i.unitPriceMinor * i.quantity, 0),
      currency,
    };
  };

  const owner = (userId: string): ProtoMessage => ({ owner: { userId } });

  return {
    close: () => peer.close(),
    client: {
      getCart: async (userId, ctx) =>
        priceCart(await peer.call("getCart", owner(userId), ctx), ctx),
      addItem: async (userId, item, ctx) =>
        priceCart(await peer.call("addItem", {
          ...owner(userId),
          productId: item.productId,
          variantId: item.variantId ?? "",
          quantity: item.quantity,
        }, ctx), ctx),
      updateItem: async (userId, itemId, quantity, ctx) =>
        priceCart(await peer.call("updateItemQuantity", {
          ...owner(userId),
          itemId,
          quantity,
        }, ctx), ctx),
      removeItem: async (userId, itemId, ctx) =>
        priceCart(await peer.call("removeItem", { ...owner(userId), itemId }, ctx), ctx),
      // GraphQL mergeGuestCart receives the client-side guest items
      // (IDs + quantities), not a guest token, so merge = sequential adds.
      mergeGuestCart: async (userId, items, ctx) => {
        let cart: CartDTO | null = null;
        for (const item of items) {
          cart = await priceCart(await peer.call("addItem", {
            ...owner(userId),
            productId: item.productId,
            variantId: item.variantId ?? "",
            quantity: item.quantity,
          }, ctx), ctx);
        }
        return cart ?? priceCart(await peer.call("getCart", owner(userId), ctx), ctx);
      },
      clearCart: async (userId, ctx) => {
        await peer.call("clearCart", owner(userId), ctx);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Order / checkout. Multi-store checkout splits into one order per store in
// order-service; checkoutOrders returns all of them. Items are IDs +
// quantities only and the idempotency key is passed through untouched.
// ---------------------------------------------------------------------------

export interface CartSnapshot {
  /** Set only when cart-service is real, so order-service can consume it. */
  cartId: string | null;
  items: CartItemInputDTO[];
}

export type CartSnapshotLookup = (
  userId: string,
  ctx: CallContext,
) => Promise<CartSnapshot>;

export function createRealOrders(
  address: string,
  deadlineMs: number,
  cartSnapshot: CartSnapshotLookup,
): RealPeer<OrderClient> {
  const peer = new Peer("OrderService", address, deadlineMs);
  const getOrder = async (orderId: string, ctx: CallContext): Promise<OrderDTO | null> =>
    orNull(peer.call("getOrder", {
      actorUserId: ctx.auth.userId ?? "",
      orderId,
      storeId: "",
    }, ctx).then(mapOrder));

  const checkoutOrders: WithCall<OrderClient>["checkoutOrders"] = async (userId, input, ctx) => {
    const request: ProtoMessage = {
      customerUserId: userId,
      addressId: input.addressId,
      paymentMethodCode: input.paymentMethodCode,
      idempotencyKey: input.idempotencyKey,
    };
    if (input.items && input.items.length > 0) {
      request.items = input.items.map((i) => ({
        productId: i.productId,
        variantId: i.variantId ?? "",
        quantity: i.quantity,
      }));
    } else {
      // Checkout from the signed-in cart: hand order-service the cart_id
      // when cart-service is real (it consumes/clears the cart); otherwise
      // forward the stub cart's IDs + quantities as direct items.
      const snapshot = await cartSnapshot(userId, ctx);
      if (snapshot.cartId) {
        request.cartId = snapshot.cartId;
      } else if (snapshot.items.length > 0) {
        request.items = snapshot.items.map((i) => ({
          productId: i.productId,
          variantId: i.variantId ?? "",
          quantity: i.quantity,
        }));
      } else {
        throw gqlError("BAD_USER_INPUT", "Cannot checkout an empty cart");
      }
    }
    const res = await peer.call("checkout", request, ctx);
    return {
      checkoutId: str(res.checkoutId),
      orders: ((res.orders as ProtoMessage[]) ?? []).map(mapOrder),
    };
  };

  return {
    close: () => peer.close(),
    client: {
      checkoutOrders,
      checkout: async (userId, input, ctx) => {
        const result = await checkoutOrders(userId, input, ctx);
        const first = result.orders[0];
        if (!first) throw gqlError("INTERNAL", "Checkout returned no orders");
        return first;
      },
      getOrder,
      getOrders: (orderIds, ctx) => Promise.all(orderIds.map((id) => getOrder(id, ctx))),
      listMyOrders: async (userId, limit, offset, ctx) => {
        const res = await peer.call("listCustomerOrders", {
          pagination: pagination(limit, offset),
          customerUserId: userId,
        }, ctx);
        return ((res.orders as ProtoMessage[]) ?? []).map(mapOrder);
      },
      listStoreOrders: async (storeId, limit, offset, ctx) => {
        const res = await peer.call("listStoreOrders", {
          pagination: pagination(limit, offset),
          actorUserId: ctx.auth.userId ?? "",
          storeId,
        }, ctx);
        return ((res.orders as ProtoMessage[]) ?? []).map(mapOrder);
      },
      updateOrderStatus: async (orderId, status, storeId, ctx) =>
        mapOrder(await peer.call("updateOrderStatus", {
          actorUserId: ctx.auth.userId ?? "",
          orderId,
          storeId: storeId ?? "",
          newStatus: `ORDER_STATUS_${status.toUpperCase()}`,
        }, ctx)),
      cancelOrder: async (orderId, storeId, ctx) =>
        mapOrder(await peer.call("cancelOrder", {
          actorUserId: ctx.auth.userId ?? "",
          orderId,
          storeId: storeId ?? "",
          reason: "Cancelled via gateway",
        }, ctx)),
    },
  };
}

// ---------------------------------------------------------------------------
// Payment. Amounts are always server-side (order total); no amount is ever
// sent by the gateway on behalf of a client.
// ---------------------------------------------------------------------------

const PAYMENT_FROM_PROTO: Record<string, string> = {
  PAYMENT_STATUS_PENDING: "pending",
  PAYMENT_STATUS_AWAITING_COLLECTION: "pending_collection",
  PAYMENT_STATUS_PAID: "paid",
  PAYMENT_STATUS_FAILED: "failed",
  PAYMENT_STATUS_CANCELLED: "cancelled",
  PAYMENT_STATUS_PARTIALLY_REFUNDED: "partially_refunded",
  PAYMENT_STATUS_REFUNDED: "refunded",
};

function mapPayment(proto: ProtoMessage): PaymentDTO {
  return {
    id: str(proto.paymentId),
    orderId: str(proto.orderId),
    methodCode: str(proto.methodCode),
    status: PAYMENT_FROM_PROTO[str(proto.status)] ?? "pending",
    amountMinor: moneyMinor(proto.amount),
    currency: moneyCurrency(proto.amount),
  };
}

export function createRealPayments(address: string, deadlineMs: number): RealPeer<PaymentClient> {
  const peer = new Peer("PaymentService", address, deadlineMs);
  return {
    close: () => peer.close(),
    client: {
      listMethods: async (ctx) => {
        const res = await peer.call("listEnabledMethods", {}, ctx);
        return ((res.methods as ProtoMessage[]) ?? []).map((m): PaymentMethodDTO => ({
          code: str(m.code),
          displayName: str(m.displayName),
          kind: str(m.adapter) === "cod" || str(m.code) === "cod" ? "cod" : "online",
          isEnabled: true, // ListEnabledMethods returns enabled methods only
        }));
      },
      initiate: async (userId, orderId, methodCode, idempotencyKey, ctx) => {
        const res = await peer.call("initiatePayment", {
          customerUserId: userId,
          orderId,
          methodCode,
          idempotencyKey,
        }, ctx);
        return mapPayment((res.payment as ProtoMessage) ?? {});
      },
      // payment.proto identifies the payment by payment_id/order_id, not by
      // shipment; the resolver passes the shipment's orderId through.
      confirmCodCollection: async (_shipmentId, actorId, orderId, ctx) => {
        if (!orderId) {
          throw gqlError(
            "BAD_USER_INPUT",
            "confirmCodCollection needs the shipment's order to identify the payment",
          );
        }
        return mapPayment(await peer.call("confirmCashCollected", {
          actorUserId: actorId,
          orderId,
        }, ctx));
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Shipping. shipment.proto has no COD-amount field and no customer shipment
// list RPC; codAmountMinor is joined from the order total when possible.
// ---------------------------------------------------------------------------

export type OrderLookup = (
  orderIds: readonly string[],
  ctx: CallContext,
) => Promise<Array<OrderDTO | null>>;

export function createRealShipping(
  address: string,
  deadlineMs: number,
  lookupOrders: OrderLookup,
): RealPeer<ShippingClient> {
  const peer = new Peer("ShippingService", address, deadlineMs);

  const mapShipments = async (
    protos: ProtoMessage[],
    ctx: CallContext,
  ): Promise<ShipmentDTO[]> => {
    const orderIds = [...new Set(protos.map((p) => str(p.orderId)).filter(Boolean))];
    let ordersById = new Map<string, OrderDTO>();
    if (orderIds.length > 0) {
      try {
        const orders = await lookupOrders(orderIds, ctx);
        ordersById = new Map(orders.filter(Boolean).map((o) => [o!.id, o!]));
      } catch {
        ordersById = new Map(); // COD amount is display data; never fail the read
      }
    }
    return protos.map((proto) => {
      const history = ((proto.statusHistory as ProtoMessage[]) ?? []).map((entry, i, all) => ({
        fromStatus: i === 0
          ? null
          : (SHIPMENT_FROM_PROTO[str(all[i - 1].status)] ?? null),
        toStatus: SHIPMENT_FROM_PROTO[str(entry.status)] ?? str(entry.status).toLowerCase(),
        note: str(entry.note) || null,
        createdAt: unixToIso(entry.createdAt),
      }));
      const order = ordersById.get(str(proto.orderId));
      const codDue = order && order.paymentMethodCode === "cod"
        && order.paymentStatus !== "collected" && order.paymentStatus !== "paid";
      return {
        id: str(proto.shipmentId),
        orderId: str(proto.orderId),
        storeId: str(proto.storeId),
        customerId: str(proto.customerUserId),
        deliveryPersonId: str(proto.deliveryPersonUserId) || null,
        status: SHIPMENT_FROM_PROTO[str(proto.status)] ?? "created",
        recipientName: str(proto.recipientName),
        customerPhone: str(proto.customerPhone),
        city: str(proto.division),
        district: str(proto.district),
        codAmountMinor: codDue ? order.totalMinor : 0,
        currency: order?.currency ?? moneyCurrency(proto.deliveryCharge),
        history,
      };
    });
  };

  const getShipment = async (
    shipmentId: string,
    ctx: CallContext,
  ): Promise<ShipmentDTO | null> => {
    const proto = await orNull(peer.call("getShipment", {
      actorUserId: ctx.auth.userId ?? "",
      shipmentId,
    }, ctx));
    if (!proto) return null;
    return (await mapShipments([proto], ctx))[0];
  };

  return {
    close: () => peer.close(),
    client: {
      getShipment,
      getShipments: async (shipmentIds, ctx) => {
        const protos = await Promise.all(shipmentIds.map((id) =>
          orNull(peer.call("getShipment", {
            actorUserId: ctx.auth.userId ?? "",
            shipmentId: id,
          }, ctx))));
        const present = protos.filter((p): p is ProtoMessage => p !== null);
        const mapped = await mapShipments(present, ctx);
        const byId = new Map(mapped.map((s) => [s.id, s]));
        return shipmentIds.map((id) => byId.get(id) ?? null);
      },
      // shipping.proto has ListStoreShipments/ListMyDeliveries but no
      // customer shipment list; fail loudly instead of faking an empty list.
      listMyShipments: async () => {
        throw gqlError(
          "UNAVAILABLE",
          "myShipments is not available: shipping contract has no customer shipment list RPC yet",
        );
      },
      listMyDeliveries: async (userId, limit, offset, ctx) => {
        const res = await peer.call("listMyDeliveries", {
          pagination: pagination(limit, offset),
          deliveryPersonUserId: userId,
        }, ctx);
        return mapShipments((res.shipments as ProtoMessage[]) ?? [], ctx);
      },
      updateShipmentStatus: async (shipmentId, status, ctx) => {
        const newStatus = SHIPMENT_TO_PROTO[status];
        if (!newStatus) {
          throw gqlError("BAD_USER_INPUT", `Unknown shipment status: ${status}`);
        }
        const proto = await peer.call("updateShipmentStatus", {
          actorUserId: ctx.auth.userId ?? "",
          shipmentId,
          newStatus,
        }, ctx);
        return (await mapShipments([proto], ctx))[0];
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Notification / inventory (no GraphQL surface yet; wired for completeness)
// ---------------------------------------------------------------------------

export function createRealNotification(
  address: string,
  deadlineMs: number,
): RealPeer<NotificationClient> {
  const peer = new Peer("NotificationService", address, deadlineMs);
  return {
    close: () => peer.close(),
    client: {
      listNotifications: async (userId, limit, offset, ctx) => {
        const res = await peer.call("listNotifications", {
          userId,
          pagination: pagination(limit, offset),
        }, ctx);
        return ((res.notifications as ProtoMessage[]) ?? []).map((n) => ({
          id: str(n.notificationId),
          userId: str(n.userId),
          channel: enumToStatus(n.channel, "NOTIFICATION_CHANNEL_"),
          priority: enumToStatus(n.priority, "NOTIFICATION_PRIORITY_"),
          status: enumToStatus(n.status, "NOTIFICATION_STATUS_"),
          templateKey: str(n.templateKey),
          title: str(n.title),
          body: str(n.body),
          createdAt: unixToIso(n.createdAt),
        }));
      },
      unreadCount: async (userId, ctx) => {
        const res = await peer.call("getUnreadCount", { userId }, ctx);
        return num(res.unreadCount);
      },
      markAsRead: async (userId, notificationId, ctx) => {
        await peer.call("markAsRead", { userId, notificationId }, ctx);
      },
    },
  };
}

function mapStock(proto: ProtoMessage): StockDTO {
  return {
    storeId: str(proto.storeId),
    productId: str(proto.productId),
    variantId: str(proto.variantId) || null,
    sku: str(proto.sku),
    quantityOnHand: num(proto.quantityOnHand),
    quantityReserved: num(proto.quantityReserved),
    quantityAvailable: num(proto.quantityAvailable),
  };
}

export function createRealInventory(
  address: string,
  deadlineMs: number,
): RealPeer<InventoryClient> {
  const peer = new Peer("InventoryService", address, deadlineMs);
  return {
    close: () => peer.close(),
    client: {
      getStock: async (storeId, productId, variantId, ctx) =>
        orNull(peer.call("getStock", {
          storeId,
          productId,
          variantId: variantId ?? "",
        }, ctx).then(mapStock)),
      listStock: async (storeId, limit, offset, ctx) => {
        const res = await peer.call("listStock", {
          pagination: pagination(limit, offset),
          storeId,
        }, ctx);
        return ((res.items as ProtoMessage[]) ?? []).map(mapStock);
      },
    },
  };
}
