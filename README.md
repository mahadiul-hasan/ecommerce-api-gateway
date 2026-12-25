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
- gRPC client interfaces + stub implementations (`src/clients/`) so the
  gateway compiles and runs before the .proto contracts land; flip
  `GRPC_MODE=grpc` once generated clients exist.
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
  the real schema before cart/order/payment/shipping gRPC clients land.

## Price rule
No mutation accepts a price from the client for charging purposes. Seller
price-setting goes through `createProduct`/`updateProduct` (store-scoped
permission) and is stored server-side in product-service; checkout re-reads
prices server-side, quotes delivery from shipping-service, and computes
the total itself. The schema has no client-supplied charge amount anywhere.

## Run locally
```bash
cp .env.example .env
npm install
npm run dev   # GraphQL: http://localhost:4000/graphql  Health: /healthz
```
With `GRPC_MODE=stub` the gateway serves placeholder data so the web app can
be developed before the services are wired.
