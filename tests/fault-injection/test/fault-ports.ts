import type {
  BlobAttrs,
  BlobStore,
  MetadataStore,
  PackageMetadata,
  PublishCommit,
  PublishReservation,
  PutResult,
  Reservation,
  TagUpdate,
  VersionRecord,
} from "@minpm/storage-ports";

/** Fault-injection rule. `once` fails a single call, then later calls are delegated. */
interface Fault {
  error: Error;
  once: boolean;
}

/** Config that fails selected method calls, plus a call-count record. */
class FaultPlan<M extends string> {
  readonly calls = new Map<M, number>();
  readonly #faults = new Map<M, Fault>();

  count(method: M): number {
    return this.calls.get(method) ?? 0;
  }

  failWith(method: M, error: Error, options: { once?: boolean } = {}): void {
    this.#faults.set(method, { error, once: options.once ?? true });
  }

  clear(method: M): void {
    this.#faults.delete(method);
  }

  /** Records the call and throws the armed error, if any. */
  hit(method: M): void {
    this.calls.set(method, this.count(method) + 1);
    const fault = this.#faults.get(method);
    if (fault) {
      if (fault.once) {
        this.#faults.delete(method);
      }
      throw fault.error;
    }
  }
}

type BlobMethod = "putIfAbsent" | "get" | "head" | "delete";

/** BlobStore that can fail method calls. Failing `putIfAbsent` is an R2 write failure (thrown before the write). */
export class FaultyBlobStore implements BlobStore {
  readonly plan = new FaultPlan<BlobMethod>();

  constructor(private readonly inner: BlobStore) {}

  putIfAbsent(key: string, body: Uint8Array, attrs: BlobAttrs): Promise<PutResult> {
    return this.#run("putIfAbsent", () => this.inner.putIfAbsent(key, body, attrs));
  }

  get(key: string, range?: Parameters<BlobStore["get"]>[1]) {
    return this.#run("get", () => this.inner.get(key, range));
  }

  head(key: string) {
    return this.#run("head", () => this.inner.head(key));
  }

  delete(key: string) {
    return this.#run("delete", () => this.inner.delete(key));
  }

  async #run<T>(method: BlobMethod, call: () => Promise<T>): Promise<T> {
    this.plan.hit(method);
    return call();
  }
}

type MetadataMethod = "reserveVersion" | "commitVersion" | "resolvePackage" | "resolveVersion" | "updateTag";

/**
 * MetadataStore that can arm two kinds of failure on `commitVersion`.
 * - `failBefore`: fails before the inner call (D1 commit failure. No state change).
 * - `failAfter`: fails after the inner call succeeds (committed, but the response was dropped).
 */
export class FaultyMetadataStore implements MetadataStore {
  readonly plan = new FaultPlan<MetadataMethod>();
  readonly #after = new Map<MetadataMethod, Fault>();

  constructor(private readonly inner: MetadataStore) {}

  failBefore(method: MetadataMethod, error: Error, options: { once?: boolean } = {}): void {
    this.plan.failWith(method, error, options);
  }

  failAfter(method: MetadataMethod, error: Error, options: { once?: boolean } = {}): void {
    this.#after.set(method, { error, once: options.once ?? true });
  }

  reserveVersion(input: PublishReservation): Promise<Reservation> {
    return this.#run("reserveVersion", () => this.inner.reserveVersion(input));
  }

  commitVersion(input: PublishCommit): Promise<void> {
    return this.#run("commitVersion", () => this.inner.commitVersion(input));
  }

  resolvePackage(name: string): Promise<PackageMetadata | null> {
    return this.#run("resolvePackage", () => this.inner.resolvePackage(name));
  }

  resolveVersion(name: string, version: string): Promise<VersionRecord | null> {
    return this.#run("resolveVersion", () => this.inner.resolveVersion(name, version));
  }

  updateTag(input: TagUpdate): Promise<void> {
    return this.#run("updateTag", () => this.inner.updateTag(input));
  }

  async #run<T>(method: MetadataMethod, call: () => Promise<T>): Promise<T> {
    this.plan.hit(method);
    const result = await call();
    const fault = this.#after.get(method);
    if (fault) {
      if (fault.once) {
        this.#after.delete(method);
      }
      throw fault.error;
    }
    return result;
  }
}
