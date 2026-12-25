// Client assembly: for each service, use the real gRPC client when its
// *_SERVICE_ADDR env var is explicitly set, otherwise the in-memory stub.
// This keeps the gateway bootable standalone and lets services be wired one
// by one (e.g. on a low-RAM dev PC running 2-3 services at a time).
import { ANONYMOUS, type AuthContext } from "../auth/jwt.js";
import {
  createStubClients,
  SERVICE_ENV_VARS,
  type BaseClients,
  type CallContext,
  type PeerAddresses,
  type ServiceClients,
  type ServiceName,
} from "./grpc-clients.js";
import {
  createRealAuth,
  createRealCart,
  createRealInventory,
  createRealNotification,
  createRealOrders,
  createRealPayments,
  createRealProducts,
  createRealShipping,
  createRealStores,
  createRealUsers,
  type WithCall,
} from "./grpc-real.js";

export interface CreateClientsOptions {
  /** Per-call gRPC deadline in ms (GRPC_DEADLINE_MS, default 5000). */
  deadlineMs?: number;
}

type RawBaseClients = { [S in keyof BaseClients]: WithCall<BaseClients[S]> };

/** Bind a raw (trailing-CallContext) service client to one request. */
function bind<T extends object>(raw: WithCall<T>, ctx: CallContext): T {
  const bound: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(raw as Record<string, unknown>)) {
    bound[name] = (...args: unknown[]) =>
      (fn as (...a: unknown[]) => unknown)(...args, ctx);
  }
  return bound as T;
}

export function createClients(
  peers: PeerAddresses,
  options: CreateClientsOptions = {},
): ServiceClients {
  const deadlineMs = options.deadlineMs ?? 5000;
  const stub = createStubClients() as unknown as RawBaseClients;
  const closers: Array<() => void> = [];
  const modes = {} as Record<ServiceName, "grpc" | "stub">;
  const mode = (name: ServiceName): "grpc" | "stub" =>
    peers[name] ? "grpc" : "stub";
  for (const name of Object.keys(SERVICE_ENV_VARS) as ServiceName[]) {
    modes[name] = mode(name);
  }

  // Products first: the real cart client joins live prices from here
  // (real product-service when wired, stub catalog otherwise).
  let products = stub.products;
  if (peers.product) {
    const peer = createRealProducts(peers.product, deadlineMs);
    products = peer.client;
    closers.push(peer.close);
  }

  let cart = stub.cart;
  if (peers.cart) {
    const peer = createRealCart(peers.cart, deadlineMs, (ids, ctx) =>
      products.getProducts(ids, ctx));
    cart = peer.client;
    closers.push(peer.close);
  }

  let orders = stub.orders;
  if (peers.order) {
    const peer = createRealOrders(peers.order, deadlineMs, async (userId, ctx) => {
      const current = await cart.getCart(userId, ctx);
      return {
        // Only a real cart can be consumed by order-service via cart_id;
        // a stub cart's items are forwarded as direct checkout items.
        cartId: peers.cart ? current.id : null,
        items: current.items.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          quantity: i.quantity,
        })),
      };
    });
    orders = peer.client;
    closers.push(peer.close);
  }

  let shipping = stub.shipping;
  if (peers.shipping) {
    const peer = createRealShipping(peers.shipping, deadlineMs, (ids, ctx) =>
      orders.getOrders(ids, ctx));
    shipping = peer.client;
    closers.push(peer.close);
  }

  let auth = stub.auth;
  if (peers.auth) {
    const peer = createRealAuth(peers.auth, deadlineMs);
    auth = peer.client;
    closers.push(peer.close);
  }

  let users = stub.users;
  if (peers.user) {
    const peer = createRealUsers(peers.user, deadlineMs);
    users = peer.client;
    closers.push(peer.close);
  }

  let stores = stub.stores;
  let checkStoreAccessRaw:
    | ((storeId: string, permission: string, ctx: CallContext) => Promise<import("./grpc-clients.js").StoreAccessResult>)
    | null = null;
  if (peers.store) {
    const peer = createRealStores(peers.store, deadlineMs);
    stores = peer.client;
    checkStoreAccessRaw = peer.checkStoreAccess;
    closers.push(peer.close);
  }

  let payments = stub.payments;
  if (peers.payment) {
    const peer = createRealPayments(peers.payment, deadlineMs);
    payments = peer.client;
    closers.push(peer.close);
  }

  let notification = stub.notification;
  if (peers.notification) {
    const peer = createRealNotification(peers.notification, deadlineMs);
    notification = peer.client;
    closers.push(peer.close);
  }

  let inventory = stub.inventory;
  if (peers.inventory) {
    const peer = createRealInventory(peers.inventory, deadlineMs);
    inventory = peer.client;
    closers.push(peer.close);
  }

  const raw: RawBaseClients = {
    auth, users, stores, products, cart, orders, payments, shipping,
    notification, inventory,
  };

  const build = (ctx: CallContext): ServiceClients => ({
    auth: bind(raw.auth, ctx),
    users: bind(raw.users, ctx),
    stores: bind(raw.stores, ctx),
    products: bind(raw.products, ctx),
    cart: bind(raw.cart, ctx),
    orders: bind(raw.orders, ctx),
    payments: bind(raw.payments, ctx),
    shipping: bind(raw.shipping, ctx),
    notification: bind(raw.notification, ctx),
    inventory: bind(raw.inventory, ctx),
    modes,
    forRequest: (auth: AuthContext, request) =>
      build({ auth, ip: request?.ip, userAgent: request?.userAgent }),
    checkStoreAccess: checkStoreAccessRaw
      ? (storeId, permission) => checkStoreAccessRaw!(storeId, permission, ctx)
      : null,
    close: () => {
      for (const close of closers) close();
    },
  });

  return build({ auth: ANONYMOUS });
}

/** One boot-log line per service: real peer address or stub mode. */
export function describeModes(peers: PeerAddresses): string[] {
  return (Object.keys(SERVICE_ENV_VARS) as ServiceName[]).map((name) => {
    const address = peers[name];
    return address
      ? `  ${name}: grpc ${address}`
      : `  ${name}: stub (${SERVICE_ENV_VARS[name]} unset)`;
  });
}
