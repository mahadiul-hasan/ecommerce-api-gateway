// gRPC client boundary. Interfaces mirror the master-repo .proto contracts
// (vendored in ../../contracts/, master is the source of truth).
//
// Wiring rule: a service is called over real gRPC ONLY when its
// <SERVICE>_SERVICE_ADDR env var is explicitly set (see src/config.ts and
// src/clients/index.ts). When unset, that service keeps the in-memory stub
// below, so the gateway boots standalone and services can be wired one by
// one. Resolvers only ever see these interfaces, bound per request with the
// verified JWT identity (ServiceClients.forRequest) so real clients can
// forward x-user-id / x-permissions / x-store-ids / x-roles metadata.
import { GraphQLError } from "graphql";
import type { AuthContext, StoreRole } from "../auth/jwt.js";

export type ServiceName =
  | "auth" | "user" | "store" | "product" | "notification"
  | "cart" | "inventory" | "order" | "payment" | "shipping";

/** Env var that enables the real gRPC client for each service. */
export const SERVICE_ENV_VARS: Record<ServiceName, string> = {
  auth: "AUTH_SERVICE_ADDR",
  user: "USER_SERVICE_ADDR",
  store: "STORE_SERVICE_ADDR",
  product: "PRODUCT_SERVICE_ADDR",
  notification: "NOTIFICATION_SERVICE_ADDR",
  cart: "CART_SERVICE_ADDR",
  inventory: "INVENTORY_SERVICE_ADDR",
  order: "ORDER_SERVICE_ADDR",
  payment: "PAYMENT_SERVICE_ADDR",
  shipping: "SHIPPING_SERVICE_ADDR",
};

/** Explicit peer addresses (host:port); undefined = stub mode for that service. */
export type PeerAddresses = Partial<Record<ServiceName, string>>;

/** Per-request identity forwarded to peers as gRPC metadata. */
export interface CallContext {
  auth: AuthContext;
  ip?: string;
  userAgent?: string;
}

export interface StoreAccessResult {
  allowed: boolean;
  /** Membership role reported by store-service, when the user is a member. */
  role: StoreRole | null;
  /** Store-scoped permissions reported by store-service. */
  permissions: string[];
}

export interface UserDTO {
  id: string;
  displayName: string;
  phone: string | null;
  avatarUrl: string | null;
  role: string;
}
export interface AddressDTO {
  id: string;
  label: string;
  recipientName: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  district: string;
  postalCode: string | null;
  isDefault: boolean;
}
export interface StoreDTO {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  status: string;
  commissionRateBps: number;
  rating: number | null;
}
export interface ProductDTO {
  id: string;
  storeId: string;
  categoryId: string;
  brandId: string | null;
  slug: string;
  title: string;
  description: string;
  status: string;
  /** Server-side price in minor units - display only on the client. */
  priceMinor: number;
  compareAtPriceMinor: number | null;
  currency: string;
  /** product.proto carries brand as free text, not an ID. */
  brandName?: string | null;
  variants?: VariantDTO[];
}
export interface VariantDTO {
  id: string;
  sku: string;
  /** JSON object serialized, e.g. {"size":"L"} (GraphQL ProductVariant.attributes). */
  attributes: string;
  priceMinor: number | null;
  isActive: boolean;
}
export interface CategoryDTO { id: string; parentId: string | null; slug: string; name: string }
export interface BrandDTO { id: string; slug: string; name: string }

