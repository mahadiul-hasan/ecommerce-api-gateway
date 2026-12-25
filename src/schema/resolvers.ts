import type { AuthContext } from "../auth/jwt.js";
import { requireFieldPermission } from "../auth/permissions.js";
import type { ProductDTO, ServiceClients, StoreDTO, UserDTO } from "../clients/grpc-clients.js";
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
};
