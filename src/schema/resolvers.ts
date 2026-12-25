import type { AuthContext } from "../auth/jwt.js";
import {
  forbidden,
  hasStorePermission,
  requireFieldPermission,
} from "../auth/permissions.js";
import type {
  CartItemDTO, CartItemInputDTO, OrderDTO, OrderItemDTO, ProductDTO,
  ServiceClients, ShipmentDTO, StoreDTO, UserDTO,
} from "../clients/grpc-clients.js";
import type { Loaders } from "../loaders/index.js";
import { clampPageSize } from "../validation/limits.js";

// Resolver context: built per request in src/index.ts.
export interface GatewayContext {
  auth: AuthContext;
  clients: ServiceClients;
  loaders: Loaders;
  maxPageSize: number;
}

type Ctx = GatewayContext;

// Platform staff may read any order/shipment for support/finance work.
// (Customers also hold order:read/shipping:read for their OWN data, so
// platform permission alone must never grant access to someone else's.)
function isPlatformStaff(ctx: Ctx): boolean {
  return (
    ctx.auth.role === "platform_admin" ||
    ctx.auth.role === "super_admin" ||
    ctx.auth.role === "support_agent" ||
    ctx.auth.role === "finance"
  );
}

function assertCanViewOrder(ctx: Ctx, order: OrderDTO): void {
  if (order.customerId === ctx.auth.userId) return;
  if (isPlatformStaff(ctx)) return;
  if (hasStorePermission(ctx.auth, order.storeId, "order:read")) return;
  throw forbidden("Cannot access this order");
}

function assertCanViewShipment(ctx: Ctx, shipment: ShipmentDTO): void {
  if (shipment.customerId === ctx.auth.userId) return;
  if (shipment.deliveryPersonId === ctx.auth.userId) return; // own delivery
  if (isPlatformStaff(ctx)) return;
  if (hasStorePermission(ctx.auth, shipment.storeId, "shipping:read")) return;
  throw forbidden("Cannot access this shipment");
}

/** Keep only the last 3 digits: "01712345678" -> "********678". */
function maskPhone(phone: string): string {
  if (phone.length <= 3) return "***";
  return "*".repeat(phone.length - 3) + phone.slice(-3);
}