export interface AuthClient {
  login(email: string, password: string): Promise<{ accessToken: string; refreshToken: string; user: UserDTO }>;
  register(email: string, password: string, displayName: string): Promise<{ accessToken: string; refreshToken: string; user: UserDTO }>;
  refresh(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; user: UserDTO }>;
  logout(refreshToken: string): Promise<boolean>;
}
export interface UserClient {
  getUser(userId: string): Promise<UserDTO | null>;
  getUsers(userIds: readonly string[]): Promise<Array<UserDTO | null>>;
  updateProfile(userId: string, patch: { displayName?: string; phone?: string }): Promise<UserDTO>;
  listAddresses(userId: string): Promise<AddressDTO[]>;
  addAddress(userId: string, input: Omit<AddressDTO, "id">): Promise<AddressDTO>;
  listWishlistProductIds(userId: string, limit: number, offset: number): Promise<string[]>;
  addToWishlist(userId: string, productId: string): Promise<void>;
  removeFromWishlist(userId: string, productId: string): Promise<void>;
}
export interface StoreMemberDTO {
  userId: string;
  role: string;
  permissions: string[];
}
export interface StoreClient {
  getStore(storeId: string): Promise<StoreDTO | null>;
  getStores(storeIds: readonly string[]): Promise<Array<StoreDTO | null>>;
  listStores(limit: number, offset: number): Promise<StoreDTO[]>;
  listStoresForUser(userId: string): Promise<StoreDTO[]>;
  createStore(ownerUserId: string, input: { slug: string; name: string; description?: string }): Promise<StoreDTO>;
  inviteMember(storeId: string, userId: string, role: string, invitedBy: string): Promise<void>;
  setCommissionRate(storeId: string, bps: number): Promise<StoreDTO>;
  listMembers(storeId: string): Promise<StoreMemberDTO[]>;
}
export interface ProductClient {
  getProduct(productId: string): Promise<ProductDTO | null>;
  getProducts(productIds: readonly string[]): Promise<Array<ProductDTO | null>>;
  listProducts(args: { categoryId?: string; storeId?: string; limit: number; offset: number }): Promise<ProductDTO[]>;
  searchProducts(query: string, limit: number, offset: number): Promise<ProductDTO[]>;
  listCategories(): Promise<CategoryDTO[]>;
  listBrands(): Promise<BrandDTO[]>;
  createProduct(input: Omit<ProductDTO, "id" | "status">): Promise<ProductDTO>;
  updateProduct(productId: string, patch: Partial<ProductDTO>): Promise<ProductDTO>;
  deleteProduct(productId: string): Promise<boolean>;
}

// --- Phase 2 DTOs (cart / order / payment / shipping) -----------------------
// Money is integer minor units, computed server-side. No DTO field here is
// ever accepted from the client as a charge amount: checkout/payment inputs
// carry IDs, quantities and method codes only.

export interface CartItemDTO {
  id: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  /** Server-side unit price snapshot for display; re-read at checkout. */
  unitPriceMinor: number;
  currency: string;
}
export interface CartDTO {
  id: string;
  userId: string;
  items: CartItemDTO[];
  subtotalMinor: number;
  currency: string;
}
export interface OrderItemDTO {
  id: string;
  productId: string;
  variantId: string | null;
  title: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}
export interface OrderDTO {
  id: string;
  customerId: string;
  storeId: string;
  addressId: string;
  status: string; // pending|confirmed|packed|shipped|delivered|cancelled|returned
  items: OrderItemDTO[];
  subtotalMinor: number;
  shippingChargeMinor: number;
  totalMinor: number;
  currency: string;
  paymentMethodCode: string;
  paymentStatus: string; // pending|pending_collection|paid|collected|failed|refunded
  createdAt: string;
}
export interface PaymentMethodDTO {
  code: string; // e.g. "cod"
  displayName: string;
  kind: string; // "cod" | "online"
  isEnabled: boolean;
}
export interface PaymentDTO {
  id: string;
  orderId: string;
  methodCode: string;
  status: string;
  /** Server-side amount (order total / COD to collect), minor units. */
  amountMinor: number;
  currency: string;
}
export interface ShipmentHistoryDTO {
  fromStatus: string | null;
  toStatus: string;
  note: string | null;
  createdAt: string;
}
export interface ShipmentDTO {
  id: string;
  orderId: string;
  storeId: string;
  customerId: string;
  deliveryPersonId: string | null;
  status: string; // created|picked_up|in_transit|out_for_delivery|delivered|failed|returned
  recipientName: string;
  /** Masked by the resolver for the delivery person unless out_for_delivery. */
  customerPhone: string;
  city: string;
  district: string;
  codAmountMinor: number;
  currency: string;
  history: ShipmentHistoryDTO[];
}

export interface CartItemInputDTO {
  productId: string;
  variantId?: string | null;
  quantity: number;
}

