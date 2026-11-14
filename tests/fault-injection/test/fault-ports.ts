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

/** 실패 주입 규칙. `once`면 한 번만 실패하고 이후 호출은 위임한다. */
interface Fault {
  error: Error;
  once: boolean;
}

/** 지정한 메서드 호출을 실패시키는 설정과 호출 횟수 기록. */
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

  /** 호출을 기록하고, 실패가 걸려 있으면 그 오류를 던진다. */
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

/** 메서드 호출을 실패시킬 수 있는 BlobStore. `putIfAbsent`를 실패시키면 R2 write 실패다(쓰기 전에 던진다). */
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
 * `commitVersion`에 두 종류의 실패를 걸 수 있는 MetadataStore.
 * - `failBefore`: 내부 호출 전에 실패한다 (D1 commit 실패. 상태 변화 없음).
 * - `failAfter`: 내부 호출이 성공한 뒤 실패한다 (커밋은 됐지만 응답이 끊김).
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
