# api-gateway

The only public entry point of the platform. Web (Next.js) and mobile talk
**GraphQL to this gateway only** — never REST/gRPC to a service directly.

## Responsibilities (Phase 1)
- GraphQL schema: `User`, `Store`, `Product`, `Category`, `Brand`,
  `AuthPayload`, Phase 1 queries/mutations (`src/schema/typeDefs.ts`).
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

## Price rule
No mutation accepts a price from the client for charging purposes. Seller
price-setting goes through `createProduct`/`updateProduct` (store-scoped
permission) and is stored server-side in product-service; checkout (Phase 2)
re-reads it there. The schema has no client-supplied charge amount anywhere.

## Run locally
```bash
cp .env.example .env
npm install
npm run dev   # GraphQL: http://localhost:4000/graphql  Health: /healthz
```
With `GRPC_MODE=stub` the gateway serves placeholder data so the web app can
be developed before the services are wired.
