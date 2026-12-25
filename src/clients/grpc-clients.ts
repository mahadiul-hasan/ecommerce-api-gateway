// gRPC client boundary. Interfaces mirror the master-repo .proto contracts
// (auth.proto, user.proto, store.proto, product.proto; Phase 2 adds
// cart/order/payment/shipping contracts, written in the master repo). Until generated
// clients land, GRPC_MODE=stub serves in-memory placeholder data so the
// gateway and web app can be developed end to end. Swapping in real gRPC
// clients must not change these interfaces or any resolver.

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
}
export interface CategoryDTO { id: string; parentId: string | null; slug: string; name: string }
export interface BrandDTO { id: string; slug: string; name: string }

export interface AuthClient {
  login(email: string, password: string): Promise<{ accessToken: string; refreshToken: string; user: UserDTO }>;
  register(email: string, password: string, displayName: string): Promise<{ accessToken: string; refreshToken: string; user: UserDTO }>;
  refresh(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }>;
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
export interface StoreClient {
  getStore(storeId: string): Promise<StoreDTO | null>;
  getStores(storeIds: readonly string[]): Promise<Array<StoreDTO | null>>;
  listStores(limit: number, offset: number): Promise<StoreDTO[]>;
  listStoresForUser(userId: string): Promise<StoreDTO[]>;
  createStore(ownerUserId: string, input: { slug: string; name: string; description?: string }): Promise<StoreDTO>;
  inviteMember(storeId: string, userId: string, role: string, invitedBy: string): Promise<void>;
  setCommissionRate(storeId: string, bps: number): Promise<StoreDTO>;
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
export interface OrderClient {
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
  updateOrderStatus(orderId: string, status: string): Promise<OrderDTO>;
  cancelOrder(orderId: string): Promise<OrderDTO>;
}
export interface PaymentClient {
  listMethods(): Promise<PaymentMethodDTO[]>;
  initiate(
    userId: string,
    orderId: string,
    methodCode: string,
    idempotencyKey: string,
  ): Promise<PaymentDTO>;
  confirmCodCollection(shipmentId: string, actorId: string): Promise<PaymentDTO>;
}
export interface ShippingClient {
  getShipment(shipmentId: string): Promise<ShipmentDTO | null>;
  getShipments(shipmentIds: readonly string[]): Promise<Array<ShipmentDTO | null>>;
  listMyShipments(userId: string, limit: number, offset: number): Promise<ShipmentDTO[]>;
  listMyDeliveries(userId: string, limit: number, offset: number): Promise<ShipmentDTO[]>;
  updateShipmentStatus(shipmentId: string, status: string): Promise<ShipmentDTO>;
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
}

// ---------------------------------------------------------------------------
// Stub implementations (GRPC_MODE=stub). Placeholder data ONLY, clearly not
// production behavior: auth stub rejects credentials, writes echo back.
// ---------------------------------------------------------------------------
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
};

export function createStubClients(): ServiceClients {
  const notWired = (what: string) => () => {
    throw new Error(`${what} is not wired yet: set GRPC_MODE=grpc with real services`);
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
      throw new Error(`Product not found in stub catalog: ${productId}`);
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
      throw new Error("quantity must be a positive integer");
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
  return {
    auth: {
      login: notWired("auth.login"),
      register: notWired("auth.register"),
      refresh: notWired("auth.refresh"),
    },
    users: {
      getUser: async () => null,
      getUsers: async (ids) => ids.map(() => null),
      updateProfile: notWired("users.updateProfile"),
      listAddresses: async () => [],
      addAddress: notWired("users.addAddress"),
      listWishlistProductIds: async () => [],
      addToWishlist: async () => undefined,
      removeFromWishlist: async () => undefined,
    },
    stores: {
      getStore: async (id) => (id === stubStore.id ? stubStore : null),
      getStores: async (ids) => ids.map((id) => (id === stubStore.id ? stubStore : null)),
      listStores: async () => [stubStore],
      listStoresForUser: async () => [],
      createStore: notWired("stores.createStore"),
      inviteMember: notWired("stores.inviteMember"),
      setCommissionRate: notWired("stores.setCommissionRate"),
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
      createProduct: notWired("products.createProduct"),
      updateProduct: notWired("products.updateProduct"),
      deleteProduct: notWired("products.deleteProduct"),
    },
    cart: {
      getCart: async (userId) => recomputeCart(cartFor(userId)),
      addItem: async (userId, item) => addToCart(userId, item),
      updateItem: async (userId, itemId, quantity) => {
        const cart = cartFor(userId);
        const item = cart.items.find((i) => i.id === itemId);
        if (!item) throw new Error("Cart item not found");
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
      checkout: async (userId, input) => {
        const key = `${userId}:${input.idempotencyKey}`;
        const existing = checkoutKeys.get(key);
        if (existing) return existing; // idempotent replay, no duplicate order
        const requested: CartItemInputDTO[] =
          input.items && input.items.length > 0
            ? input.items
            : cartFor(userId).items.map((i) => ({
                productId: i.productId, variantId: i.variantId, quantity: i.quantity,
              }));
        if (requested.length === 0) throw new Error("Cannot checkout an empty cart");
        const items: OrderItemDTO[] = requested.map((i) => {
          const product = priceOf(i.productId); // server-side price re-read
          if (!Number.isInteger(i.quantity) || i.quantity < 1) {
            throw new Error("quantity must be a positive integer");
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
      },
      getOrder: async (orderId) => orders.find((o) => o.id === orderId) ?? null,
      getOrders: async (ids) =>
        ids.map((id) => orders.find((o) => o.id === id) ?? null),
      listMyOrders: async (userId, limit, offset) =>
        orders.filter((o) => o.customerId === userId).slice(offset, offset + limit),
      listStoreOrders: async (storeId, limit, offset) =>
        orders.filter((o) => o.storeId === storeId).slice(offset, offset + limit),
      updateOrderStatus: async (orderId, status) => {
        const order = orders.find((o) => o.id === orderId);
        if (!order) throw new Error("Order not found");
        order.status = status;
        return order;
      },
      cancelOrder: async (orderId) => {
        const order = orders.find((o) => o.id === orderId);
        if (!order) throw new Error("Order not found");
        if (!["pending", "confirmed"].includes(order.status)) {
          throw new Error(`Order in status '${order.status}' cannot be cancelled`);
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
        if (!order) throw new Error("Order not found");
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
        if (!shipment) throw new Error("Shipment not found");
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
        if (!shipment) throw new Error("Shipment not found");
        if (!(SHIPMENT_FLOW[shipment.status] ?? []).includes(status)) {
          throw new Error(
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
  };
}

export function createClients(mode: "stub" | "grpc"): ServiceClients {
  if (mode === "stub") return createStubClients();
  // TODO(phase-1): build real clients from generated .proto code here,
  // using AUTH_SERVICE_GRPC / USER_SERVICE_GRPC / STORE_SERVICE_GRPC /
  // PRODUCT_SERVICE_GRPC endpoints. Interfaces above stay unchanged.
  throw new Error("GRPC_MODE=grpc is not implemented yet: generated clients pending");
}
