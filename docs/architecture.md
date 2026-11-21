# Architecture

The further in a layer sits, the less it knows about the outside (storage, HTTP, runtime). Dependencies point only inward,
and [dependency-cruiser](../.dependency-cruiser.cjs) checks that direction in `bun run check` and in CI.

## Layers

```mermaid
flowchart TB
  subgraph apps["apps — controllers and entry points"]
    worker["worker<br/>HTTP, routing, auth gate"]
    cli["cli<br/>operator commands"]
  end
  subgraph core["registry-core"]
    usecases["usecases/<br/>publish · resolve · tags"]
    domain["domain/<br/>name · path · tarball · policy · limits · errors"]
  end
  ports["storage-ports<br/>BlobStore · MetadataStore"]
  subgraph adapters["adapters"]
    r2["storage-r2"]
    d1["metadata-d1"]
  end

  worker --> usecases
  cli --> domain
  usecases --> domain
  usecases --> ports
  r2 -. implements .-> ports
  d1 -. implements .-> ports
  worker -- "composed only in deps.ts" --> r2
  worker -- "composed only in deps.ts" --> d1
```

| Layer      | Where                        | Responsibility                                              | Allowed to know                              |
| ---------- | ---------------------------- | ----------------------------------------------------------- | -------------------------------------------- |
| Controller | `apps/worker`, `apps/cli`    | HTTP and CLI I/O, routing, auth gate                        | registry-core public API                     |
| Use case   | `registry-core/src/usecases` | Behavior such as publish, read, and dist-tag                | domain, storage-ports                        |
| Domain     | `registry-core/src/domain`   | Name, path, and tarball rules, authz policy, limits, errors | the same domain, the name-validation library |
| Port       | `storage-ports`              | Storage contracts (interfaces)                              | nothing                                      |
| Adapter    | `storage-r2`, `metadata-d1`  | Port implementations                                        | itself and storage-ports                     |

`registry-core` and `storage-ports` are runtime-neutral. They do not use Node built-in modules or Workers-only APIs.

## Package names are parsed in one place

The rules that read a name, validate it, and turn it into a path live only in `registry-core/src/domain`.
The worker only calls these functions. It does not interpret shapes such as `@`, `/`, and `-` itself.

| Concern                          | Owner                    | Notes                                                             |
| -------------------------------- | ------------------------ | ----------------------------------------------------------------- |
| Name validation, scope split     | `domain/package-name.ts` | Only `parsePackageName()` constructs a `PackageName` (brand type) |
| Split the name out of a URL path | `domain/package-path.ts` | `splitPackagePath()`, reserved segment `-`                        |
| Tarball path, filename, and URL  | `domain/tarball.ts`      | `tarballPath()` is the inverse of `splitPackagePath()`            |
| Scope allow decision             | `domain/policy.ts`       | `isInScope()`                                                     |

The side that builds a path and the side that reads one must be inverses of each other, so
[package-path.test.ts](../packages/registry-core/test/domain/package-path.test.ts) checks the round trip.

## How the worker handles a request

