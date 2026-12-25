import DataLoader from "dataloader";
import type { ProductDTO, ServiceClients, StoreDTO, UserDTO } from "../clients/grpc-clients.js";

// Per-request DataLoaders: batch and cache entity lookups within one
// GraphQL request, eliminating N+1 gRPC calls (e.g. a product list where
// every product resolves its store). Create fresh loaders per request -
// never share across requests (would leak data between users).
export interface Loaders {
  storeById: DataLoader<string, StoreDTO | null>;
  productById: DataLoader<string, ProductDTO | null>;
  userById: DataLoader<string, UserDTO | null>;
}

export function createLoaders(clients: ServiceClients): Loaders {
  return {
    storeById: new DataLoader((ids) => clients.stores.getStores(ids)),
    productById: new DataLoader((ids) => clients.products.getProducts(ids)),
    userById: new DataLoader((ids) => clients.users.getUsers(ids)),
  };
}
