# 릴리스

`@minpm/*` 공개 패키지를 npm(`registry.npmjs.org`)에 올리는 절차다.

## 무엇을 올리나

| 패키지                 | 내용                                          |
| ---------------------- | --------------------------------------------- |
| `@minpm/storage-ports` | 저장소 포트 계약                              |
| `@minpm/registry-core` | publish·resolve·인증 로직                     |
| `@minpm/storage-r2`    | R2 어댑터                                     |
| `@minpm/metadata-d1`   | D1 어댑터와 migration                         |
| `@minpm/worker`        | Worker 핸들러. 배포 프로젝트가 의존한다       |
| `@minpm/cli`           | 운영자 CLI와 `minpm login` (`dist/`만 올린다) |

- 여섯 패키지는 changesets `fixed` 그룹이라 **항상 같은 버전**이다. 배포 프로젝트가 `@minpm/worker`와 `@minpm/metadata-d1`을 같은 버전으로 고정하기 때문이다.
- `@minpm/protocol-tests`와 `tests/*`는 private이라 올리지 않는다.
- CLI를 뺀 패키지는 빌드하지 않은 TS 소스를 올린다. 배포 프로젝트의 wrangler가 번들한다.

## 평소 흐름

1. 패키지 동작을 바꾸는 PR에 `bun run changeset`으로 만든 파일을 넣는다. 1.0 전에는 호환되지 않는 변경을 `minor`로 적는다.
2. main에 머지되면 Release 워크플로(`.github/workflows/release.yml`)가 "chore(release): version packages" PR을 연다. 이 PR은 버전을 올리고 changeset 파일을 지운다.
3. 그 PR을 머지하면 같은 워크플로가 `bun run release`(`scripts/publish.ts`)로 npm에 올린다.

`scripts/publish.ts`가 하는 일:

- CLI를 빌드한다.
- 패키지마다 `bun pm pack`으로 tarball을 만든다. 이때 Bun이 `workspace:`·`catalog:`를 실제 버전으로 바꾼다.
  `changeset publish`는 `npm publish`를 그대로 불러 이 변환을 하지 못해서 쓰지 않는다.
- tarball에 `workspace:`·`catalog:`가 남았으면 멈춘다.
- `npm publish <tarball>`로 의존 순서대로 올린다. npm에 이미 있는 버전은 건너뛰므로 다시 실행해도 된다.
- 올리지 않고 확인만 하려면 `bun run release --dry-run`을 쓴다.

## npm 인증: trusted publishing

저장소에 npm 토큰을 두지 않는다. GitHub Actions의 OIDC로 npm에 인증한다(npm 11.5 이상, provenance 자동 첨부).

npmjs.com에서 패키지마다 한 번 설정한다. 설정은 패키지가 npm에 있어야 할 수 있으므로 [첫 릴리스](#첫-릴리스-수동) 뒤에 한다.

- 패키지 → Settings → Trusted Publisher → GitHub Actions
- Organization `telicity-ai`, Repository `minpm`, Workflow `release.yml`, Environment는 비운다.
- 설정한 뒤에는 Publishing access를 "Require two-factor authentication and disallow tokens"로 바꿔 토큰 게시를 막는다.

## 첫 릴리스 (수동)

패키지가 npm에 아직 없으면 trusted publishing을 설정할 수 없다. 그래서 0.1.0은 `@minpm` org 권한이 있는 담당자가 로컬에서 올린다.

```sh
git switch main && git pull
bun install --frozen-lockfile
bun run version-packages          # changeset을 소비해 0.1.0으로 올린다. 결과를 PR로 main에 넣는다
npm login                         # @minpm org에 publish 권한이 있는 계정
bun run release --dry-run         # tarball 내용과 순서를 확인한다
bun run release
```

- `version-packages`의 결과(버전과 `bun.lock`)는 PR로 main에 넣은 뒤 그 main에서 `release`를 한다. 올린 버전과 main의 버전이 어긋나지 않게 하기 위해서다.
- 올린 뒤 위 trusted publishing을 여섯 패키지에 설정한다. 이후 릴리스는 워크플로가 한다.
- npm은 게시 후 72시간이 지나면 unpublish할 수 없고, 같은 버전 번호는 다시 쓸 수 없다. 잘못 올렸으면 새 버전을 올리고 `npm deprecate`로 표시한다.
