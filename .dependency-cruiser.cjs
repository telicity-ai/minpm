/**
 * 계층 구조를 기계적으로 강제한다. `bun run deps`(= `bun run check`에 포함)로 실행한다.
 * 계층 설명과 그림은 docs/architecture.md, 규칙을 바꾸는 방법은 CLAUDE.md "구조 규칙"을 본다.
 *
 *   apps/worker, apps/cli          컨트롤러·진입점 (HTTP, CLI)
 *   registry-core/usecases         동작 (publish, resolve, tags)
 *   registry-core/domain           순수 규칙 (이름, 경로, tarball, 정책)
 *   storage-ports                  포트 (BlobStore, MetadataStore)
 *   storage-r2, metadata-d1        어댑터 (포트 구현)
 *
 * 의존은 바깥에서 안쪽으로만 향한다: apps → usecases → domain, usecases → ports ← adapters.
 * 구체 어댑터는 apps/worker/src/deps.ts에서만 조립한다.
 *
 * @type {import('dependency-cruiser').IConfiguration}
 */
const CORE = "^packages/registry-core/";
const DOMAIN = "^packages/registry-core/src/domain/";
const USECASES = "^packages/registry-core/src/usecases/";
const CORE_ENTRY = "^packages/registry-core/src/index\\.ts$";
const PORTS = "^packages/storage-ports/src/";
const ADAPTERS = "^packages/(storage-r2|metadata-d1)/";
const WORKER_SRC = "^apps/worker/src/";
const TESTS = "(^|/)test/";
const OPERATOR_SQL = "^packages/metadata-d1/src/(token|trust)-sql\\.ts$";
const TEST_SUPPORT = "^packages/protocol-tests/src/(memory|contract)/";

