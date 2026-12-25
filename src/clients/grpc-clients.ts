// gRPC client boundary. Interfaces mirror the master-repo .proto contracts
// (auth.proto, user.proto, store.proto, product.proto). Until generated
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

export interface ServiceClients {
  auth: AuthClient;
  users: UserClient;
  stores: StoreClient;
  products: ProductClient;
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
  };
}

export function createClients(mode: "stub" | "grpc"): ServiceClients {
  if (mode === "stub") return createStubClients();
  // TODO(phase-1): build real clients from generated .proto code here,
  // using AUTH_SERVICE_GRPC / USER_SERVICE_GRPC / STORE_SERVICE_GRPC /
  // PRODUCT_SERVICE_GRPC endpoints. Interfaces above stay unchanged.
  throw new Error("GRPC_MODE=grpc is not implemented yet: generated clients pending");
}
