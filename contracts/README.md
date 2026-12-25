# Vendored gRPC contracts

These `.proto` files are copied verbatim from `master/contracts/` in the
platform monorepo layout. **The master repo is the source of truth** — never
edit a `.proto` file here directly.

Re-sync after any contract change in master:

```bash
cp ../master/contracts/*.proto contracts/
npm test   # fake-server tests load these files; contract drift fails loudly
```

The gateway loads them at runtime with `@grpc/proto-loader`
(`keepCase: false`, `longs: String`, `enums: String`, `defaults: true`,
`oneofs: true`) and talks to peers with `@grpc/grpc-js`. No code generation
step is needed. The Docker image copies this folder alongside `dist/`.