module.exports = {
  forbidden: [
    // ── 계층 ──────────────────────────────────────────────────────────────
    {
      name: "domain-is-pure",
      comment:
        "domain은 가장 안쪽 계층이다. domain 안의 파일과 이름 검증 라이브러리 외에는 import하지 않는다. " +
        "usecases, 포트, 어댑터, 앱, Node 내장 모듈에 의존하면 도메인 규칙을 저장소·런타임과 따로 테스트할 수 없다.",
      severity: "error",
      from: { path: DOMAIN },
      to: { pathNot: [DOMAIN, "node_modules/validate-npm-package-name/"] },
    },
    {
      name: "usecases-depend-inward-only",
      comment: "usecases는 domain과 storage-ports(포트)만 안다. 구체 어댑터(R2/D1)나 앱을 import하지 않는다.",
      severity: "error",
      from: { path: USECASES },
      to: { pathNot: [USECASES, DOMAIN, PORTS] },
    },
    {
      name: "core-internals-no-barrel",
      comment: "registry-core 내부는 공개 API(index.ts)를 거치지 않고 서로 직접 import한다. 거치면 순환이 생긴다.",
      severity: "error",
      from: { path: "^packages/registry-core/src/(domain|usecases)/" },
      to: { path: CORE_ENTRY },
    },
    {
      name: "core-public-api-only",
      comment:
        "registry-core 밖에서는 패키지 공개 API(`@minpm/registry-core`, index.ts)로만 import한다. " +
        "domain/usecases 파일을 직접 가져가면 내부 구조를 바꿀 수 없다.",
      severity: "error",
      from: { pathNot: CORE },
      to: { path: "^packages/registry-core/src/", pathNot: CORE_ENTRY },
    },
    {
      name: "ports-are-self-contained",
      comment:
        "storage-ports는 계약만 정의한다. 다른 워크스페이스 패키지, npm 패키지, Node 내장 모듈에 의존하지 않는다.",
      severity: "error",
      from: { path: PORTS },
      to: { pathNot: PORTS },
    },
    {
      name: "adapters-implement-ports-only",
      comment:
        "어댑터(storage-r2, metadata-d1)는 포트만 구현한다. registry-core, 앱, 다른 어댑터를 알면 의존 방향이 뒤집힌다.",
      severity: "error",
      // $1: from에서 캡처한 어댑터 이름. 자기 자신과 포트만 허용하고 다른 어댑터는 막는다.
      from: { path: "^packages/(storage-r2|metadata-d1)/src/" },
      to: { pathNot: ["^packages/$1/src/", PORTS] },
    },
    {
      name: "composition-root-only",
      comment:
        "구체 어댑터는 apps/worker/src/deps.ts에서만 조립한다 (CLAUDE.md, spec §2.3). " +
        "다른 곳에서 R2/D1 어댑터를 import하면 usecases가 저장소에 묶인다.",
      severity: "error",
      from: { pathNot: ["^apps/worker/src/deps\\.ts$", ADAPTERS, TESTS] },
      // token-sql·trust-sql은 운영자 CLI가 `@minpm/metadata-d1/token-sql`·`/trust-sql`로 가져가는 순수 SQL 문자열 함수다.
      // 어댑터 클래스가 아니다.
      to: { path: ADAPTERS, pathNot: OPERATOR_SQL },
    },
    {
      name: "test-support-uses-ports-only",
      comment:
        "protocol-tests의 in-memory 구현과 계약 스위트는 포트(storage-ports)와 vitest만 안다. registry-core나 어댑터를 알면 " +
        "usecase 테스트와 어댑터 테스트가 서로 순환하고, 계약이 구현에 끌려간다.",
      severity: "error",
      from: { path: TEST_SUPPORT },
      to: { pathNot: [TEST_SUPPORT, PORTS, "node_modules/vitest/", "node_modules/@vitest/"] },
    },
    {
      name: "production-must-not-import-test-support",
      comment: "in-memory 구현과 계약 스위트는 테스트 지원용이다. 배포되는 src가 가져가면 안 된다.",
      severity: "error",
      from: { path: "^(apps|packages)/[^/]+/src/", pathNot: TEST_SUPPORT },
      to: { path: TEST_SUPPORT },
    },

    // ── apps/worker 내부 ───────────────────────────────────────────────────
    {
      name: "worker-routing-is-thin",
      comment:
        "routing/은 경로 정규화와 라우트 선언 → Hono 앱 변환만 한다. 패키지 이름 해석은 registry-core의 도메인 규칙을 쓰고, " +
        "핸들러(routes/)나 어댑터(deps.ts)를 알지 않는다. 어댑터 조립은 app.ts가 팩토리로 넘긴다.",
      severity: "error",
      from: { path: `${WORKER_SRC}routing/` },
      to: { pathNot: [`${WORKER_SRC}routing/`, CORE_ENTRY, `${WORKER_SRC}(context|http)\\.ts$`, "node_modules/hono/"] },
    },
    {
      name: "worker-handlers-do-not-call-up",
      comment:
        "routes/ 핸들러는 app.ts(분기)와 deps.ts, index.ts, routing/, 라우트 테이블(routes/index.ts)을 import하지 않는다. " +
        "순환과 인증 게이트 우회를 막는다.",
      severity: "error",
      from: { path: `${WORKER_SRC}routes/`, pathNot: `${WORKER_SRC}routes/index\\.ts$` },
      to: { path: [`${WORKER_SRC}(app|deps|index)\\.ts$`, `${WORKER_SRC}routing/`, `${WORKER_SRC}routes/index\\.ts$`] },
    },
    {
      name: "worker-route-table-is-wiring-only",
      comment:
        "routes/index.ts는 라우트 선언(경로·권한·핸들러 연결)만 한다. 핸들러와 RouteDef 타입 외에는 import하지 않는다.",
      severity: "error",
      from: { path: `${WORKER_SRC}routes/index\\.ts$` },
      to: { pathNot: [`${WORKER_SRC}routes/`, `${WORKER_SRC}routing/define\\.ts$`] },
    },
    {
      name: "worker-routes-assembled-in-app-only",
      comment:
        "라우트 테이블은 app.ts에서만 Hono 앱으로 조립한다. 다른 곳이 가져가면 권한 선언이 없는 앱이 생길 수 있다.",
      severity: "error",
      from: { pathNot: [`${WORKER_SRC}app\\.ts$`, `${WORKER_SRC}routes/index\\.ts$`, TESTS] },
      to: { path: `${WORKER_SRC}routes/index\\.ts$` },
    },

    // ── 일반 위생 ──────────────────────────────────────────────────────────
    {
      name: "no-circular",
      comment: "순환 의존은 계층을 무너뜨린다.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "src-must-not-import-tests",
      comment: "프로덕션 코드가 테스트 파일을 import하면 안 된다.",
      severity: "error",
      from: { path: "^(apps|packages)/[^/]+/src/" },
      to: { path: TESTS },
    },
    {
      name: "no-undeclared-deps",
      comment:
        "자기 package.json에 선언하지 않은 npm 패키지를 import하면 안 된다 (bunfig.toml의 isolated linker가 설치로도 막는다).",
      severity: "error",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      name: "no-dev-deps-in-src",
      comment: "배포되는 src가 devDependencies를 import하면 안 된다.",
      severity: "error",
      from: { path: "^(apps|packages)/[^/]+/src/", pathNot: TESTS },
      to: { dependencyTypes: ["npm-dev"] },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // 저장소의 빌드 산출물만 제외한다. `dist/`를 넓게 제외하면 vitest/dist/ 같은 npm 패키지 진입점까지 사라져
    // 해당 패키지를 import해도 위 규칙이 보지 못한다.
    exclude: { path: "^(apps|packages|tests)/[^/]+/(dist|\\.wrangler)/|worker-configuration\\.d\\.ts$" },
    // dependency-cruiser는 아직 TypeScript 7을 지원하지 않아 tsc 파서는 소스를 하나도 읽지 못한다(0 modules).
    // swc 파서를 쓴다. 지원 범위가 TypeScript 7 이상으로 넓어지면 tsc 파서로 되돌린다.
    parser: "swc",
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["module", "main", "types"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
