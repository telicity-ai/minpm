# minpm

사용자 소유 Cloudflare 계정(Worker + R2 + D1)에 배포하는 self-hosted npm 호환 private registry.
Bring Your Own Cloud + Bring Your Own Storage 모델로, 비용과 데이터 소유권이 모두 사용자에게 있다.

> 상태: 스캐폴딩 단계. `/-/ping`만 동작하며 나머지 라우트는 501을 반환한다.
> 설계 기준은 _Universal Package Registry Architecture Spec v0.2_ 이며 코드 주석의 `§` 번호는 이 문서의 절을 가리킨다.

## 구조

```
apps/
  worker/           npm 호환 HTTP 라우팅 (Cloudflare Worker)
  cli/              deploy / token / backup / doctor / reconcile
packages/
  registry-core/    publish / resolve / dist-tag / policy (저장소 비의존)
  storage-ports/    BlobStore / MetadataStore 계약
  storage-r2/       R2 binding 어댑터
  metadata-d1/      D1 어댑터와 migrations
  protocol-tests/   실제 클라이언트 요청·응답 fixture
tests/
  e2e/              npm / pnpm / Yarn Modern / Bun 설치 매트릭스
  fault-injection/  STAGING, R2/D1 commit 실패와 복구
examples/
  deployment/       @minpm/worker를 설치해 배포하는 별도 프로젝트의 최소 모양
docs/
  operations/       deploy / backup / restore / upgrade / release
```

의존 방향: `registry-core → storage-ports ← storage-r2, metadata-d1`. 구체 어댑터는 `apps/worker`에서만 조립한다.

## 개발

Node 24와 Bun 1.4가 필요하다. Bun은 패키지 설치와 스크립트 실행을 맡고, wrangler·vitest 등은 Node로 실행된다.

```sh
bun install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
bun run --filter @minpm/worker db:migrate:local   # 로컬 D1에 migration 적용
bun run dev                                       # wrangler dev
npm ping --registry http://localhost:8787/
```

| 명령                              | 내용                                           |
| --------------------------------- | ---------------------------------------------- |
| `bun run check`                   | lint + typecheck + test                        |
| `bun run lint` / `bun run format` | Biome 검사 / 자동 수정                         |
| `bun run typecheck`               | 전 패키지 `tsc`                                |
| `bun run test`                    | 전 패키지 Vitest (worker는 Miniflare에서 실행) |
| `bun run build`                   | CLI 번들 (`apps/cli/dist`)                     |

## 배포

운영 배포는 이 저장소를 고치지 않고 별도 프로젝트에서 한다. npm에서 `@minpm/worker`를 설치하고,
자기 `wrangler.jsonc`(주소, R2·D1 바인딩, cron)로 배포한다. Worker 코드는 한 줄이다.

```ts
// src/index.ts
export { default } from "@minpm/worker";
```

최소 예시는 [examples/deployment](examples/deployment/), 절차와 바인딩 계약(`BLOBS`, `DB`, `REGISTRY_URL`, `TOKEN_PEPPER`)은
[배포 문서](docs/operations/deploy.md)에 있다. `apps/worker/wrangler.jsonc`는 로컬 개발과 시험용이다.
패키지는 아직 npm에 배포되지 않았다.

## 레지스트리 주소와 규칙

레지스트리 주소는 운영자가 정한다. 배포 프로젝트 `wrangler.jsonc`의 `REGISTRY_URL`에 호스트(필요하면 하위 경로까지)를 적는다.
레지스트리 안의 경로와 패키지 이름은 npm 레지스트리 표준을 그대로 따른다.

- 패키지 이름: `@organization/package-name` (npm 이름 규칙, `validate-npm-package-name`)
- tarball: `<REGISTRY_URL>@organization/package-name/-/package-name-1.0.0.tgz`

자세한 내용은 [docs/README.md](docs/README.md#url-규칙-npm-레지스트리-표준을-따른다)와 [배포 문서](docs/operations/deploy.md)에 있다.

## 클라이언트 설정 (예정)

```ini
# .npmrc — npm, pnpm, Bun
@acme:registry=https://registry.example.com/
//registry.example.com/:_authToken=${REGISTRY_TOKEN}
```

```yaml
# .yarnrc.yml — Yarn Modern
npmScopes:
  acme:
    npmRegistryServer: "https://registry.example.com"
    npmPublishRegistry: "https://registry.example.com"
    npmAuthToken: "${REGISTRY_TOKEN}"
```

토큰은 저장소에 커밋하지 않는다. 토큰 발급은 `npm login` 대신 `minpm token create`로 한다.

## 기여

커밋 메시지는 [Conventional Commits](https://www.conventionalcommits.org/)를 영어로 쓴다.
`bun install` 때 lefthook이 commit-msg 훅을 설치하며, commitlint가 메시지를 검사한다.

```
feat(worker): add tarball streaming with range support
fix(registry-core): reject tarball filenames for other packages
docs: describe REGISTRY_URL in the deploy guide
```

scope는 워크스페이스 패키지 이름(`worker`, `cli`, `registry-core`, …)을 쓰고, 저장소 전체에 걸친 변경은 scope를 생략한다.
허용 목록은 `commitlint.config.ts`에 있다.

## 라이선스

[MIT](LICENSE) © Telicity
