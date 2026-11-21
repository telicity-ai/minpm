/**
 * Mechanically enforces the layering. Run via `bun run deps` (included in `bun run check`).
 * The layering and diagram are in docs/architecture.md. To change a rule, see CLAUDE.md "Structure rules".
 *
 *   apps/worker, apps/cli          controllers and entry points (HTTP, CLI)
 *   registry-core/usecases         behavior (publish, resolve, tags)
 *   registry-core/domain           pure rules (names, paths, tarball, policy)
 *   storage-ports                  ports (BlobStore, MetadataStore)
 *   storage-r2, metadata-d1        adapters (port implementations)
 *
 * Dependencies point only from the outside inward: apps → usecases → domain, usecases → ports ← adapters.
 * Concrete adapters are composed only in apps/worker/src/deps.ts.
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
    // ── layers ────────────────────────────────────────────────────────────
    {
      name: "domain-is-pure",
      comment:
        "domain is the innermost layer. It imports nothing except files inside domain and the package-name validation library. " +
        "Depending on usecases, ports, adapters, apps, or Node built-ins would make domain rules untestable apart from storage and the runtime.",
      severity: "error",
      from: { path: DOMAIN },
      to: { pathNot: [DOMAIN, "node_modules/validate-npm-package-name/"] },
    },
    {
      name: "usecases-depend-inward-only",
      comment:
        "usecases know only domain and storage-ports (the ports). They do not import concrete adapters (R2/D1) or apps.",
      severity: "error",
      from: { path: USECASES },
      to: { pathNot: [USECASES, DOMAIN, PORTS] },
    },
    {
      name: "core-internals-no-barrel",
      comment:
        "Inside registry-core, modules import each other directly and do not go through the public API (index.ts). Going through it creates a cycle.",
      severity: "error",
      from: { path: "^packages/registry-core/src/(domain|usecases)/" },
      to: { path: CORE_ENTRY },
    },
    {
      name: "core-public-api-only",
      comment:
        "Outside registry-core, import only the package public API (`@minpm/registry-core`, index.ts). " +
        "Importing domain or usecases files directly locks the internal structure in place.",
      severity: "error",
      from: { pathNot: CORE },
      to: { path: "^packages/registry-core/src/", pathNot: CORE_ENTRY },
    },
    {
      name: "ports-are-self-contained",
      comment:
        "storage-ports defines contracts only. It depends on no other workspace package, npm package, or Node built-in.",
      severity: "error",
      from: { path: PORTS },
      to: { pathNot: PORTS },
    },
    {
      name: "adapters-implement-ports-only",
      comment:
        "Adapters (storage-r2, metadata-d1) implement ports only. Knowing registry-core, an app, or another adapter reverses the dependency direction.",
      severity: "error",
      // $1: adapter name captured from `from`. Allow only itself and the ports; block other adapters.
      from: { path: "^packages/(storage-r2|metadata-d1)/src/" },
      to: { pathNot: ["^packages/$1/src/", PORTS] },
    },
    {
      name: "composition-root-only",
      comment:
        "Concrete adapters are composed only in apps/worker/src/deps.ts (CLAUDE.md, spec §2.3). " +
        "Importing an R2/D1 adapter anywhere else ties usecases to storage.",
      severity: "error",
      from: { pathNot: ["^apps/worker/src/deps\\.ts$", ADAPTERS, TESTS] },
      // token-sql and trust-sql are pure SQL-string functions the operator CLI imports as
      // `@minpm/metadata-d1/token-sql` and `/trust-sql`. They are not adapter classes.
      to: { path: ADAPTERS, pathNot: OPERATOR_SQL },
    },
    {
      name: "test-support-uses-ports-only",
      comment:
        "The in-memory implementations and contract suite in protocol-tests know only the ports (storage-ports) and vitest. Knowing registry-core or an adapter " +
        "makes usecase tests and adapter tests cycle through each other, and the contract gets pulled along by the implementation.",
      severity: "error",
      from: { path: TEST_SUPPORT },
      to: { pathNot: [TEST_SUPPORT, PORTS, "node_modules/vitest/", "node_modules/@vitest/"] },
    },
    {
      name: "production-must-not-import-test-support",
      comment: "The in-memory implementations and contract suite are test support. Deployed src must not import them.",
      severity: "error",
      from: { path: "^(apps|packages)/[^/]+/src/", pathNot: TEST_SUPPORT },
      to: { path: TEST_SUPPORT },
    },

    // ── apps/worker internals ─────────────────────────────────────────────
    {
      name: "worker-routing-is-thin",
      comment:
        "routing/ only normalizes paths and turns route declarations into a Hono app. Package-name parsing uses registry-core's domain rules, " +
        "and it does not know the handlers (routes/) or the adapters (deps.ts). app.ts passes adapter composition in as a factory.",
      severity: "error",
      from: { path: `${WORKER_SRC}routing/` },
      to: { pathNot: [`${WORKER_SRC}routing/`, CORE_ENTRY, `${WORKER_SRC}(context|http)\\.ts$`, "node_modules/hono/"] },
    },
    {
      name: "worker-handlers-do-not-call-up",
      comment:
        "routes/ handlers do not import app.ts (dispatch), deps.ts, index.ts, routing/, or the route table (routes/index.ts). " +
        "That prevents cycles and bypassing the auth gate.",
      severity: "error",
      from: { path: `${WORKER_SRC}routes/`, pathNot: `${WORKER_SRC}routes/index\\.ts$` },
      to: { path: [`${WORKER_SRC}(app|deps|index)\\.ts$`, `${WORKER_SRC}routing/`, `${WORKER_SRC}routes/index\\.ts$`] },
    },
    {
      name: "worker-route-table-is-wiring-only",
      comment:
        "routes/index.ts only declares routes (path, permission, and handler wiring). It imports nothing except the handlers and the RouteDef type.",
      severity: "error",
      from: { path: `${WORKER_SRC}routes/index\\.ts$` },
      to: { pathNot: [`${WORKER_SRC}routes/`, `${WORKER_SRC}routing/define\\.ts$`] },
    },
    {
      name: "worker-routes-assembled-in-app-only",
      comment:
        "The route table is assembled into a Hono app only in app.ts. Importing it elsewhere can produce an app with no permission declarations.",
      severity: "error",
      from: { pathNot: [`${WORKER_SRC}app\\.ts$`, `${WORKER_SRC}routes/index\\.ts$`, TESTS] },
      to: { path: `${WORKER_SRC}routes/index\\.ts$` },
    },

    // ── general hygiene ───────────────────────────────────────────────────
    {
      name: "no-circular",
      comment: "A circular dependency collapses the layering.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "src-must-not-import-tests",
      comment: "Production code must not import test files.",
      severity: "error",
      from: { path: "^(apps|packages)/[^/]+/src/" },
      to: { path: TESTS },
    },
    {
      name: "no-undeclared-deps",
      comment:
        "Do not import an npm package that is not declared in this package's own package.json (the isolated linker in bunfig.toml also blocks this at install time).",
      severity: "error",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg", "npm-unknown"] },
    },
    {
      name: "no-dev-deps-in-src",
      comment: "Deployed src must not import devDependencies.",
      severity: "error",
      from: { path: "^(apps|packages)/[^/]+/src/", pathNot: TESTS },
      to: { dependencyTypes: ["npm-dev"] },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // Exclude only this repo's build output. A broad `dist/` exclude would also drop npm package entry points such as vitest/dist/,
    // and the rules above would not see an import of that package.
    exclude: { path: "^(apps|packages|tests)/[^/]+/(dist|\\.wrangler)/|worker-configuration\\.d\\.ts$" },
    // dependency-cruiser does not support TypeScript 7 yet, so the tsc parser reads no source (0 modules).
    // Use the swc parser. Switch back to the tsc parser once support covers TypeScript 7 or later.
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
