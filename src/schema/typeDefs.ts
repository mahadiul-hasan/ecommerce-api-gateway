// GraphQL schema (Phase 1 + Phase 2 cart/checkout/orders/payment/shipping).
// One schema for web + mobile.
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

  """
  Tokens are returned in the payload for now.
  TODO: move the refresh token to an HttpOnly cookie (and stop returning it
  here) once the web/mobile clients are ready for cookie-based refresh.
  """
  type AuthPayload {
    accessToken: String!
    refreshToken: String!
    user: User!
  }

  "Multi-store checkout result: one order per store, grouped by checkoutId."
  type CheckoutResult {
    checkoutId: ID!
    orders: [Order!]!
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

  # --- Phase 2: cart / checkout / orders / payment / shipping -------------
  # Money fields below are OUTPUT only (server-computed, integer minor
  # units). No input type in this section carries a price, total or amount:
  # clients send IDs + quantities, the server prices everything.

  type CartItem {
    id: ID!
    product: Product
    variantId: ID
    quantity: Int!
    "Server-side unit price snapshot (minor units), display only."
    unitPriceMinor: Int!
    lineTotalMinor: Int!
    currency: String!
  }

  type Cart {
    id: ID!
    items: [CartItem!]!
    "Server-computed subtotal in minor units."
    subtotalMinor: Int!
    currency: String!
  }

  type OrderItem {
    id: ID!
    product: Product
    variantId: ID
    title: String!
    quantity: Int!
    unitPriceMinor: Int!
    lineTotalMinor: Int!
  }

  type Order {
    id: ID!
    store: Store
    storeId: ID!
    addressId: ID!
    "pending | confirmed | packed | shipped | delivered | cancelled | returned"
    status: String!
    items: [OrderItem!]!
    subtotalMinor: Int!
    shippingChargeMinor: Int!
    totalMinor: Int!
    currency: String!
    paymentMethodCode: String!
    "pending | pending_collection | paid | collected | failed | refunded"
    paymentStatus: String!
    createdAt: String!
  }

  type PaymentMethod {
    code: String!
    displayName: String!
    "cod | online"
    kind: String!
    isEnabled: Boolean!
  }

  type Payment {
    id: ID!
    orderId: ID!
    methodCode: String!
    status: String!
    "Server-side amount in minor units (order total / COD to collect)."
    amountMinor: Int!
    currency: String!
  }

  type ShipmentHistoryEntry {
    fromStatus: String
    toStatus: String!
    note: String
    createdAt: String!
  }

  type Shipment {
    id: ID!
    order: Order
    orderId: ID!
    storeId: ID!
    "created | picked_up | in_transit | out_for_delivery | delivered | failed | returned"
    status: String!
    recipientName: String!
    """
    Customer phone. For the assigned delivery person it is masked except
    while the shipment is out_for_delivery; customer/store see it in full.
    """
    customerPhone: String!
    city: String!
    district: String!
    "COD amount to collect, minor units, set by the order flow."
    codAmountMinor: Int!
    currency: String!
    history: [ShipmentHistoryEntry!]!
  }

  "IDs + quantities only - never a price."
  input CartItemInput {
    productId: ID!
    variantId: ID
    quantity: Int!
  }

  """
  Checkout input. Items come from the signed-in cart when items is
  omitted; when given, they are product IDs + quantities only. There is
  deliberately NO price/total/amount field: the server re-reads prices,
  quotes delivery and computes the total.
  """
  input CheckoutInput {
    addressId: ID!
    paymentMethodCode: String!
    idempotencyKey: String!
    items: [CartItemInput!]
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
    # Phase 2 (all permission-gated, see src/auth/permissions.ts)
    "Signed-in customer's cart (cart:read, self)."
    myCart: Cart!
    "Own orders, paginated (order:read, self)."
    myOrders(first: Int = 20, offset: Int = 0): [Order!]!
    "One order: own order, or an order of a store the caller belongs to."
    order(id: ID!): Order
    "Seller view: orders of one store (order:read, store-scoped)."
    storeOrders(storeId: ID!, first: Int = 20, offset: Int = 0): [Order!]!
    "Enabled payment methods, e.g. COD (payment:read)."
    paymentMethods: [PaymentMethod!]!
    "Own shipments / tracking list (shipping:read, self)."
    myShipments(first: Int = 20, offset: Int = 0): [Shipment!]!
    "One shipment with tracking history: customer, assigned delivery person, or store member."
    shipment(id: ID!): Shipment
    "Delivery person: ONLY shipments assigned to them (delivery:read_own, self)."
    myDeliveries(first: Int = 20, offset: Int = 0): [Shipment!]!
  }

  type Mutation {
    register(email: String!, password: String!, displayName: String!): AuthPayload!
    login(email: String!, password: String!): AuthPayload!
    refreshToken(refreshToken: String!): AuthPayload!
    "Revoke a refresh token (public, like refreshToken)."
    logout(refreshToken: String!): Boolean!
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
    # Phase 2 cart (cart:write, self). Guest carts live client-side and
    # merge into the account cart at login via mergeGuestCart.
    addToCart(productId: ID!, variantId: ID, quantity: Int!): Cart!
    updateCartItem(itemId: ID!, quantity: Int!): Cart!
    removeCartItem(itemId: ID!): Cart!
    mergeGuestCart(items: [CartItemInput!]!): Cart!
    """
    Place an order from the cart (or IDs+quantities). No price fields exist.
    Returns the first order; use checkoutMultiStore when the cart may span
    multiple stores so no per-store order is hidden.
    """
    checkout(input: CheckoutInput!): Order!
    "Multi-store checkout: every per-store order, grouped by checkoutId."
    checkoutMultiStore(input: CheckoutInput!): CheckoutResult!
    "Seller: advance an order's status (order:update_status, store-scoped)."
    updateOrderStatus(id: ID!, storeId: ID!, status: String!): Order!
    "Customer cancels own pending/confirmed order (or store member cancels)."
    cancelOrder(id: ID!): Order!
    "Start payment for an own order; amount is the server-side order total."
    initiatePayment(orderId: ID!, methodCode: String!, idempotencyKey: String!): Payment!
    "Delivery person / finance confirms COD cash collected for a shipment."
    confirmCodCollection(shipmentId: ID!): Payment!
    "Assigned delivery person or store member advances shipment status."
    updateShipmentStatus(id: ID!, status: String!): Shipment!
  }
`;
