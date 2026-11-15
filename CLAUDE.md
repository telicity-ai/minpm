# minpm

사용자 소유 Cloudflare 계정(Worker + R2 + D1)에 배포하는 self-hosted npm 호환 private registry.
설계 기준: _Universal Package Registry Architecture Spec v0.2_. 코드 주석의 `§`, `INV-n`, `ADR-n`, `M0~M3` 표기는 이 스펙을 가리킨다.
스펙 이후 결정된 사항, 열린 결정, 마일스톤은 `docs/README.md`에 있으며 스펙 본문보다 우선한다.

## 명령

- 패키지 매니저는 Bun이다. Bun은 설치와 스크립트 실행만 맡고, wrangler·vitest·tsc는 Node(`.node-version`)로 실행된다.
- `bun run check` — lint + typecheck + deps + knip + test (커밋 전 기준)
- `bun run deps` — 계층 의존 규칙 검사(dependency-cruiser). 출력의 `modules cruised`가 0이면 소스를 못 읽은 것이다.
- `bun run knip` — 안 쓰는 파일·export·의존성 검사
- `bun run format` — Biome 자동 수정
- `bun run --filter @minpm/worker dev` / `db:migrate:local` / `cf-typegen`
- `wrangler.jsonc`의 바인딩을 바꾸면 `bun run --filter @minpm/worker cf-typegen`으로 `worker-configuration.d.ts`를 다시 만든다.
  새 secret은 `wrangler.jsonc`의 `secrets.required`에 선언한다. 그래야 `.dev.vars` 유무와 관계없이 `Env` 타입이 같게 생성된다.

## 커밋

- Conventional Commits를 영어로 쓴다. `bun install`이 설치하는 lefthook commit-msg 훅이 commitlint로 검사한다.
- scope는 워크스페이스 패키지 이름(`worker`, `cli`, `registry-core`, `storage-ports`, `storage-r2`, `metadata-d1`,
  `protocol-tests`, `e2e`, `fault-injection`)이나 `deps`, `release`만 쓴다. 저장소 전체에 걸친 변경은 scope를 생략한다.
- 여러 패키지를 건드린 변경은 가능하면 패키지별 커밋으로 나눈다.

## 구조 규칙

- 의존 방향: `apps → registry-core(usecases → domain) → storage-ports ← storage-r2, metadata-d1`. 구체 어댑터 조립은 `apps/worker/src/deps.ts`에서만 한다.
  계층과 규칙은 `docs/architecture.md`, 기계 검사는 `.dependency-cruiser.cjs`(`bun run deps`)다. 새 계층·패키지를 만들면 규칙부터 추가한다.
- `registry-core`는 `domain/`(저장소를 모르는 순수 규칙)과 `usecases/`(domain + 포트로 동작을 수행)로 나뉜다. 밖에서는 `index.ts` 공개 API로만 import한다.
- 패키지 이름의 해석·검증·경로 생성은 `registry-core/src/domain`에서만 한다(`parsePackageName`, `splitPackagePath`, `tarballPath`, `isInScope`).
  worker 등 바깥 계층은 `@`·`/`·`-` 같은 이름 형태를 직접 다루지 않는다. `PackageName`은 brand 타입이라 리터럴로 만들 수 없다.
- 내부 패키지는 빌드 없이 TS 소스(`exports: ./src/index.ts`)를 내보낸다. 번들은 wrangler(esbuild)와 tsdown(CLI)이 한다.
  외부 배포 프로젝트(`examples/deployment`)도 npm에서 받은 이 소스를 wrangler로 번들한다. 그래서 `@minpm/worker`와
  그 런타임 의존 패키지는 `files`를 `src`(metadata-d1은 `migrations`도)로 제한한다. 런타임 의존 패키지를 새로 만들면 `files`도 적는다.
