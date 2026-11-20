# minpm

사용자 소유 Cloudflare 계정(Worker + R2 + D1)에 배포하는 self-hosted npm 호환 private registry.
Bring Your Own Cloud + Bring Your Own Storage 모델로, 비용과 데이터 소유권이 모두 사용자에게 있다.

> 상태: 0.1 (M1 Private Core). 1.0 전에는 minor 버전에서 호환되지 않는 변경이 있을 수 있다.

## 상태

지금 되는 것

- `npm publish`와 `npm install` (scoped private 패키지, 전이 의존성, `npm publish --tag`)
- Bearer 토큰 인증과 `read` / `publish` / `admin` 권한, scope 제한
- 운영자 토큰 관리: `minpm token create | list | revoke`
- 셀프 로그인: `minpm login` (Cloudflare Access + PKCE, `read` 토큰)
- CI 게시: npm trusted publishing (GitHub Actions OIDC), `minpm trust add | list | remove`

아직 안 되는 것

- `npm dist-tag add | rm | ls`는 501을 반환한다 (M2).
- pnpm, Yarn Modern, Bun은 검증하지 않았다 (M2). 지금은 npm만 검증한다.
- `minpm deploy`, `doctor`, `reconcile`, `backup`은 명령만 있고 구현되지 않았다 (M3). 배포는 wrangler로 한다.
- public 패키지 proxy(npmjs 대리)와 unpublish는 없다.

자세한 범위는 [배포 문서](docs/operations/deploy.md#m1에서-아직-안-되는-것), 마일스톤과 열린 결정은 [docs/README.md](docs/README.md)에 있다.

코드 주석의 `§`, `INV-n` 표기는 설계 문서 _Universal Package Registry Architecture Spec v0.2_ 의 절과 불변조건을 가리킨다.
이 문서는 아직 저장소에 없다. 스펙 이후에 정한 내용은 [docs/README.md](docs/README.md)와 [docs/adr](docs/adr/)에 있다.

## 구조

```
apps/
  worker/           npm 호환 HTTP 라우팅 (Cloudflare Worker)
  cli/              token / login / trust (deploy / backup / doctor / reconcile은 예정)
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
  adr/              결정 기록 (토큰 발급, CI OIDC 교환)
  operations/       deploy / ci-publishing / backup / restore / upgrade / release
```

의존 방향: `apps → registry-core → storage-ports ← storage-r2, metadata-d1`. 구체 어댑터는 `apps/worker`에서만 조립한다.
계층과 규칙은 [docs/architecture.md](docs/architecture.md)에 있다.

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
| `bun run check`                   | lint + typecheck + deps + knip + test          |
| `bun run deps` / `bun run knip`   | 계층 의존 규칙 / 안 쓰는 파일·export·의존성    |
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

최소 예시는 [examples/deployment](examples/deployment/), 절차와 바인딩 계약(`BLOBS`, `DB`, `REGISTRY_URL`, `TOKEN_PEPPER`,
`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `AUTH_RATE_LIMIT`)은 [배포 문서](docs/operations/deploy.md)에 있다.
`apps/worker/wrangler.jsonc`는 로컬 개발과 시험용이다.
`@minpm/*` 패키지는 아직 public npm에 올라가 있지 않다([릴리스 문서](docs/operations/release.md)).

## 레지스트리 주소와 규칙

레지스트리 주소는 운영자가 정한다. 배포 프로젝트 `wrangler.jsonc`의 `REGISTRY_URL`에 호스트(필요하면 하위 경로까지)를 적는다.
레지스트리 안의 경로와 패키지 이름은 npm 레지스트리 표준을 그대로 따른다.

- 패키지 이름: `@organization/package-name` (npm 이름 규칙, `validate-npm-package-name`)
- tarball: `<REGISTRY_URL>@organization/package-name/-/package-name-1.0.0.tgz`

자세한 내용은 [docs/README.md](docs/README.md#url-규칙-npm-레지스트리-표준을-따른다)와 [배포 문서](docs/operations/deploy.md)에 있다.

## 클라이언트 설정

npm으로 검증했다. pnpm·Bun·Yarn Modern 설정은 M2에서 검증한다.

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

토큰은 저장소에 커밋하지 않는다. `npm login` 웹 플로우는 없다. 토큰은 세 가지 방법으로 받는다.

- 운영자가 `minpm token create`로 발급한다 ([배포 문서](docs/operations/deploy.md#첫-admin-token-발급)).
- 사용자가 `minpm login`으로 `read` 토큰을 직접 받는다 ([배포 문서](docs/operations/deploy.md#셀프-로그인-minpm-login)).
- GitHub Actions는 저장한 토큰 없이 trusted publishing으로 게시한다 ([CI에서 게시하기](docs/operations/ci-publishing.md)).

## 기여

개발 환경, 검사, 커밋 규칙은 [CONTRIBUTING.md](CONTRIBUTING.md)에 있다.

## 보안

취약점은 공개 이슈로 올리지 말고 [SECURITY.md](SECURITY.md)의 절차로 알려 주기 바란다.

## 라이선스

[MIT](LICENSE) © Telicity
