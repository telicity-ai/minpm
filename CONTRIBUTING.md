# 기여하기

이슈와 PR을 환영한다. 보안 취약점은 이슈로 올리지 말고 [SECURITY.md](SECURITY.md)의 절차를 따른다.

## 시작하기 전에

- 버그 수정과 문서 수정은 바로 PR을 보내도 된다.
- 새 기능, 라우트·바인딩·D1 스키마 변경은 먼저 이슈로 방향을 맞춘다.
  마일스톤과 열린 결정은 [docs/README.md](docs/README.md)에 있고, 큰 결정은 [docs/adr](docs/adr/)에 ADR로 남긴다.
- minpm은 npm 레지스트리 표준을 따른다. 경로·이름·응답 형식에 독자 규칙을 더하는 변경은 받지 않는다.

## 개발 환경

Node 24(`.node-version`)와 Bun 1.4(`package.json`의 `packageManager`)가 필요하다.
Bun은 설치와 스크립트 실행만 맡고, wrangler·vitest·tsc는 Node로 실행된다. Cloudflare 계정은 필요 없다.

```sh
bun install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
bun run --filter @minpm/worker db:migrate:local
bun run dev
```

로컬에서 토큰을 발급해 게시·설치까지 해 보는 절차는 [배포 문서](docs/operations/deploy.md#로컬에서-연습)에 있다.

## 검사

PR을 보내기 전에 `bun run check`가 통과해야 한다. CI도 같은 검사를 한다.

| 명령                | 내용                                                                       |
| ------------------- | -------------------------------------------------------------------------- |
| `bun run check`     | 아래를 모두 실행한다                                                       |
| `bun run lint`      | Biome 검사. `bun run format`으로 자동 수정한다                             |
| `bun run typecheck` | 전 패키지 `tsc`                                                            |
| `bun run deps`      | 계층 의존 규칙 (dependency-cruiser). `modules cruised`가 0이면 잘못된 것   |
| `bun run knip`      | 안 쓰는 파일·export·의존성                                                 |
| `bun run test`      | 전 패키지 Vitest. worker 테스트는 Miniflare에서, e2e는 실제 `npm`으로 돈다 |

- e2e는 시스템의 `npm`과 로컬 `wrangler dev`를 쓴다. `MINPM_E2E=0`을 주면 건너뛴다.
- worker 테스트는 D1 상태를 공유한다. 각 테스트는 필요한 데이터를 직접 준비하고 정리한다.
- 아직 구현되지 않은 시나리오는 `it.todo`로 남아 있다. 구현하면 실제 테스트로 바꾼다.

## 코드 규칙

구조와 이유는 [docs/architecture.md](docs/architecture.md)에 있다. 자주 걸리는 것만 적는다.

- 의존 방향은 `apps → registry-core(usecases → domain) → storage-ports ← storage-r2, metadata-d1`이다.
  구체 어댑터는 `apps/worker/src/deps.ts`에서만 조립한다. 새 계층이나 패키지를 만들면 `.dependency-cruiser.cjs`에 규칙부터 추가한다.
- 패키지 이름의 해석·검증·경로 생성은 `registry-core/src/domain`에서만 한다. 바깥 계층은 `@`·`/`·`-` 같은 이름 형태를 직접 다루지 않는다.
- `registry-core`와 `storage-ports`는 런타임 중립이다. Node나 Workers 전용 API를 쓰지 않는다.
- import에는 `.ts` 확장자를 붙인다.
- 공유 의존성 버전은 루트 `package.json`의 `workspaces.catalog`에 두고 각 패키지는 `catalog:`로 참조한다.
- 모든 라우트는 `apps/worker/src/routes/index.ts`에서 `permission`을 선언한다. 인증을 통과하기 전에는 R2/D1을 조회하지 않는다.
- 라우팅을 바꾸면 `apps/worker/test/routing.differential.test.ts`가 통과해야 한다.
- private 응답은 `Cache-Control: private, no-store`로 보낸다. 로그에 Authorization 헤더나 토큰을 남기지 않는다.
- 게시된 버전은 바꾸지 않는다. dist-tag만 바뀐다.
- D1 스키마를 바꾸면 새 migration 파일을 추가하고 `SCHEMA_VERSION`과 `settings.schema_version`을 함께 올린다. 기존 migration은 고치지 않는다.
- 바인딩 이름과 `@minpm/worker`의 default export는 배포 프로젝트와의 계약이다.
  바꾸면 `examples/deployment/wrangler.jsonc`와 [배포 문서](docs/operations/deploy.md)를 함께 고친다.

## 커밋

커밋 메시지는 [Conventional Commits](https://www.conventionalcommits.org/)를 영어로 쓴다.
`bun install` 때 lefthook이 commit-msg 훅을 설치하고 commitlint가 메시지를 검사한다.

```
feat(worker): add tarball streaming with range support
fix(registry-core): reject tarball filenames for other packages
docs: describe REGISTRY_URL in the deploy guide
```

- scope는 워크스페이스 패키지 이름(`worker`, `cli`, `registry-core`, `storage-ports`, `storage-r2`, `metadata-d1`,
  `protocol-tests`, `e2e`, `fault-injection`)이나 `deps`, `release`만 쓴다. 허용 목록은 `commitlint.config.ts`에 있다.
- 저장소 전체에 걸친 변경은 scope를 생략한다.
- 여러 패키지를 건드린 변경은 가능하면 패키지별 커밋으로 나눈다.

## changeset

`@minpm/*` 패키지의 동작을 바꾸는 PR에는 changeset을 넣는다. 문서, 테스트, 내부 리팩터링만 바꾸면 필요 없다.

```sh
bun run changeset
```

1.0 전에는 호환되지 않는 변경을 `minor`로 적는다. 버전을 올리고 게시하는 것은 메인테이너가 한다([릴리스 문서](docs/operations/release.md)).

## PR

- 한 PR은 한 가지 변경만 다룬다.
- 동작을 바꾸면 테스트와 관련 문서(`docs/`, `README.md`)를 함께 고친다.
- 테스트 fixture나 로그 예시에 실제 토큰, hostname, 사내 패키지 이름을 넣지 않는다.

## 라이선스

기여한 내용은 이 저장소와 같은 [MIT 라이선스](LICENSE)로 배포된다.
