# api-gateway

The only public entry point of the platform. Web (Next.js) and mobile talk
**GraphQL to this gateway only** — never REST/gRPC to a service directly.

## Responsibilities
- GraphQL schema (`src/schema/typeDefs.ts`): Phase 1 `User`, `Store`,
  `Product`, `Category`, `Brand`, `AuthPayload`; Phase 2 `Cart`/`CartItem`,
  `Order`/`OrderItem`, `PaymentMethod`, `Payment`, `Shipment`/
  `ShipmentHistoryEntry` with the fields below.
- JWT verification middleware (`src/auth/jwt.ts`): `Authorization: Bearer …`
  verified against auth-service-issued tokens; invalid/expired -> request
  proceeds as anonymous, protected fields then fail with `FORBIDDEN`.
- **Field-level RBAC** (`src/auth/permissions.ts`): a map from
  `Type.field` to the required `resource:action` permission (platform or
  store-scoped). Resolvers call `requireFieldPermission(...)`; failure is a
  GraphQL error with `extensions.code = "FORBIDDEN"`.
- **Query abuse limits** (`src/validation/limits.ts`), real validation rules:
  max depth 7, max complexity (list fields multiply by page size), and
  pagination hard-capped at 50 items per page.
- DataLoader (`src/loaders/`) to batch N+1 lookups (e.g. product -> store).
- Real gRPC clients (`src/clients/grpc-real.ts`) built at runtime from the
  vendored contracts in `contracts/` (copied from `master/contracts/`,
  master is the source of truth — see `contracts/README.md`) via
  `@grpc/proto-loader` + `@grpc/grpc-js`; no code-generation step.
  Identity is forwarded as metadata (`x-user-id`, `x-permissions`,
  `x-store-ids`, `x-roles`), every call has a deadline
  (`GRPC_DEADLINE_MS`, default 5000), and gRPC errors map to GraphQL
  errors (`NOT_FOUND` / `FORBIDDEN` / `BAD_USER_INPUT` / `UNAVAILABLE` /
  `INTERNAL`); a down peer yields `UNAVAILABLE`
  "service temporarily unavailable", never a gateway crash.
- Rate limiting (`src/rate-limit.ts`): per-IP/per-user fixed window,
  Redis-backed in production, in-memory fallback for local/single node.

## Phase 2 schema surface
- Cart (own-data, `cart:read`/`cart:write`): `myCart`, `addToCart`,
  `updateCartItem`, `removeCartItem`, `mergeGuestCart` (guest carts live
  client-side and merge at login; items are product IDs + quantities only).
- Checkout + orders: `checkout(CheckoutInput)` where the input is exactly
  `addressId`, `paymentMethodCode`, `idempotencyKey` and optional
  `items` (IDs + quantities; omitted = use the cart). `myOrders` (paginated,
  own), `order(id)` (own, store member, or platform staff), `storeOrders`
  (seller, store-scoped `order:read`), `updateOrderStatus` (store-scoped
  `order:update`), `cancelOrder` (own pending/confirmed, or store member).
- Payment: `paymentMethods` (`payment:read`; COD only in Phase 2),
  `initiatePayment(orderId, methodCode, idempotencyKey)` (own order;
  amount = server-side order total), `confirmCodCollection(shipmentId)`
  (`payment:confirm_collection`; a delivery person only on their own delivery).
  **Payment-method management is deliberately NOT exposed in GraphQL**:
  `payment:manage_methods` exists as a super-admin permission for the
  payment-service admin path, but enabling/configuring methods (and any
  gateway credentials) stays out of the public schema.
- Shipments: `myShipments` + `shipment(id)` (customer own-data; tracking
  history included), `myDeliveries` (delivery person, own-assigned only,
  `delivery:read`), `updateShipmentStatus` (assigned delivery person or
  store member with `delivery:update_status`). `Shipment.customerPhone`
  is masked for the delivery person except while `out_for_delivery`.
- Every Query/Mutation field has a `FIELD_PERMISSIONS` entry or is listed
  in `PUBLIC_FIELDS` — enforced by `npm test`
  (`src/auth/permissions.test.ts`), which also asserts no checkout/cart/
  payment input carries a price/total/amount field. Depth (7), complexity
  and pagination (max 50) limits are unchanged and apply to the new fields.
- Stub mode is stateful in-memory (cart, checkout with idempotency-key
  replay, seeded order/shipments for `customer-1`/`delivery-1`) with
  server-side price/total computation, so the web app can develop against
  the real schema before every service is wired.

## Price rule
No mutation accepts a price from the client for charging purposes. Seller
price-setting goes through `createProduct`/`updateProduct` (store-scoped
permission) and is stored server-side in product-service; checkout re-reads
prices server-side, quotes delivery from shipping-service, and computes
the total itself. The schema has no client-supplied charge amount anywhere.

## Wiring services (one by one)
A service is called over gRPC **only when its `*_SERVICE_ADDR` env var is
explicitly set** (`AUTH_SERVICE_ADDR=localhost:50051`, `USER_` 50052,
`STORE_` 50053, `PRODUCT_` 50054, `NOTIFICATION_` 50055, `CART_` 50056,
`INVENTORY_` 50057, `ORDER_` 50058, `PAYMENT_` 50059, `SHIPPING_` 50060).
Unset = stub mode for that service; boot logs and `/healthz` report the
mode per service. This keeps the gateway bootable standalone and lets a
low-RAM dev PC wire 2-3 services at a time. Mixed wiring works: e.g. real
product-service + stub store-service joins in one query. The old
`GRPC_MODE` / `*_SERVICE_GRPC` vars are ignored.

Store scope: when `STORE_SERVICE_ADDR` is set, store-scoped fields verify
membership via store-service `CheckStoreAccess` (cached per request,
authoritative over JWT claims, fail-closed on peer error); in stub mode
the JWT membership claims are used. Cart display prices are joined live
from product-service (cart.proto carries no prices); checkout sends IDs +
quantities + idempotency key to order-service, which re-reads prices and
splits multi-store carts into one order per store — use
`checkoutMultiStore` to receive every per-store order (`checkout` returns
the first, for single-store compatibility). Auth: `register` / `login` /
`refreshToken` / `logout` call auth-service when wired; tokens are
returned in `AuthPayload` for now — TODO move the refresh token to an
HttpOnly cookie once clients are ready.

Known contract gaps (fail loudly with `UNAVAILABLE`, never fake data):
`setCommissionRate` (no commission RPC in store.proto), `myShipments`
(no customer shipment list in shipping.proto), `brands` returns `[]`
(brand is free text on the product; `Product.brand` resolves from it),
`myStores` lists owned stores only (store.proto filters by owner), and
batch lookups fan out parallel single-get RPCs behind DataLoader (no
batch RPCs in the contracts). Address city/line2 map to proto
division/area (lossy). Notification/inventory clients are wired but have
no GraphQL surface yet. gRPC channels are plaintext (private network /
mesh TLS is a deployment concern).

## Run locally
```bash
cp .env.example .env
npm install
npm run dev   # GraphQL: http://localhost:4000/graphql  Health: /healthz
npm test      # permission guardrails + fake-gRPC-server resolver tests
```
With no `*_SERVICE_ADDR` set, every service is in stub mode and the
gateway serves placeholder data so the web app can be developed before
the services are wired.
