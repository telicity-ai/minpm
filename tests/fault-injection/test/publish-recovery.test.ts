import { createMemoryPorts } from "@minpm/protocol-tests/memory";
import { type PackageName, parsePackageName, publish, RegistryError, STAGING_LEASE_MS } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { FaultyBlobStore, FaultyMetadataStore } from "./fault-ports.ts";
import { buildPublishBody, buildTarball, sha1Hex, sha512Integrity } from "./publish-fixture.ts";

const NAME = "@acme/ui";
const T0 = new Date("2026-01-01T00:00:00.000Z");

const parsed = parsePackageName(NAME, "publish");
if (!parsed.ok) {
  throw new Error(`fixture name is invalid: ${parsed.errors.join(", ")}`);
}
const pkg: PackageName = parsed.value;

/** 테스트마다 새 포트·새 시계를 만든다. 시계는 `advance()`로만 움직인다. */
function setup() {
  const ports = createMemoryPorts();
  const blobs = new FaultyBlobStore(ports.blobs);
  const metadata = new FaultyMetadataStore(ports.metadata);
  let current = T0.getTime();
  const deps = { blobs, metadata, now: () => new Date(current) };
  return {
    deps,
    blobs,
    metadata,
    /** 실제 저장된 blob 키(래퍼를 거치지 않는다) */
    storedKeys: () => ports.blobs.keys(),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

async function request(version: string, content = "{}") {
  const tarball = await buildTarball([{ path: "package/package.json", content }]);
  const body = await buildPublishBody({ name: NAME, version, tarball });
  return { tarball, input: { pkg, body } };
}

/** 거부된 오류를 돌려준다. 성공하면 테스트를 실패시킨다. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("publish was expected to reject");
    },
    (error: unknown) => error,
  );
}

/** RegistryError의 상태 코드. 다른 오류면 -1. */
function statusOf(error: unknown): number {
  return error instanceof RegistryError ? error.status : -1;
}

/** 조회 결과의 AVAILABLE 버전 목록 */
async function availableVersions(env: ReturnType<typeof setup>): Promise<string[]> {
  const found = await env.deps.metadata.resolvePackage(NAME);
  return found ? found.versions.map((v) => v.version) : [];
}

/** 게시 트랜잭션 장애와 복구 (§5.2, §10.2, NFR-02). */
describe("publish concurrency", () => {
  it("같은 package@version 동시 publish 100회에서 AVAILABLE은 1개만 생긴다 (INV-1)", async () => {
    const env = setup();
    const { input } = await request("1.0.0");

    const results = await Promise.allSettled(Array.from({ length: 100 }, () => publish(env.deps, input)));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(99);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(RegistryError);
      expect(statusOf(r.reason)).toBe(409);
    }
    const found = await env.deps.metadata.resolvePackage(NAME);
    expect(found?.versions).toHaveLength(1);
    expect(found?.distTags).toEqual({ latest: "1.0.0" });
    expect(env.storedKeys()).toHaveLength(1);
  });

  it("내용이 다른 tarball 100개로 동시 publish해도 AVAILABLE과 blob은 1개이고 승자의 것이다 (INV-1)", async () => {
    const env = setup();
    const requests = await Promise.all(Array.from({ length: 100 }, (_, i) => request("1.0.0", `{"i":${i}}`)));

    const results = await Promise.allSettled(requests.map((r) => publish(env.deps, r.input)));

    const winners = results.flatMap((r, i) => (r.status === "fulfilled" ? [i] : []));
    expect(winners).toHaveLength(1);
    for (const r of results) {
      if (r.status === "rejected") {
        expect(statusOf(r.reason)).toBe(409);
      }
    }
    const winner = requests[winners[0] as number];
    const integrity = await sha512Integrity(winner?.tarball as Uint8Array);
    const found = await env.deps.metadata.resolvePackage(NAME);
    expect(found?.versions).toHaveLength(1);
    expect(found?.versions[0]?.blob.integrity).toBe(integrity);
    expect(env.storedKeys()).toEqual([found?.versions[0]?.blob.key]);
  });
});

describe("failure points (§5.2)", () => {
  it("검증 또는 예약 실패 → 4xx/409, R2 기록 없음", async () => {
    const env = setup();

    // 검증 실패: tarball 경로 이탈, 이름 불일치
    const escaping = await buildTarball([{ path: "package/../evil.js", content: "x" }]);
    const escapeBody = await buildPublishBody({ name: NAME, version: "1.0.0", tarball: escaping });
    const mismatchBody = await buildPublishBody({ name: "@acme/other", version: "1.0.0" });
    for (const body of [escapeBody, mismatchBody]) {
      const error = await rejection(publish(env.deps, { pkg, body }));
      expect(statusOf(error)).toBe(400);
    }
    expect(env.blobs.plan.count("putIfAbsent")).toBe(0);
    expect(env.metadata.plan.count("reserveVersion")).toBe(0);
    expect(env.storedKeys()).toEqual([]);
    expect(await env.deps.metadata.resolvePackage(NAME)).toBeNull();

    // 예약 실패 1: 이미 AVAILABLE
    const first = await request("1.0.0", '{"n":1}');
    await publish(env.deps, first.input);
    expect(env.blobs.plan.count("putIfAbsent")).toBe(1);
    const again = await request("1.0.0", '{"n":2}');
    expect(statusOf(await rejection(publish(env.deps, again.input)))).toBe(409);
    expect(env.blobs.plan.count("putIfAbsent")).toBe(1);

    // 예약 실패 2: 임대가 유효한 STAGING (R2 write 실패로 남긴 행)
    env.blobs.plan.failWith("putIfAbsent", new Error("r2 down"));
    const staging = await request("2.0.0");
    await rejection(publish(env.deps, staging.input));
    expect(env.blobs.plan.count("putIfAbsent")).toBe(2);
    expect(statusOf(await rejection(publish(env.deps, staging.input)))).toBe(409);
    expect(env.blobs.plan.count("putIfAbsent")).toBe(2);
  });

  it("R2 write 실패 → 5xx, 임대 만료 후 재게시가 STAGING을 넘겨받는다 (FAILED 전이는 M3 reconcile)", async () => {
    const env = setup();
    const injected = new Error("r2 write failed");
    env.blobs.plan.failWith("putIfAbsent", injected);
    const { tarball, input } = await request("1.0.0");

    // 5xx: RegistryError가 아닌, 주입한 바로 그 오류
    const error = await rejection(publish(env.deps, input));
    expect(error).toBe(injected);
    expect(error).not.toBeInstanceOf(RegistryError);

    // 노출되지 않고 blob도 없다 (INV-2, INV-3)
    expect(await env.deps.metadata.resolveVersion(NAME, "1.0.0")).toBeNull();
    expect(await env.deps.metadata.resolvePackage(NAME)).toBeNull();
    expect(env.storedKeys()).toEqual([]);

    // 임대 중에는 같은 버전 재게시가 409
    expect(statusOf(await rejection(publish(env.deps, input)))).toBe(409);
    env.advance(STAGING_LEASE_MS - 1);
    expect(statusOf(await rejection(publish(env.deps, input)))).toBe(409);

    // 임대 만료 후에는 새 게시가 행을 넘겨받아 성공한다
    env.advance(1);
    await expect(publish(env.deps, input)).resolves.toMatchObject({ version: "1.0.0" });
    expect(await availableVersions(env)).toEqual(["1.0.0"]);
    const record = await env.deps.metadata.resolveVersion(NAME, "1.0.0");
    expect(record?.blob.integrity).toBe(await sha512Integrity(tarball));
    expect(env.storedKeys()).toHaveLength(1);
  });

  it("R2 완료 후 D1 commit 실패 → 5xx, 노출되지 않고 임대 만료 후 재게시가 이어받는다 (reconcile은 M3)", async () => {
    const env = setup();
    const injected = new Error("d1 commit failed");
    env.metadata.failBefore("commitVersion", injected);
    const { tarball, input } = await request("1.0.0");

    const error = await rejection(publish(env.deps, input));
    expect(error).toBe(injected);
    expect(error).not.toBeInstanceOf(RegistryError);

    // blob은 저장됐지만 버전은 노출되지 않는다 (INV-2, INV-3)
    expect(env.storedKeys()).toHaveLength(1);
    expect(await env.deps.metadata.resolveVersion(NAME, "1.0.0")).toBeNull();
    expect(await env.deps.metadata.resolvePackage(NAME)).toBeNull();

    // 임대 중에는 재게시가 409. blob을 다시 쓰지 않는다.
    expect(statusOf(await rejection(publish(env.deps, input)))).toBe(409);
    expect(env.blobs.plan.count("putIfAbsent")).toBe(1);

    // 임대 만료 후 재게시 성공. blob은 exists 경로로 재사용된다.
    env.advance(STAGING_LEASE_MS);
    await expect(publish(env.deps, input)).resolves.toMatchObject({ version: "1.0.0" });
    expect(env.blobs.plan.count("putIfAbsent")).toBe(2);
    expect(env.storedKeys()).toHaveLength(1);
    expect(await availableVersions(env)).toEqual(["1.0.0"]);
    expect((await env.deps.metadata.resolveVersion(NAME, "1.0.0"))?.blob.integrity).toBe(
      await sha512Integrity(tarball),
    );
  });

  it("동일 버전 재게시 → 409, 원본 버전 불변", async () => {
    const env = setup();
    const first = await request("1.0.0", '{"a":1}');
    await publish(env.deps, first.input);
    const before = await env.deps.metadata.resolveVersion(NAME, "1.0.0");
    const tagsBefore = (await env.deps.metadata.resolvePackage(NAME))?.distTags;
    env.advance(STAGING_LEASE_MS * 2);

    const second = await request("1.0.0", '{"a":2}');
    expect(statusOf(await rejection(publish(env.deps, second.input)))).toBe(409);

    const after = await env.deps.metadata.resolveVersion(NAME, "1.0.0");
    expect(after).toEqual(before);
    expect(after?.blob).toEqual({
      key: before?.blob.key,
      integrity: await sha512Integrity(first.tarball),
      shasum: await sha1Hex(first.tarball),
      sizeBytes: first.tarball.byteLength,
    });
    expect(after?.publishedAt).toEqual(before?.publishedAt);
    expect(env.storedKeys()).toEqual([before?.blob.key]);
    expect((await env.deps.metadata.resolvePackage(NAME))?.distTags).toEqual(tagsBefore);
  });

  it("commit 이후 응답 끊김 → 조회로 확인, overwrite 없음", async () => {
    const env = setup();
    const injected = new Error("connection reset after commit");
    env.metadata.failAfter("commitVersion", injected);
    const first = await request("1.0.0", '{"a":1}');

    const error = await rejection(publish(env.deps, first.input));
    expect(error).toBe(injected);
    expect(error).not.toBeInstanceOf(RegistryError);

    // 커밋은 됐으므로 조회하면 AVAILABLE이다
    const before = await env.deps.metadata.resolveVersion(NAME, "1.0.0");
    expect(before?.blob.integrity).toBe(await sha512Integrity(first.tarball));
    expect(await availableVersions(env)).toEqual(["1.0.0"]);
    expect((await env.deps.metadata.resolvePackage(NAME))?.distTags).toEqual({ latest: "1.0.0" });

    // 같은 본문 재시도 → 409, 값 불변
    expect(statusOf(await rejection(publish(env.deps, first.input)))).toBe(409);
    expect(await env.deps.metadata.resolveVersion(NAME, "1.0.0")).toEqual(before);

    // 임대가 만료된 뒤 다른 내용 재시도 → 409, 덮어쓰지 않음
    env.advance(STAGING_LEASE_MS * 2);
    const other = await request("1.0.0", '{"a":2}');
    expect(statusOf(await rejection(publish(env.deps, other.input)))).toBe(409);
    expect(await env.deps.metadata.resolveVersion(NAME, "1.0.0")).toEqual(before);
    expect(env.storedKeys()).toEqual([before?.blob.key]);
  });
});

describe("reconcile", () => {
  it.todo("R2 성공 후 Worker 중단 시 임대 만료 STAGING을 복구한다");
  it.todo("참조 확인 전에는 blob을 삭제하지 않는다 (INV-6)");
});