- `@minpm/worker`의 default export(`fetch`, `scheduled`)와 바인딩 이름(`BLOBS`, `DB`, `REGISTRY_URL`, `TOKEN_PEPPER`,
  `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `AUTH_RATE_LIMIT`)은
  외부 배포 프로젝트와의 계약이다(`docs/operations/deploy.md`). 바꾸면 `examples/deployment/wrangler.jsonc`와 배포 문서를 함께 고친다.
- `registry-core`, `storage-ports`는 런타임 중립이다(`lib: WebWorker`). Node/Workers 전용 API를 쓰지 않는다.
- import는 `.ts` 확장자를 붙인다.
- 공유 의존성 버전은 루트 `package.json`의 `workspaces.catalog`에서 관리하고 각 패키지는 `catalog:`로 참조한다.
- 설치는 isolated linker(`bunfig.toml`)라서 각 패키지는 자신의 `package.json`에 선언한 의존성만 import할 수 있다.
- install 스크립트가 필요한 의존성은 루트 `package.json`의 `trustedDependencies`에 추가한다(`bun pm untrusted`로 확인).

## 지켜야 할 불변조건

- INV-4: 인증 전에는 R2/D1을 조회하지 않는다. 모든 라우트는 `apps/worker/src/routes/index.ts`에서 `permission`을 필수로 선언하고(생략하면 컴파일 오류),
  `routing/define.ts`의 `serve()`가 인증을 통과하기 전에는 핸들러와 `deps`를 만들지 않는다. 인증 게이트는 fail-closed다.
  토큰 없이 받는 auth 엔드포인트(`minpm login` 등)는 `permission: null`과 `auth`(`flow`/`access`)를 함께 선언한다.
  그 핸들러는 패키지 포트 없이 `AuthDeps`만 받는다(ADR-06 §6). `access`는 Access JWT 검증, `flow`는 rate limit을 게이트가 먼저 한다.
- worker는 Hono를 쓴다. 인코딩된 원본 pathname은 라우팅 전에 `routing/path.ts`의 `toRoutingPath()`가 세그먼트별로 정확히 한 번만 디코딩하고
  패키지 이름을 한 세그먼트로 합친 뒤, Hono의 `getPath` 옵션으로 그 정규 경로를 넘긴다. Hono가 원본 경로를 직접 디코딩·라우팅하게 하지 않는다.
  라우팅을 바꾸면 `test/routing.differential.test.ts`(오라클: `test/support/legacy-router.ts`)가 통과해야 한다.
- URL·이름 규칙은 npm 레지스트리 표준을 따른다. 독자 규칙을 만들지 않는다.
  - 경로는 registry.npmjs.org와 같다. tarball은 `/@scope/name/-/name-<version>.tgz`이며 `tarballUrl()`로만 만든다.
  - 레지스트리 주소는 운영자가 `REGISTRY_URL`로 정한다(하위 경로 가능). 공개 URL은 `ctx.registryUrl` 기준으로 만든다.
  - 패키지 이름은 `parsePackageName()`(validate-npm-package-name)으로 검증한다. 게시는 신규 규칙, 조회는 기존 규칙.
- private 응답은 `Cache-Control: private, no-store`. 로그에 Authorization·토큰을 남기지 않는다.
- 버전은 불변이다. dist-tag만 바뀐다. AVAILABLE 버전만 조회에 노출한다.
- D1 스키마를 바꾸면 새 migration을 추가하고 `SCHEMA_VERSION`과 `settings.schema_version`을 함께 올린다.

## 테스트

- worker 테스트는 `@cloudflare/vitest-plugin`(구 vitest-pool-workers)으로 Miniflare에서 돈다. D1 migration은 `test/apply-migrations.ts`가 적용한다.
- 테스트 간 D1 상태가 공유되므로 각 테스트는 필요한 데이터를 직접 정리·준비한다.
- 아직 구현되지 않은 스펙 시나리오는 `it.todo`로 남겨 두었다. 구현하면서 실제 테스트로 바꾼다.