export interface CartClient {
  getCart(userId: string): Promise<CartDTO>;
  addItem(userId: string, item: CartItemInputDTO): Promise<CartDTO>;
  updateItem(userId: string, itemId: string, quantity: number): Promise<CartDTO>;
  removeItem(userId: string, itemId: string): Promise<CartDTO>;
  mergeGuestCart(userId: string, items: CartItemInputDTO[]): Promise<CartDTO>;
  clearCart(userId: string): Promise<void>;
}
export interface CheckoutResultDTO {
  checkoutId: string;
  /** One order per store in a multi-store checkout. */
  orders: OrderDTO[];
}
export interface OrderClient {
  /** Full multi-store checkout result (order-service Checkout). */
  checkoutOrders(
    userId: string,
    input: {
      addressId: string;
      paymentMethodCode: string;
      idempotencyKey: string;
      items?: CartItemInputDTO[] | null;
    },
  ): Promise<CheckoutResultDTO>;
  /** Convenience: first order of checkoutOrders (single-store carts). */
  checkout(
    userId: string,
    input: {
      addressId: string;
      paymentMethodCode: string;
      idempotencyKey: string;
      items?: CartItemInputDTO[] | null;
    },
  ): Promise<OrderDTO>;
  getOrder(orderId: string): Promise<OrderDTO | null>;
  getOrders(orderIds: readonly string[]): Promise<Array<OrderDTO | null>>;
  listMyOrders(userId: string, limit: number, offset: number): Promise<OrderDTO[]>;
  listStoreOrders(storeId: string, limit: number, offset: number): Promise<OrderDTO[]>;
  updateOrderStatus(orderId: string, status: string, storeId?: string): Promise<OrderDTO>;
  cancelOrder(orderId: string, storeId?: string): Promise<OrderDTO>;
}
export interface PaymentClient {
  listMethods(): Promise<PaymentMethodDTO[]>;
  initiate(
    userId: string,
    orderId: string,
    methodCode: string,
    idempotencyKey: string,
  ): Promise<PaymentDTO>;
  confirmCodCollection(shipmentId: string, actorId: string, orderId?: string): Promise<PaymentDTO>;
}
export interface ShippingClient {
  getShipment(shipmentId: string): Promise<ShipmentDTO | null>;
  getShipments(shipmentIds: readonly string[]): Promise<Array<ShipmentDTO | null>>;
  listMyShipments(userId: string, limit: number, offset: number): Promise<ShipmentDTO[]>;
  listMyDeliveries(userId: string, limit: number, offset: number): Promise<ShipmentDTO[]>;
  updateShipmentStatus(shipmentId: string, status: string): Promise<ShipmentDTO>;
}

// Notification/inventory have no GraphQL surface yet; the clients exist so
// their peers can be wired and health/mode reporting covers every service.
export interface NotificationDTO {
  id: string;
  userId: string;
  channel: string;
  priority: string;
  status: string;
  templateKey: string;
  title: string;
  body: string;
  createdAt: string;
}
export interface NotificationClient {
  listNotifications(userId: string, limit: number, offset: number): Promise<NotificationDTO[]>;
  unreadCount(userId: string): Promise<number>;
  markAsRead(userId: string, notificationId: string): Promise<void>;
}
export interface StockDTO {
  storeId: string;
  productId: string;
  variantId: string | null;
  sku: string;
  quantityOnHand: number;
  quantityReserved: number;
  quantityAvailable: number;
}
export interface InventoryClient {
  getStock(storeId: string, productId: string, variantId?: string | null): Promise<StockDTO | null>;
  listStock(storeId: string, limit: number, offset: number): Promise<StockDTO[]>;
}

