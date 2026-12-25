import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import * as grpc from "@grpc/grpc-js";
import { graphql, type ExecutionResult } from "graphql";
import { createSchema } from "graphql-yoga";
import { ANONYMOUS, type AuthContext } from "../auth/jwt.js";
import { createGatewayContext, resolvers } from "../schema/resolvers.js";
import { typeDefs } from "../schema/typeDefs.js";
import { createClients } from "./index.js";
import { loadContracts } from "./grpc-real.js";
import type { PeerAddresses, ServiceClients } from "./grpc-clients.js";

// Resolver/client tests against fake gRPC servers (ephemeral ports) built
// from the same vendored contracts the gateway loads, plus stub-mode tests
// with no peers configured.

const schema = createSchema({ typeDefs, resolvers });
const closers: Array<() => void> = [];
after(() => {
  for (const close of closers) close();
});

type Handler = (
  call: { request: Record<string, unknown>; metadata: grpc.Metadata },
  callback: (err: grpc.ServiceError | null, response?: unknown) => void,
) => void;

async function fakeServer(
  serviceName: string,
  impl: Record<string, Handler>,
): Promise<string> {
  const server = new grpc.Server();
  const ctor = loadContracts()[serviceName] as unknown as {
    service: grpc.ServiceDefinition;
  };
  server.addService(ctor.service, impl as grpc.UntypedServiceImplementation);
  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(
      "127.0.0.1:0",
      grpc.ServerCredentials.createInsecure(),
      (err, boundPort) => (err ? reject(err) : resolve(boundPort)),
    );
  });
  closers.push(() => server.forceShutdown());
  return `127.0.0.1:${port}`;
}

const CUSTOMER: AuthContext = {
  userId: "customer-1",
  role: "customer",
  permissions: ["order:create"],
  storeMemberships: [{ storeId: "store-9", role: "owner" }],
};

async function execute(
  clients: ServiceClients,
  source: string,
  auth: AuthContext = CUSTOMER,
): Promise<ExecutionResult> {
  return graphql({
    schema,
    source,
    contextValue: createGatewayContext({ auth, clients, maxPageSize: 50 }),
  });
}

function clientsFor(peers: PeerAddresses): ServiceClients {
  const clients = createClients(peers, { deadlineMs: 2000 });
  closers.push(() => clients.close());
  return clients;
}

const STUB_STORE_ID = "00000000-0000-4000-8000-000000000001";

describe("stub mode (no *_SERVICE_ADDR set)", () => {
  test("all services report stub and catalog queries serve placeholder data", async () => {
    const clients = clientsFor({});
    assert.ok(Object.values(clients.modes).every((m) => m === "stub"));
    assert.equal(clients.checkStoreAccess, null);
    const result = await execute(
      clients,
      `{ categories { slug name } products { title priceMinor store { name } } }`,
      ANONYMOUS,
    );
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    const data = result.data as {
      categories: Array<{ slug: string }>;
      products: Array<{ title: string; priceMinor: number; store: { name: string } }>;
    };
    assert.equal(data.categories[0].slug, "electronics");
    assert.equal(data.products[0].title, "Demo Product");
    assert.equal(data.products[0].store.name, "Demo Store");
  });

  test("auth login in stub mode fails UNAVAILABLE naming the env var", async () => {
    const clients = clientsFor({});
    const result = await execute(
      clients,
      `mutation { login(email: "a@example.com", password: "secret") { accessToken } }`,
      ANONYMOUS,
    );
    assert.equal(result.errors?.[0].extensions?.code, "UNAVAILABLE");
    assert.match(result.errors?.[0].message ?? "", /AUTH_SERVICE_ADDR/);
  });
});

