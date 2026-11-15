import { authStoreContract, blobStoreContract, metadataStoreContract } from "../src/contract/index.ts";
import { InMemoryAuthStore, InMemoryBlobStore, InMemoryMetadataStore } from "../src/memory/index.ts";

blobStoreContract("in-memory", () => new InMemoryBlobStore());
metadataStoreContract("in-memory", () => new InMemoryMetadataStore());
authStoreContract("in-memory", () => {
  const store = new InMemoryAuthStore();
  return {
    store,
    seed: (record) => store.add(record),
    seedTrustedPublisher: async (record) => store.addTrustedPublisher(record).id,
  };
});