export const resolvers = {
  Query: {
    me: async (_: unknown, __: unknown, ctx: Ctx): Promise<UserDTO | null> => {
      requireFieldPermission(ctx.auth, "Query.me");
      return ctx.loaders.userById.load(ctx.auth.userId!);
    },
    myAddresses: async (_: unknown, __: unknown, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.myAddresses");
      return ctx.clients.users.listAddresses(ctx.auth.userId!);
    },
    myWishlist: async (
      _: unknown,
      args: { first?: number; offset?: number },
      ctx: Ctx,
    ): Promise<Array<ProductDTO | null>> => {
      requireFieldPermission(ctx.auth, "Query.myWishlist");
      // Wishlist stores product IDs only; prices join live from
      // product-service here, never from a stale snapshot.
      const ids = await ctx.clients.users.listWishlistProductIds(
        ctx.auth.userId!,
        clampPageSize(args.first, ctx.maxPageSize),
        Math.max(args.offset ?? 0, 0),
      );
      return ctx.loaders.productById.loadMany(ids) as Promise<Array<ProductDTO | null>>;
    },
    myStores: async (_: unknown, __: unknown, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.myStores");
      return ctx.clients.stores.listStoresForUser(ctx.auth.userId!);
    },
    store: (_: unknown, args: { id: string }, ctx: Ctx) =>
      ctx.loaders.storeById.load(args.id),
    stores: (_: unknown, args: { first?: number; offset?: number }, ctx: Ctx) =>
      ctx.clients.stores.listStores(
        clampPageSize(args.first, ctx.maxPageSize),
        Math.max(args.offset ?? 0, 0),
      ),
    product: (_: unknown, args: { id: string }, ctx: Ctx) =>
      ctx.loaders.productById.load(args.id),
    products: (
      _: unknown,
      args: { categoryId?: string; storeId?: string; first?: number; offset?: number },
      ctx: Ctx,
    ) =>
      ctx.clients.products.listProducts({
        categoryId: args.categoryId,
        storeId: args.storeId,
        limit: clampPageSize(args.first, ctx.maxPageSize),
        offset: Math.max(args.offset ?? 0, 0),
      }),
    searchProducts: (
      _: unknown,
      args: { query: string; first?: number; offset?: number },
      ctx: Ctx,
    ) =>
      ctx.clients.products.searchProducts(
        args.query,
        clampPageSize(args.first, ctx.maxPageSize),
        Math.max(args.offset ?? 0, 0),
      ),
    categories: (_: unknown, __: unknown, ctx: Ctx) => ctx.clients.products.listCategories(),
    brands: (_: unknown, __: unknown, ctx: Ctx) => ctx.clients.products.listBrands(),
    // --- Phase 2 ---
    myCart: (_: unknown, __: unknown, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.myCart");
      return ctx.clients.cart.getCart(ctx.auth.userId!);
    },
    myOrders: (_: unknown, args: { first?: number; offset?: number }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.myOrders");
      return ctx.clients.orders.listMyOrders(
        ctx.auth.userId!,
        clampPageSize(args.first, ctx.maxPageSize),
        Math.max(args.offset ?? 0, 0),
      );
    },
    order: async (_: unknown, args: { id: string }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.order");
      const order = await ctx.loaders.orderById.load(args.id);
      if (!order) return null;
      assertCanViewOrder(ctx, order);
      return order;
    },
    storeOrders: (
      _: unknown,
      args: { storeId: string; first?: number; offset?: number },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Query.storeOrders", {
        storeId: args.storeId,
      });
      return ctx.clients.orders.listStoreOrders(
        args.storeId,
        clampPageSize(args.first, ctx.maxPageSize),
        Math.max(args.offset ?? 0, 0),
      );
    },
    paymentMethods: (_: unknown, __: unknown, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.paymentMethods");
      return ctx.clients.payments.listMethods();
    },
    myShipments: (_: unknown, args: { first?: number; offset?: number }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.myShipments");
      return ctx.clients.shipping.listMyShipments(
        ctx.auth.userId!,
        clampPageSize(args.first, ctx.maxPageSize),
        Math.max(args.offset ?? 0, 0),
      );
    },
    shipment: async (_: unknown, args: { id: string }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.shipment");
      const shipment = await ctx.loaders.shipmentById.load(args.id);
      if (!shipment) return null;
      assertCanViewShipment(ctx, shipment);
      return shipment;
    },
    myDeliveries: (_: unknown, args: { first?: number; offset?: number }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Query.myDeliveries");
      // Own-assigned only: the client filters by the caller's user id, and
      // shipping-service enforces the same rule again server-side.
      return ctx.clients.shipping.listMyDeliveries(
        ctx.auth.userId!,
        clampPageSize(args.first, ctx.maxPageSize),
        Math.max(args.offset ?? 0, 0),
      );
    },
  },

  Mutation: {
    register: (
      _: unknown,
      args: { email: string; password: string; displayName: string },
      ctx: Ctx,
    ) => ctx.clients.auth.register(args.email, args.password, args.displayName),
    login: (_: unknown, args: { email: string; password: string }, ctx: Ctx) =>
      ctx.clients.auth.login(args.email, args.password),
    refreshToken: async (_: unknown, args: { refreshToken: string }, ctx: Ctx) => {
      const tokens = await ctx.clients.auth.refresh(args.refreshToken);
      // TODO(phase-1): resolve user from the new access token claims.
      return { ...tokens, user: null };
    },
    updateProfile: (
      _: unknown,
      args: { displayName?: string; phone?: string },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.updateProfile");
      return ctx.clients.users.updateProfile(ctx.auth.userId!, args);
    },
    addAddress: (_: unknown, args: { input: never }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Mutation.addAddress");
      return ctx.clients.users.addAddress(ctx.auth.userId!, args.input);
    },
    addToWishlist: async (_: unknown, args: { productId: string }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Mutation.addToWishlist");
      await ctx.clients.users.addToWishlist(ctx.auth.userId!, args.productId);
      return true;
    },
    removeFromWishlist: async (_: unknown, args: { productId: string }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Mutation.removeFromWishlist");
      await ctx.clients.users.removeFromWishlist(ctx.auth.userId!, args.productId);
      return true;
    },
    createStore: (
      _: unknown,
      args: { input: { slug: string; name: string; description?: string } },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.createStore");
      return ctx.clients.stores.createStore(ctx.auth.userId!, args.input);
    },
    inviteStoreMember: async (
      _: unknown,
      args: { storeId: string; userId: string; role: string },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.inviteStoreMember", {
        storeId: args.storeId,
      });
      await ctx.clients.stores.inviteMember(
        args.storeId, args.userId, args.role, ctx.auth.userId!,
      );
      return true;
    },
    setCommissionRate: (
      _: unknown,
      args: { storeId: string; commissionRateBps: number },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.setCommissionRate");
      return ctx.clients.stores.setCommissionRate(args.storeId, args.commissionRateBps);
    },
    createProduct: (
      _: unknown,
      args: { input: Omit<ProductDTO, "id" | "status"> },
      ctx: Ctx,
    ) => {
      // Store-scope: seller may only create products in their own store.
      requireFieldPermission(ctx.auth, "Mutation.createProduct", {
        storeId: args.input.storeId,
      });
      return ctx.clients.products.createProduct(args.input);
    },
    updateProduct: (
      _: unknown,
      args: { id: string; storeId: string; input: Partial<ProductDTO> },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.updateProduct", {
        storeId: args.storeId,
      });
      return ctx.clients.products.updateProduct(args.id, args.input);
    },
    deleteProduct: (
      _: unknown,
      args: { id: string; storeId: string },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.deleteProduct", {
        storeId: args.storeId,
      });
      return ctx.clients.products.deleteProduct(args.id);
    },
    // --- Phase 2: cart (own-data; IDs + quantities only, never prices) ---
    addToCart: (
      _: unknown,
      args: { productId: string; variantId?: string; quantity: number },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.addToCart");
      return ctx.clients.cart.addItem(ctx.auth.userId!, args);
    },
    updateCartItem: (
      _: unknown,
      args: { itemId: string; quantity: number },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.updateCartItem");
      return ctx.clients.cart.updateItem(ctx.auth.userId!, args.itemId, args.quantity);
    },
    removeCartItem: (_: unknown, args: { itemId: string }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Mutation.removeCartItem");
      return ctx.clients.cart.removeItem(ctx.auth.userId!, args.itemId);
    },
    mergeGuestCart: (
      _: unknown,
      args: { items: CartItemInputDTO[] },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.mergeGuestCart");
      return ctx.clients.cart.mergeGuestCart(ctx.auth.userId!, args.items);
    },
    // --- Phase 2: checkout + orders. The input has no price/total/amount
    // field by design; order-service re-reads prices and computes totals.
    checkout: (
      _: unknown,
      args: {
        input: {
          addressId: string;
          paymentMethodCode: string;
          idempotencyKey: string;
          items?: CartItemInputDTO[] | null;
        };
      },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.checkout");
      return ctx.clients.orders.checkout(ctx.auth.userId!, args.input);
    },
    updateOrderStatus: async (
      _: unknown,
      args: { id: string; storeId: string; status: string },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.updateOrderStatus", {
        storeId: args.storeId,
      });
      const order = await ctx.loaders.orderById.load(args.id);
      if (!order || order.storeId !== args.storeId) {
        throw forbidden("Order does not belong to this store");
      }
      return ctx.clients.orders.updateOrderStatus(args.id, args.status);
    },
    cancelOrder: async (_: unknown, args: { id: string }, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Mutation.cancelOrder");
      const order = await ctx.loaders.orderById.load(args.id);
      if (!order) throw forbidden("Order not found");
      const own = order.customerId === ctx.auth.userId;
      const storeMember = hasStorePermission(ctx.auth, order.storeId, "order:update_status");
      if (!own && !storeMember && !isPlatformStaff(ctx)) {
        throw forbidden("Cannot cancel this order");
      }
      return ctx.clients.orders.cancelOrder(args.id);
    },
    // --- Phase 2: payment. Amounts are always the server-side order
    // total / COD-to-collect; the client sends IDs and method codes only.
    initiatePayment: async (
      _: unknown,
      args: { orderId: string; methodCode: string; idempotencyKey: string },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.initiatePayment");
      const order = await ctx.loaders.orderById.load(args.orderId);
      if (!order) throw forbidden("Order not found");
      if (order.customerId !== ctx.auth.userId && !isPlatformStaff(ctx)) {
        throw forbidden("Cannot pay for another customer's order");
      }
      return ctx.clients.payments.initiate(
        ctx.auth.userId!, args.orderId, args.methodCode, args.idempotencyKey,
      );
    },
    confirmCodCollection: async (
      _: unknown,
      args: { shipmentId: string },
      ctx: Ctx,
    ) => {
      requireFieldPermission(ctx.auth, "Mutation.confirmCodCollection");
      const shipment = await ctx.loaders.shipmentById.load(args.shipmentId);
      if (!shipment) throw forbidden("Shipment not found");
      // A delivery person may confirm collection only on their own delivery.
      if (
        ctx.auth.role === "delivery_person" &&
        shipment.deliveryPersonId !== ctx.auth.userId
      ) {
        throw forbidden("Cannot confirm collection for another delivery");
      }
      return ctx.clients.payments.confirmCodCollection(
        args.shipmentId, ctx.auth.userId!,
      );
    },
    // --- Phase 2: shipments ---
    updateShipmentStatus: async (
      _: unknown,
      args: { id: string; status: string },
      ctx: Ctx,
    ) => {
      const shipment = await ctx.loaders.shipmentById.load(args.id);
      if (!shipment) throw forbidden("Shipment not found");
      const assigned = shipment.deliveryPersonId === ctx.auth.userId;
      const storeMember = hasStorePermission(
        ctx.auth, shipment.storeId, "delivery:update_status",
      );
      if (!assigned && !storeMember) {
        // Falls back to the field-permission map (platform delivery/admin);
        // throws FORBIDDEN for customers and anonymous callers.
        requireFieldPermission(ctx.auth, "Mutation.updateShipmentStatus");
        if (!isPlatformStaff(ctx)) {
          throw forbidden("Cannot update this shipment");
        }
      } else if (!ctx.auth.userId) {
        throw forbidden("Authentication required");
      }
      return ctx.clients.shipping.updateShipmentStatus(args.id, args.status);
    },
  },

  User: {
    phone: (user: UserDTO, _: unknown, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "User.phone", { ownerUserId: user.id });
      return user.phone;
    },
    addresses: (user: UserDTO, _: unknown, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "User.addresses", { ownerUserId: user.id });
      return ctx.clients.users.listAddresses(user.id);
    },
  },

  Store: {
    commissionRateBps: (store: StoreDTO, _: unknown, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Store.commissionRateBps");
      return store.commissionRateBps;
    },
    members: (_store: StoreDTO, __: unknown, ctx: Ctx) => {
      requireFieldPermission(ctx.auth, "Store.members", { storeId: _store.id });
      // TODO(phase-1): list members via store-service gRPC.
      return [];
    },
    products: (
      store: StoreDTO,
      args: { first?: number; offset?: number },
      ctx: Ctx,
    ) =>
      ctx.clients.products.listProducts({
        storeId: store.id,
        limit: clampPageSize(args.first, ctx.maxPageSize),
        offset: Math.max(args.offset ?? 0, 0),
      }),
  },

  Product: {
    // DataLoader-batched: a page of products costs one batched store call.
    store: (product: ProductDTO, _: unknown, ctx: Ctx) =>
      ctx.loaders.storeById.load(product.storeId),
    category: async (product: ProductDTO, _: unknown, ctx: Ctx) => {
      const categories = await ctx.clients.products.listCategories();
      return categories.find((c) => c.id === product.categoryId) ?? null;
    },
    brand: async (product: ProductDTO, _: unknown, ctx: Ctx) => {
      if (!product.brandId) return null;
      const brands = await ctx.clients.products.listBrands();
      return brands.find((b) => b.id === product.brandId) ?? null;
    },
    variants: () => [], // TODO(phase-1): variants via product-service gRPC.
  },

  CartItem: {
    // DataLoader-batched product join (live title/price display).
    product: (item: CartItemDTO, _: unknown, ctx: Ctx) =>
      ctx.loaders.productById.load(item.productId),
    lineTotalMinor: (item: CartItemDTO) => item.unitPriceMinor * item.quantity,
  },

  Order: {
    store: (order: OrderDTO, _: unknown, ctx: Ctx) =>
      ctx.loaders.storeById.load(order.storeId),
  },

  OrderItem: {
    product: (item: OrderItemDTO, _: unknown, ctx: Ctx) =>
      ctx.loaders.productById.load(item.productId),
  },

  Shipment: {
    order: (shipment: ShipmentDTO, _: unknown, ctx: Ctx) =>
      ctx.loaders.orderById.load(shipment.orderId),
    // Phone privacy (shipping:read): the assigned delivery person sees the
    // full number ONLY while out_for_delivery; masked before/after. The
    // customer and the shipment's store members see it in full.
    customerPhone: (shipment: ShipmentDTO, _: unknown, ctx: Ctx) => {
      assertCanViewShipment(ctx, shipment);
      const assignedDelivery =
        shipment.deliveryPersonId === ctx.auth.userId &&
        shipment.customerId !== ctx.auth.userId;
      if (assignedDelivery && shipment.status !== "out_for_delivery") {
        return maskPhone(shipment.customerPhone);
      }
      return shipment.customerPhone;
    },
  },
};