describe("real gRPC peers (fake servers)", () => {
  test("products query hits product-service and forwards identity metadata", async () => {
    let seenMetadata: grpc.Metadata | null = null;
    let seenRequest: Record<string, unknown> | null = null;
    const address = await fakeServer("ProductService", {
      listProducts: (call, callback) => {
        seenMetadata = call.metadata;
        seenRequest = call.request;
        callback(null, {
          products: [{
            productId: "prod-1",
            storeId: STUB_STORE_ID, // store stays stub: mixed wiring
            categoryId: "cat-1",
            brand: "Acme",
            name: "Real Product",
            slug: "real-product",
            description: "From the fake peer",
            status: "PRODUCT_STATUS_ACTIVE",
            price: { amountMinor: "45000", currency: "BDT" },
            variants: [],
          }],
          pagination: { page: 1, pageSize: 20, totalItems: "1", totalPages: 1 },
        });
      },
    });
    const clients = clientsFor({ product: address });
    assert.equal(clients.modes.product, "grpc");
    assert.equal(clients.modes.store, "stub");

    const result = await execute(
      clients,
      `{ products(first: 5) { id title priceMinor currency brand { name } store { name } } }`,
    );
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    const data = result.data as {
      products: Array<{
        title: string; priceMinor: number;
        brand: { name: string }; store: { name: string };
      }>;
    };
    assert.equal(data.products[0].title, "Real Product");
    assert.equal(data.products[0].priceMinor, 45000);
    assert.equal(data.products[0].brand.name, "Acme");
    assert.equal(data.products[0].store.name, "Demo Store"); // stub store join

    assert.deepEqual(seenMetadata!.get("x-user-id"), ["customer-1"]);
    assert.deepEqual(seenMetadata!.get("x-permissions"), ["order:create"]);
    assert.deepEqual(seenMetadata!.get("x-store-ids"), ["store-9"]);
    assert.deepEqual(seenMetadata!.get("x-roles"), ["customer,owner"]);
    assert.deepEqual(seenRequest!.pagination, { page: 1, pageSize: 5 });
  });

  test("checkoutMultiStore passes IDs+quantities and idempotency key, returns per-store orders", async () => {
    let seenRequest: Record<string, unknown> | null = null;
    const order = (orderId: string, storeId: string) => ({
      orderId,
      checkoutId: "checkout-1",
      customerUserId: "customer-1",
      storeId,
      status: "ORDER_STATUS_PENDING",
      items: [{
        productId: "prod-1", variantId: "", nameSnapshot: "Real Product",
        skuSnapshot: "SKU-1", quantity: 2,
        unitPrice: { amountMinor: "45000", currency: "BDT" },
        lineTotal: { amountMinor: "90000", currency: "BDT" },
      }],
      subtotal: { amountMinor: "90000", currency: "BDT" },
      deliveryCharge: { amountMinor: "6000", currency: "BDT" },
      discountTotal: { amountMinor: "0", currency: "BDT" },
      grandTotal: { amountMinor: "96000", currency: "BDT" },
      deliveryAddress: { addressId: "addr-1" },
      paymentMethodCode: "cod",
      paymentStatus: "ORDER_PAYMENT_STATUS_AWAITING_COLLECTION",
      placedAt: "1767225600",
    });
    const address = await fakeServer("OrderService", {
      checkout: (call, callback) => {
        seenRequest = call.request;
        callback(null, {
          checkoutId: "checkout-1",
          orders: [order("order-1", "store-a"), order("order-2", "store-b")],
          createdAt: "1767225600",
        });
      },
    });
    const clients = clientsFor({ order: address });
    const result = await execute(clients, `
      mutation {
        checkoutMultiStore(input: {
          addressId: "addr-1"
          paymentMethodCode: "cod"
          idempotencyKey: "idem-123"
          items: [{ productId: "prod-1", quantity: 2 }]
        }) {
          checkoutId
          orders { id storeId totalMinor paymentStatus items { title quantity unitPriceMinor } }
        }
      }`);
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    const data = result.data as {
      checkoutMultiStore: {
        checkoutId: string;
        orders: Array<{ id: string; totalMinor: number; paymentStatus: string }>;
      };
    };
    assert.equal(data.checkoutMultiStore.checkoutId, "checkout-1");
    assert.deepEqual(
      data.checkoutMultiStore.orders.map((o) => o.id),
      ["order-1", "order-2"],
    );
    assert.equal(data.checkoutMultiStore.orders[0].totalMinor, 96000);
    assert.equal(data.checkoutMultiStore.orders[0].paymentStatus, "pending_collection");

    // IDs + quantities only, idempotency key passed through untouched.
    assert.equal(seenRequest!.customerUserId, "customer-1");
    assert.equal(seenRequest!.idempotencyKey, "idem-123");
    assert.deepEqual(seenRequest!.items, [
      { productId: "prod-1", variantId: "", quantity: 2 },
    ]);
  });

  test("auth login returns tokens and user from auth-service", async () => {
    let seenRequest: Record<string, unknown> | null = null;
    const address = await fakeServer("AuthService", {
      login: (call, callback) => {
        seenRequest = call.request;
        callback(null, {
          user: {
            userId: "user-7", email: "a@example.com", fullName: "A Customer",
            role: "ROLE_CUSTOMER", emailVerified: true,
            permissions: ["profile:read"], storeIds: [],
          },
          tokens: {
            accessToken: "access-1", refreshToken: "refresh-1",
            accessTokenExpiresAt: "1767225600", refreshTokenExpiresAt: "1767225600",
          },
        });
      },
    });
    const clients = clientsFor({ auth: address });
    const result = await execute(
      clients,
      `mutation {
        login(email: "a@example.com", password: "secret") {
          accessToken refreshToken user { id displayName role }
        }
      }`,
      ANONYMOUS,
    );
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    const data = result.data as {
      login: { accessToken: string; user: { id: string; displayName: string } };
    };
    assert.equal(data.login.accessToken, "access-1");
    assert.equal(data.login.user.id, "user-7");
    assert.equal(data.login.user.displayName, "A Customer");
    assert.equal(seenRequest!.email, "a@example.com");
  });

  test("peer down maps to UNAVAILABLE, gateway does not crash", async () => {
    // Bind then release a port so nothing is listening there.
    const deadAddress = await fakeServer("ProductService", {});
    closers.pop()?.(); // shut the fake down immediately
    const clients = createClients({ product: deadAddress }, { deadlineMs: 800 });
    closers.push(() => clients.close());
    const result = await execute(clients, `{ products { id } }`, ANONYMOUS);
    assert.equal(result.errors?.[0].extensions?.code, "UNAVAILABLE");
    assert.equal(result.errors?.[0].message, "service temporarily unavailable");
  });

  test("store scope: CheckStoreAccess is authoritative over JWT claims, cached per request", async () => {
    let allowed = false;
    let checkCalls = 0;
    const address = await fakeServer("StoreService", {
      checkStoreAccess: (call, callback) => {
        checkCalls += 1;
        assert.equal(call.request.permission, "order:read");
        callback(null, {
          allowed,
          member: allowed
            ? {
                storeId: "store-a", userId: "customer-1", role: "ROLE_SELLER",
                permissions: ["order:read"], joinedAt: "1767225600",
              }
            : null,
        });
      },
    });
    const clients = clientsFor({ store: address });
    const sellerWithClaim: AuthContext = {
      userId: "customer-1",
      role: "customer",
      permissions: [],
      storeMemberships: [{ storeId: "store-a", role: "owner" }],
    };

    // JWT claims say owner, store-service says no -> FORBIDDEN.
    const denied = await execute(
      clients,
      `{ storeOrders(storeId: "store-a") { id } }`,
      sellerWithClaim,
    );
    assert.equal(denied.errors?.[0].extensions?.code, "FORBIDDEN");

    // No JWT membership, store-service allows -> passes (orders stay stub).
    allowed = true;
    checkCalls = 0;
    const granted = await execute(
      clients,
      `{ a: storeOrders(storeId: "store-a") { id }
         b: storeOrders(storeId: "store-a") { id } }`,
      { ...sellerWithClaim, storeMemberships: [] },
    );
    assert.equal(granted.errors, undefined, JSON.stringify(granted.errors));
    assert.equal(checkCalls, 1, "CheckStoreAccess cached per request");
  });
});