export interface ServiceClients {
  auth: AuthClient;
  users: UserClient;
  stores: StoreClient;
  products: ProductClient;
  cart: CartClient;
  orders: OrderClient;
  payments: PaymentClient;
  shipping: ShippingClient;
  notification: NotificationClient;
  inventory: InventoryClient;
  /** Per-service wiring mode, for boot logs and /healthz. */
  modes: Record<ServiceName, "grpc" | "stub">;
  /**
   * Bind clients to one request's verified identity. Real gRPC clients
   * forward it as metadata; stub clients ignore it. Create per request.
   */
  forRequest(auth: AuthContext, request?: { ip?: string; userAgent?: string }): ServiceClients;
  /**
   * store-service CheckStoreAccess, or null when STORE_SERVICE_ADDR is
   * unset (callers then fall back to JWT membership claims).
   */
  checkStoreAccess: ((storeId: string, permission: string) => Promise<StoreAccessResult>) | null;
  /** Close all gRPC channels (tests / graceful shutdown). */
  close(): void;
}

/** The per-service clients without request binding (stub or raw gRPC). */
export type BaseClients = Pick<
  ServiceClients,
  | "auth" | "users" | "stores" | "products" | "cart" | "orders"
  | "payments" | "shipping" | "notification" | "inventory"
>;

// ---------------------------------------------------------------------------
// Stub implementations, used per service while its *_SERVICE_ADDR env var is
// unset. Placeholder data ONLY, clearly not production behavior.
// ---------------------------------------------------------------------------
function stubError(code: string, message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}
const stubStore: StoreDTO = {
  id: "00000000-0000-4000-8000-000000000001", slug: "demo-store", name: "Demo Store",
  description: "Placeholder store served by the gateway stub.", logoUrl: null,
  status: "active", commissionRateBps: 1000, rating: 4.8,
};
const stubProduct: ProductDTO = {
  id: "00000000-0000-4000-8000-000000000101", storeId: stubStore.id,
  categoryId: "00000000-0000-4000-8000-000000000201", brandId: null,
  slug: "demo-product", title: "Demo Product",
  description: "Placeholder product served by the gateway stub.",
  status: "active", priceMinor: 129900, compareAtPriceMinor: 159900, currency: "BDT",
  brandName: null,
  variants: [{
    id: "00000000-0000-4000-8000-000000000111", sku: "DEMO-1",
    attributes: "{}", priceMinor: 129900, isActive: true,
  }],
};

