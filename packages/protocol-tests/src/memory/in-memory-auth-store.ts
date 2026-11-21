import type {
  AuthCodeRecord,
  AuthStore,
  OidcJtiRecord,
  TokenGrants,
  TokenRecord,
  TrustedPublisherRecord,
} from "@minpm/storage-ports";

/**
 * Reference implementation of the AuthStore contract. `add` and `addTrustedPublisher` are test helpers that stand in for the operator CLI's D1 writes.
 */
export class InMemoryAuthStore implements AuthStore {
  readonly #tokens = new Map<string, TokenRecord>();
  readonly #codes = new Map<string, AuthCodeRecord>();
  readonly #publishers: TrustedPublisherRecord[] = [];
  readonly #jtis = new Map<string, OidcJtiRecord>();
  #nextPublisherId = 1;

  async findTokenByPublicId(publicId: string): Promise<TokenRecord | null> {
    const record = this.#tokens.get(publicId);
    return record === undefined ? null : structuredClone(record);
  }

  async insertToken(record: TokenRecord): Promise<void> {
    if (this.#tokens.has(record.publicId)) {
      throw new Error(`token ${record.publicId} already exists`);
    }
    this.#tokens.set(record.publicId, normalized(record));
  }

  async saveAuthCode(record: AuthCodeRecord): Promise<void> {
    for (const [hash, code] of this.#codes) {
      if (code.expiresAt.getTime() <= record.createdAt.getTime()) {
        this.#codes.delete(hash);
      }
    }
    if (this.#codes.has(record.codeHash)) {
      throw new Error("auth code already exists");
    }
    this.#codes.set(record.codeHash, structuredClone(record));
  }

  async takeAuthCode(codeHash: string): Promise<AuthCodeRecord | null> {
    const record = this.#codes.get(codeHash);
    if (record === undefined) {
      return null;
    }
    this.#codes.delete(codeHash);
    return record;
  }

  async findTrustedPublishers(packageName: string): Promise<TrustedPublisherRecord[]> {
    return this.#publishers.filter((p) => p.packageName === packageName).map((p) => structuredClone(p));
  }

  async useOidcJti(record: OidcJtiRecord): Promise<boolean> {
    for (const [key, used] of this.#jtis) {
      if (used.expiresAt.getTime() <= record.usedAt.getTime()) {
        this.#jtis.delete(key);
      }
    }
    const key = JSON.stringify([record.issuer, record.jti]);
    if (this.#jtis.has(key)) {
      return false;
    }
    this.#jtis.set(key, structuredClone(record));
    return true;
  }

  async purgeExpiredOidcTokens(expiresBefore: Date): Promise<number> {
    let removed = 0;
    for (const [publicId, token] of this.#tokens) {
      if (token.issuedVia === "oidc" && token.expiresAt.getTime() <= expiresBefore.getTime()) {
        this.#tokens.delete(publicId);
        removed += 1;
      }
    }
    return removed;
  }

  async add(record: TokenRecord): Promise<void> {
    this.#tokens.set(record.publicId, normalized(record));
  }

  /** Records the policy and returns the assigned id. */
  addTrustedPublisher(record: Omit<TrustedPublisherRecord, "id">): TrustedPublisherRecord {
    const stored = { ...structuredClone(record), id: this.#nextPublisherId++ };
    this.#publishers.push(stored);
    return structuredClone(stored);
  }
}

/** Sorts each grants list without duplicates, as the contract requires. */
function normalized(record: TokenRecord): TokenRecord {
  const copy = structuredClone(record);
  if (copy.grants !== null) {
    copy.grants = sortedGrants(copy.grants);
  }
  return copy;
}

function sortedGrants(grants: TokenGrants): TokenGrants {
  return { scopes: [...new Set(grants.scopes)].sort(), packages: [...new Set(grants.packages)].sort() };
}
