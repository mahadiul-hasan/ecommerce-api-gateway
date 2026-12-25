// Phase 1 GraphQL schema. One schema for web + mobile.
// Money: integer minor units (priceMinor) + currency. Prices are set by
// sellers through store-scoped mutations and stored server-side in
// product-service; no field lets a client dictate a charge amount.
export const typeDefs = /* GraphQL */ `
  type User {
    id: ID!
    displayName: String!
    "Private: self or moderator only (profile:read)."
    phone: String
    avatarUrl: String
    role: String!
    addresses: [Address!]!
  }

  type Address {
    id: ID!
    label: String!
    recipientName: String!
    phone: String!
    line1: String!
    line2: String
    city: String!
    district: String!
    postalCode: String
    isDefault: Boolean!
  }

  type Store {
    id: ID!
    slug: String!
    name: String!
    description: String
    logoUrl: String
    status: String!
    rating: Float
    "Platform-admin only (commission:update)."
    commissionRateBps: Int!
    "Store members only (store:read, store-scoped)."
    members: [StoreMember!]!
    products(first: Int = 20, offset: Int = 0): [Product!]!
  }

  type StoreMember {
    userId: ID!
    role: String!
  }

  type Category {
    id: ID!
    parentId: ID
    slug: String!
    name: String!
  }

  type Brand {
    id: ID!
    slug: String!
    name: String!
  }

  type ProductVariant {
    id: ID!
    sku: String!
    attributes: String! # JSON object serialized, e.g. {"size":"L"}
    priceMinor: Int
    isActive: Boolean!
  }

  type Product {
    id: ID!
    slug: String!
    title: String!
    description: String!
    status: String!
    "Server-side price in minor units (poisha). Display only on clients."
    priceMinor: Int!
    compareAtPriceMinor: Int
    currency: String!
    store: Store!
    category: Category
    brand: Brand
    variants: [ProductVariant!]!
  }

  type AuthPayload {
    accessToken: String!
    refreshToken: String!
    user: User!
  }

  input AddressInput {
    label: String!
    recipientName: String!
    phone: String!
    line1: String!
    line2: String
    city: String!
    district: String!
    postalCode: String
    isDefault: Boolean = false
  }

  input CreateStoreInput {
    slug: String!
    name: String!
    description: String
  }

  input CreateProductInput {
    storeId: ID!
    categoryId: ID!
    brandId: ID
    slug: String!
    title: String!
    description: String!
    priceMinor: Int!
    compareAtPriceMinor: Int
    currency: String = "BDT"
  }

  input UpdateProductInput {
    title: String
    description: String
    status: String
    priceMinor: Int
    compareAtPriceMinor: Int
  }

  type Query {
    "Current signed-in user (profile:read, self)."
    me: User
    myAddresses: [Address!]!
    "Wishlist products with LIVE server-side prices joined at read time."
    myWishlist(first: Int = 20, offset: Int = 0): [Product!]!
    myStores: [Store!]!
    store(id: ID!): Store
    stores(first: Int = 20, offset: Int = 0): [Store!]!
    product(id: ID!): Product
    products(categoryId: ID, storeId: ID, first: Int = 20, offset: Int = 0): [Product!]!
    searchProducts(query: String!, first: Int = 20, offset: Int = 0): [Product!]!
    categories: [Category!]!
    brands: [Brand!]!
  }

  type Mutation {
    register(email: String!, password: String!, displayName: String!): AuthPayload!
    login(email: String!, password: String!): AuthPayload!
    refreshToken(refreshToken: String!): AuthPayload!
    updateProfile(displayName: String, phone: String): User!
    addAddress(input: AddressInput!): Address!
    addToWishlist(productId: ID!): Boolean!
    removeFromWishlist(productId: ID!): Boolean!
    "Seller onboarding: creates a store in pending_review."
    createStore(input: CreateStoreInput!): Store!
    inviteStoreMember(storeId: ID!, userId: ID!, role: String!): Boolean!
    "Platform-admin only."
    setCommissionRate(storeId: ID!, commissionRateBps: Int!): Store!
    createProduct(input: CreateProductInput!): Product!
    updateProduct(id: ID!, storeId: ID!, input: UpdateProductInput!): Product!
    deleteProduct(id: ID!, storeId: ID!): Boolean!
  }
`;