The worker routes with [Hono](https://hono.dev). Roles are split even inside the controller layer.

```
index.ts → app.ts(handleRequest) ──→ routing/path.ts   path normalization
                │                  └→ routing/define.ts  route declarations → Hono app (method, name check, auth gate)
                └→ routes/index.ts  route declaration table (path, permission, handler wiring)
                        └→ routes/*.ts  handlers (take a RequestContext and return a Response)
```

Order for one request: check the registry address (500) → strip the base path (404) → **normalize the path (400/404)** → Hono routing (405/404) →
validate the name (400) → **auth gate (INV-4)** → handler.

- **Path normalization** (`routing/path.ts`): before Hono interprets the path, decode the original pathname exactly once per segment,
  join the name into one segment with `splitPackagePath()`, encode it again, and pass it to Hono (the `getPath` option).
  `@scope%2fname` and `@scope/name` therefore hit the same `/:name` route, `%252f` does not become a slash,
  and an encoded reserved segment such as `%2d` (`-`) cannot bypass the route-structure check.
- **Route declarations** (`routes/index.ts`): path, method, required permission, and the purpose of name validation are recorded in a table. `permission` is a required field,
  so a route that omits a permission does not compile. A route whose permission is not null (public) does not reach the handler or R2/D1 until authentication succeeds.
- **Oracle**: the router we wrote by hand is kept at `apps/worker/test/support/legacy-router.ts`.
  `routing.differential.test.ts` feeds the same 20,000 inputs to the oracle and to the real pipeline and compares the results.
  If routing or the Hono version changes, this test catches encoding regressions.

## Port contract tests and the in-memory implementation

Besides npm protocol fixtures, `packages/protocol-tests` holds the ports' reference implementation (`/memory`) and the contract suite (`/contract`).
Use-case tests use the in-memory implementation and do not wait on an adapter. The D1 and R2 adapters must pass the same contract suite.
These two folders import only `storage-ports` and vitest, and shipped `src` does not import them.
`createMemoryPorts()` returns a bundle of in-memory port instances (`blobs`, `metadata`, `tokens`). The key names match `RegistryDeps` and `AuthDeps`, so registry-core, worker, and fault-injection tests share them.
`metadata-d1/src/token-sql.ts` is pure SQL string functions used by the operator CLI, and the only exception to the adapter composition rule (`composition-root-only`).
See the [M1 plan](plan/m1.md) for the work split and the contract list.

## Rules

The rules in `.dependency-cruiser.cjs`, and why they exist. `bun run deps` fails on a violation.

| Rule                                      | What it blocks                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `domain-is-pure`                          | domain depending on usecases, ports, adapters, apps, or Node built-in modules                                          |
| `usecases-depend-inward-only`             | usecases importing anything outside domain and storage-ports (including a concrete adapter)                            |
| `core-internals-no-barrel`                | a cycle inside registry-core through `index.ts`                                                                        |
| `core-public-api-only`                    | importing a domain or usecases file directly from outside registry-core                                                |
| `ports-are-self-contained`                | storage-ports depending on another package or an npm package                                                           |
| `adapters-implement-ports-only`           | an adapter importing core, an app, or another adapter                                                                  |
| `composition-root-only`                   | importing an R2 or D1 adapter outside `apps/worker/src/deps.ts`                                                        |
| `worker-routing-is-thin`                  | `routing/` depending on anything other than the core public API, context, http, and hono (including handlers and deps) |
| `worker-handlers-do-not-call-up`          | a `routes/` handler importing app, deps, index, routing, or the route table                                            |
| `worker-route-table-is-wiring-only`       | `routes/index.ts` depending on anything other than handlers and the `RouteDef` type                                    |
| `worker-routes-assembled-in-app-only`     | importing the route table outside `app.ts`                                                                             |
| `test-support-uses-ports-only`            | the protocol-tests in-memory implementation or contract suite depending on anything other than ports and vitest        |
| `production-must-not-import-test-support` | shipped `src` importing the in-memory implementation or the contract suite                                             |
| `no-circular`                             | a circular dependency                                                                                                  |
| `src-must-not-import-tests`               | production code importing a test                                                                                       |
| `no-undeclared-deps`                      | importing an npm package that is not in its own package.json                                                           |
| `no-dev-deps-in-src`                      | `src` importing a devDependency                                                                                        |

Add the rule before adding a new package or layer. When changing a rule, add a file that violates it on purpose and
confirm it is actually caught. A configuration mistake has left the rules seeing nothing before (see the caveat below).

## Tools

- `bun run deps` — checks the layer rules. If `N modules cruised` in the output is 0, it failed to read the sources, so do not treat it as a pass.
- `bun run deps:graph` — prints the current dependency graph as mermaid. Use it when reviewing a structural change.
- `bun run knip` — checks unused files, exports, and dependencies, and undeclared dependencies (`knip.json`).

### Caveats

- dependency-cruiser does not support TypeScript 7 yet. The default `tsc` parser reads no sources and finishes with
  "no violations". So we use `parser: "swc"` (experimental) and keep `@swc/core` as a devDependency.
  When dependency-cruiser supports TypeScript 7, switch back to the `tsc` parser and remove `@swc/core` and the
  `ignoreDependencies` entry in `knip.json`.
- If `exclude` is too broad (`dist/` and similar), npm package entry points disappear as well, and the rules do not see an import of that package.
- knip does not report an export of a package's public API (`index.ts`) as unused. After usecases are implemented in M1,
  consider turning on `includeEntryExports` to catch a dead public API.
