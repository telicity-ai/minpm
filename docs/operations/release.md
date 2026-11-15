# 릴리스

`@minpm/*` 패키지의 버전을 올리고 레지스트리에 게시하는 절차다.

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

## 어디에 올리나

`scripts/publish.ts`는 레지스트리 주소를 갖고 있지 않다. 실행하는 곳의 npm 설정이 정한다.

- 지금은 저장소가 비공개라 public npm(`registry.npmjs.org`)에 올리지 않는다.
- 운영자가 minpm으로 띄운 사설 레지스트리에 올린다. `@minpm/*`는 빌드하지 않은 소스라 public npm에 올리면 소스가 공개된다.
- public npm에 올리는 것은 저장소를 공개할 때 정한다. 그때는 `--access public`과 trusted publishing(GitHub Actions OIDC)을 더한다.

사설 레지스트리에 올릴 때는 `@minpm` scope를 그 레지스트리로 보내고 publish 토큰을 준다.
토큰은 `minpm token create --permission publish --scope @minpm`으로 발급한다.

```ini
# ~/.npmrc 또는 셸 환경. 저장소에 커밋하지 않는다
@minpm:registry=https://npm.example.com/
//npm.example.com/:_authToken=${MINPM_PUBLISH_TOKEN}
```

## 버전 올리기

1. 패키지 동작을 바꾸는 PR에 `bun run changeset`으로 만든 파일을 넣는다. 1.0 전에는 호환되지 않는 변경을 `minor`로 적는다.
2. 릴리스할 때 main에서 `bun run version-packages`를 돌린다. 버전을 올리고 changeset 파일을 지우고 `bun.lock`을 갱신한다.
3. 그 결과를 `chore(release): version packages` PR로 main에 넣는다.

## 올리기

버전 PR이 머지된 main에서 한다. 올린 버전과 main의 버전이 어긋나지 않게 하기 위해서다.

```sh
git switch main && git pull
bun install --frozen-lockfile
bun run release --dry-run         # tarball 내용과 순서를 확인한다
bun run release
```

`scripts/publish.ts`가 하는 일:

- CLI를 빌드한다.
- 패키지마다 `bun pm pack`으로 tarball을 만든다. 이때 Bun이 `workspace:`·`catalog:`를 실제 버전으로 바꾼다.
  `changeset publish`는 `npm publish`를 그대로 불러 이 변환을 하지 못해서 쓰지 않는다.
- tarball에 `workspace:`·`catalog:`가 남았으면 멈춘다.
- `npm publish <tarball>`로 의존 순서대로 올린다. 그 레지스트리에 이미 있는 버전은 건너뛰므로 다시 실행해도 된다.

버전은 불변이다. 같은 번호로 다시 올릴 수 없으니 잘못 올렸으면 새 버전을 올린다.