export function createStubClients(): BaseClients {
  const notWired = (what: string, envVar: string) => () => {
    throw stubError(
      "UNAVAILABLE",
      `${what} is unavailable in stub mode: set ${envVar} to wire the real service`,
    );
  };

  // --- Phase 2 stub state (in-memory, per gateway process) -----------------
  // Prices/totals are computed here server-side from the stub product,
  // exactly like the real services re-read product-service prices. The
  // client only ever sends product IDs + quantities.
  let seq = 1000;
  const nextId = (prefix: string) =>
    `00000000-0000-4000-8000-${prefix}${String(++seq).padStart(8, "0")}`;
  const carts = new Map<string, CartDTO>();
  const checkoutKeys = new Map<string, OrderDTO>();
  const paymentKeys = new Map<string, PaymentDTO>();
  const priceOf = (productId: string): ProductDTO => {
    if (productId !== stubProduct.id) {
      throw stubError("NOT_FOUND", `Product not found in stub catalog: ${productId}`);
    }
    return stubProduct;
  };
  const cartFor = (userId: string): CartDTO => {
    let cart = carts.get(userId);
    if (!cart) {
      cart = {
        id: nextId("c"), userId, items: [], subtotalMinor: 0, currency: "BDT",
      };
      carts.set(userId, cart);
    }
    return cart;
  };
  const recomputeCart = (cart: CartDTO): CartDTO => {
    cart.subtotalMinor = cart.items.reduce(
      (sum, i) => sum + i.unitPriceMinor * i.quantity, 0,
    );
    return cart;
  };
  const addToCart = (userId: string, item: CartItemInputDTO): CartDTO => {
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw stubError("BAD_USER_INPUT", "quantity must be a positive integer");
    }
    const product = priceOf(item.productId);
    const cart = cartFor(userId);
    const existing = cart.items.find(
      (i) => i.productId === item.productId && i.variantId === (item.variantId ?? null),
    );
    if (existing) existing.quantity += item.quantity;
    else {
      cart.items.push({
        id: nextId("a"), productId: item.productId,
        variantId: item.variantId ?? null, quantity: item.quantity,
        unitPriceMinor: product.priceMinor, currency: product.currency,
      });
    }
    return recomputeCart(cart);
  };
  const seedOrder: OrderDTO = {
    id: "00000000-0000-4000-8000-000000000401",
    customerId: "customer-1", storeId: stubStore.id,
    addressId: "00000000-0000-4000-8000-000000000501",
    status: "shipped",
    items: [{
      id: "00000000-0000-4000-8000-000000000601",
      productId: stubProduct.id, variantId: null, title: stubProduct.title,
      quantity: 1, unitPriceMinor: stubProduct.priceMinor,
      lineTotalMinor: stubProduct.priceMinor,
    }],
    subtotalMinor: stubProduct.priceMinor,
    shippingChargeMinor: 0, // above the stub free-delivery threshold
    totalMinor: stubProduct.priceMinor,
    currency: "BDT", paymentMethodCode: "cod",
    paymentStatus: "pending_collection",
    createdAt: new Date().toISOString(),
  };
  const orders: OrderDTO[] = [seedOrder];
  const shipments: ShipmentDTO[] = [
    {
      id: "00000000-0000-4000-8000-000000000301",
      orderId: seedOrder.id, storeId: stubStore.id, customerId: "customer-1",
      deliveryPersonId: "delivery-1", status: "out_for_delivery",
      recipientName: "Demo Customer", customerPhone: "01712345678",
      city: "Dhaka", district: "Mirpur",
      codAmountMinor: seedOrder.totalMinor, currency: "BDT",
      history: [
        { fromStatus: null, toStatus: "created", note: null, createdAt: new Date().toISOString() },
        { fromStatus: "in_transit", toStatus: "out_for_delivery", note: null, createdAt: new Date().toISOString() },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000302",
      orderId: seedOrder.id, storeId: stubStore.id, customerId: "customer-1",
      deliveryPersonId: "delivery-1", status: "in_transit",
      recipientName: "Demo Customer", customerPhone: "01712345678",
      city: "Dhaka", district: "Mirpur",
      codAmountMinor: 0, currency: "BDT",
      history: [
        { fromStatus: null, toStatus: "created", note: null, createdAt: new Date().toISOString() },
      ],
    },
  ];
  const SHIPMENT_FLOW: Record<string, string[]> = {
    created: ["picked_up"],
    picked_up: ["in_transit", "failed", "returned"],
    in_transit: ["out_for_delivery", "failed", "returned"],
    out_for_delivery: ["delivered", "failed", "returned"],
    failed: ["out_for_delivery", "returned"],
    delivered: [],
    returned: [],
  };
  const stubCheckout = async (
    userId: string,
    input: {
      addressId: string;
      paymentMethodCode: string;
      idempotencyKey: string;
      items?: CartItemInputDTO[] | null;
    },
  ): Promise<OrderDTO> => {
    const key = `${userId}:${input.idempotencyKey}`;
    const existing = checkoutKeys.get(key);
    if (existing) return existing; // idempotent replay, no duplicate order
    const requested: CartItemInputDTO[] =
      input.items && input.items.length > 0
        ? input.items
        : cartFor(userId).items.map((i) => ({
            productId: i.productId, variantId: i.variantId, quantity: i.quantity,
          }));
    if (requested.length === 0) throw stubError("BAD_USER_INPUT", "Cannot checkout an empty cart");
    const items: OrderItemDTO[] = requested.map((i) => {
      const product = priceOf(i.productId); // server-side price re-read
      if (!Number.isInteger(i.quantity) || i.quantity < 1) {
        throw stubError("BAD_USER_INPUT", "quantity must be a positive integer");
      }
      return {
        id: nextId("b"), productId: i.productId,
        variantId: i.variantId ?? null, title: product.title,
        quantity: i.quantity, unitPriceMinor: product.priceMinor,
        lineTotalMinor: product.priceMinor * i.quantity,
      };
    });
    const subtotalMinor = items.reduce((sum, i) => sum + i.lineTotalMinor, 0);
    // Stub delivery quote: 60.00 BDT, free at/above 1000.00 BDT
    // (mirrors shipping-service platform defaults).
    const shippingChargeMinor = subtotalMinor >= 100000 ? 0 : 6000;
    const order: OrderDTO = {
      id: nextId("d"), customerId: userId, storeId: stubStore.id,
      addressId: input.addressId, status: "pending", items,
      subtotalMinor, shippingChargeMinor,
      totalMinor: subtotalMinor + shippingChargeMinor,
      currency: "BDT", paymentMethodCode: input.paymentMethodCode,
      paymentStatus:
        input.paymentMethodCode === "cod" ? "pending_collection" : "pending",
      createdAt: new Date().toISOString(),
    };
    orders.unshift(order);
    checkoutKeys.set(key, order);
    if (!input.items || input.items.length === 0) {
      const cart = cartFor(userId);
      cart.items = [];
      recomputeCart(cart);
    }
    return order;
      
  };
  return {
    auth: {
      login: notWired("auth.login", SERVICE_ENV_VARS.auth),
      register: notWired("auth.register", SERVICE_ENV_VARS.auth),
      refresh: notWired("auth.refresh", SERVICE_ENV_VARS.auth),
      logout: notWired("auth.logout", SERVICE_ENV_VARS.auth),
    },
    users: {
      getUser: async () => null,
      getUsers: async (ids) => ids.map(() => null),
      updateProfile: notWired("users.updateProfile", SERVICE_ENV_VARS.user),
      listAddresses: async () => [],
      addAddress: notWired("users.addAddress", SERVICE_ENV_VARS.user),
      listWishlistProductIds: async () => [],
      addToWishlist: async () => undefined,
      removeFromWishlist: async () => undefined,
    },
    stores: {
      getStore: async (id) => (id === stubStore.id ? stubStore : null),
      getStores: async (ids) => ids.map((id) => (id === stubStore.id ? stubStore : null)),
      listStores: async () => [stubStore],
      listStoresForUser: async () => [],
      createStore: notWired("stores.createStore", SERVICE_ENV_VARS.store),
      inviteMember: notWired("stores.inviteMember", SERVICE_ENV_VARS.store),
      setCommissionRate: notWired("stores.setCommissionRate", SERVICE_ENV_VARS.store),
      listMembers: async () => [],
    },
    products: {
      getProduct: async (id) => (id === stubProduct.id ? stubProduct : null),
      getProducts: async (ids) => ids.map((id) => (id === stubProduct.id ? stubProduct : null)),
      listProducts: async () => [stubProduct],
      searchProducts: async () => [stubProduct],
      listCategories: async () => [
        { id: stubProduct.categoryId, parentId: null, slug: "electronics", name: "Electronics" },
      ],
      listBrands: async () => [],
      createProduct: notWired("products.createProduct", SERVICE_ENV_VARS.product),
      updateProduct: notWired("products.updateProduct", SERVICE_ENV_VARS.product),
      deleteProduct: notWired("products.deleteProduct", SERVICE_ENV_VARS.product),
    },
    cart: {
      getCart: async (userId) => recomputeCart(cartFor(userId)),
      addItem: async (userId, item) => addToCart(userId, item),
      updateItem: async (userId, itemId, quantity) => {
        const cart = cartFor(userId);
        const item = cart.items.find((i) => i.id === itemId);
        if (!item) throw stubError("NOT_FOUND", "Cart item not found");
        if (quantity <= 0) {
          cart.items = cart.items.filter((i) => i.id !== itemId);
        } else {
          item.quantity = quantity;
        }
        return recomputeCart(cart);
      },
      removeItem: async (userId, itemId) => {
        const cart = cartFor(userId);
        cart.items = cart.items.filter((i) => i.id !== itemId);
        return recomputeCart(cart);
      },
      mergeGuestCart: async (userId, items) => {
        let cart = cartFor(userId);
        for (const item of items) cart = addToCart(userId, item);
        return cart;
      },
      clearCart: async (userId) => {
        const cart = cartFor(userId);
        cart.items = [];
        recomputeCart(cart);
      },
    },
    orders: {
      checkoutOrders: async (userId, input) => {
        const order = await stubCheckout(userId, input);
        return { checkoutId: order.id, orders: [order] };
      },
      checkout: (userId, input) => stubCheckout(userId, input),
      getOrder: async (orderId) => orders.find((o) => o.id === orderId) ?? null,
      getOrders: async (ids) =>
        ids.map((id) => orders.find((o) => o.id === id) ?? null),
      listMyOrders: async (userId, limit, offset) =>
        orders.filter((o) => o.customerId === userId).slice(offset, offset + limit),
      listStoreOrders: async (storeId, limit, offset) =>
        orders.filter((o) => o.storeId === storeId).slice(offset, offset + limit),
      updateOrderStatus: async (orderId, status) => {
        const order = orders.find((o) => o.id === orderId);
        if (!order) throw stubError("NOT_FOUND", "Order not found");
        order.status = status;
        return order;
      },
      cancelOrder: async (orderId) => {
        const order = orders.find((o) => o.id === orderId);
        if (!order) throw stubError("NOT_FOUND", "Order not found");
        if (!["pending", "confirmed"].includes(order.status)) {
          throw stubError("BAD_USER_INPUT", `Order in status '${order.status}' cannot be cancelled`);
        }
        order.status = "cancelled";
        return order;
      },
    },
    payments: {
      // COD only in Phase 2; online adapters register here later. Method
      // management (payment:manage_methods, super-admin) is intentionally
      // not exposed through GraphQL - see README.
      listMethods: async () => [
        { code: "cod", displayName: "Cash on Delivery", kind: "cod", isEnabled: true },
      ],
      initiate: async (userId, orderId, methodCode, idempotencyKey) => {
        const key = `${userId}:${idempotencyKey}`;
        const existing = paymentKeys.get(key);
        if (existing) return existing;
        const order = orders.find((o) => o.id === orderId);
        if (!order) throw stubError("NOT_FOUND", "Order not found");
        const payment: PaymentDTO = {
          id: nextId("e"), orderId, methodCode,
          status: methodCode === "cod" ? "pending_collection" : "pending",
          amountMinor: order.totalMinor, // server-side order total
          currency: order.currency,
        };
        paymentKeys.set(key, payment);
        return payment;
      },
      confirmCodCollection: async (shipmentId, _actorId) => {
        const shipment = shipments.find((sh) => sh.id === shipmentId);
        if (!shipment) throw stubError("NOT_FOUND", "Shipment not found");
        const order = orders.find((o) => o.id === shipment.orderId);
        if (order) order.paymentStatus = "collected";
        return {
          id: nextId("f"), orderId: shipment.orderId, methodCode: "cod",
          status: "collected",
          amountMinor: shipment.codAmountMinor, // set by order flow, not client
          currency: shipment.currency,
        };
      },
    },
    shipping: {
      getShipment: async (shipmentId) =>
        shipments.find((sh) => sh.id === shipmentId) ?? null,
      getShipments: async (ids) =>
        ids.map((id) => shipments.find((sh) => sh.id === id) ?? null),
      listMyShipments: async (userId, limit, offset) =>
        shipments.filter((sh) => sh.customerId === userId).slice(offset, offset + limit),
      listMyDeliveries: async (userId, limit, offset) =>
        shipments
          .filter((sh) => sh.deliveryPersonId === userId)
          .slice(offset, offset + limit),
      updateShipmentStatus: async (shipmentId, status) => {
        const shipment = shipments.find((sh) => sh.id === shipmentId);
        if (!shipment) throw stubError("NOT_FOUND", "Shipment not found");
        if (!(SHIPMENT_FLOW[shipment.status] ?? []).includes(status)) {
          throw stubError(
            "BAD_USER_INPUT",
            `Shipment cannot move from '${shipment.status}' to '${status}'`,
          );
        }
        shipment.history.push({
          fromStatus: shipment.status, toStatus: status, note: null,
          createdAt: new Date().toISOString(),
        });
        shipment.status = status;
        return shipment;
      },
    },
    notification: {
      listNotifications: async () => [],
      unreadCount: async () => 0,
      markAsRead: notWired("notification.markAsRead", SERVICE_ENV_VARS.notification),
    },
    inventory: {
      getStock: async () => null,
      listStock: async () => [],
    },
  };
}

