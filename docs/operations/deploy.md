# 배포 (spec §8.1)

> 초안. `minpm deploy`가 구현되면(M3) 아래 수동 절차를 대신한다.
> `@minpm/*` 패키지는 아직 npm에 배포되지 않았다. 첫 릴리스 전에는 아래 배포 프로젝트를 그대로 설치할 수 없다.

배포 소유자는 사용자의 Cloudflare 계정이다. 운영자에게 플랫폼 전체 Cloudflare 자격증명을 넘기는 방식은 쓰지 않는다.

## 절차

1. 사용자가 자신의 Cloudflare 계정으로 로그인하고 배포 권한을 승인한다.
2. R2 bucket, D1 database, Worker를 만들거나 기존 자원에 연결한다.
3. D1 migration을 적용하고 `TOKEN_PEPPER` secret을 주입한다.
4. bootstrap admin token을 로컬에 한 번만 출력한다.
5. `REGISTRY_URL` 주소에서 `/-/ping`을 확인한다.
6. npm publish/install smoke test를 수행하고 클라이언트 설정 예시를 안내한다.

## 배포 방식

| 방식                      | 용도                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| 별도 배포 프로젝트 (기본) | 운영. npm에서 `@minpm/worker`를 설치하고 자기 `wrangler.jsonc`로 배포한다. minpm 소스는 고치지 않는다. |
| 이 저장소의 `apps/worker` | 로컬 개발과 시험. `apps/worker/wrangler.jsonc`는 개발·테스트용 설정이라 운영 값을 적지 않는다.         |

운영 설정(주소, 자원 이름)은 배포 프로젝트에 두고, minpm은 패키지 버전을 올려서 받는다.
이 저장소를 fork해 `apps/worker/wrangler.jsonc`를 고쳐 쓰면 upstream을 받을 때마다 설정이 충돌한다.

## 배포 프로젝트

[`examples/deployment/`](../../examples/deployment/)가 최소 모양이다. 새 저장소로 복사해서 `example.com` 주소와 자원 이름을 바꿔 쓴다.

| 파일             | 내용                                                             |
| ---------------- | ---------------------------------------------------------------- |
| `package.json`   | `@minpm/worker`, `@minpm/metadata-d1`(같은 버전), `wrangler`     |
| `wrangler.jsonc` | 주소와 route, 바인딩, cron, migration 경로, `workers_dev: false` |
| `src/index.ts`   | `export { default } from "@minpm/worker";`                       |

- `@minpm/worker`의 default export는 Worker 핸들러 객체다. `fetch`가 npm 호환 HTTP API, `scheduled`가 STAGING 재조정(§5.2)이다.
- `@minpm/*` 패키지는 빌드하지 않은 TypeScript 소스로 배포되고, `wrangler deploy`(esbuild)가 번들한다.
- `@minpm/metadata-d1`을 직접 의존성으로 둔다. D1 migration이 이 패키지의 `migrations/`에 있고 `migrations_dir`이
  `node_modules/@minpm/metadata-d1/migrations`를 가리키기 때문이다. 간접 의존성은 pnpm이나 Bun isolated linker에서
  `node_modules` 바로 아래에 놓이지 않는다.
- 두 패키지는 `^` 없이 **같은 버전으로 고정**한다. 버전이 어긋나면 Worker 코드가 기대하는 스키마와 다른 migration이 적용된다.

### Env 계약

`@minpm/worker`가 읽는 바인딩이다. 배포 프로젝트의 `wrangler.jsonc`는 이 이름을 그대로 쓴다.
이름을 바꾸는 minpm 릴리스는 호환되지 않는 변경으로 다룬다.

| 바인딩         | 종류        | 내용                                                                                                |
| -------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `BLOBS`        | R2 bucket   | tarball 원본 (§3.1). public 접근을 열지 않는다 (§6.1).                                              |
| `DB`           | D1 database | 패키지·버전·태그·토큰 해시의 source of truth (ADR-02). migration은 `@minpm/metadata-d1/migrations`. |
| `REGISTRY_URL` | var         | 레지스트리 공개 주소. 아래 [레지스트리 주소 정하기](#레지스트리-주소-정하기)를 본다.                |
| `TOKEN_PEPPER` | secret      | 토큰 keyed hash용 pepper (§6.1). vars가 아니라 secret으로 넣고 `secrets.required`에 선언한다.       |

- Worker `name`, `bucket_name`, `database_name`은 바꿔도 된다. 바인딩 이름만 지킨다.
- `triggers.crons`를 둔다. 없으면 `scheduled` 핸들러가 불리지 않아 STAGING 재조정이 돌지 않는다.
- `compatibility_date`는 쓰는 minpm 버전 태그의 `apps/worker/wrangler.jsonc` 값보다 이르게 두지 않는다. `compatibility_flags`가 있으면 같이 맞춘다.
- 배포 프로젝트에서 `tsc`로 타입 검사를 하려면 `wrangler types`로 `Env`를 만들고, tsconfig의 `allowImportingTsExtensions`와
  `@types/validate-npm-package-name`이 필요하다. `@minpm/*`의 TS 소스가 함께 검사되기 때문이다. `wrangler deploy`에는 필요 없다.

## 레지스트리 주소 정하기

배포 프로젝트 `wrangler.jsonc`의 `vars.REGISTRY_URL`에 레지스트리 공개 주소를 적고, 같은 주소를 route로 연결한다.

```jsonc
"workers_dev": false,
"preview_urls": false,
"routes": [{ "pattern": "npm.example.com", "custom_domain": true }],
"vars": { "REGISTRY_URL": "https://npm.example.com/" }
```

- 하위 경로(`https://example.com/npm/`)를 쓰면 Worker는 그 경로 아래 요청만 처리한다.
  route도 같은 경로로 연결한다: `{ "pattern": "example.com/npm/*", "zone_name": "example.com" }`.
- **첫 설치 전에 정한다.** lockfile에 tarball URL이 그대로 기록되므로 나중에 바꾸면 기존 lockfile을 갱신해야 한다 (§8.2).
- **`workers_dev`와 `preview_urls`를 끈다.** Worker는 요청 호스트를 검사하지 않으므로 켜 두면 같은 레지스트리가 `*.workers.dev`로도 열린다.
  `REGISTRY_URL`을 비워 두면 요청 origin을 쓰므로 클라이언트마다 다른 URL이 lockfile에 남을 수 있다.
- 대시보드에서 바꾼 vars는 다음 `wrangler deploy` 때 이 파일 값으로 덮어써진다. 반드시 이 파일에서 설정한다.

## 첫 배포 (수동, v0.1)

배포 프로젝트 디렉터리에서 한 단계씩 실행한다. 블록을 한꺼번에 붙여 넣지 않는다.

**1. 설치와 로그인**

```sh
bun install                                        # 또는 npm install
bunx wrangler login
```

**2. D1을 만들고 migration을 적용한다.** route가 열리기 전에 스키마를 먼저 만든다.
배포보다 먼저 하지 않으면 첫 배포부터 migration까지 Worker가 테이블 없는 D1로 요청과 cron을 처리한다.

```sh
bunx wrangler d1 create minpm-metadata --no-update-config   # wrangler.jsonc의 database_name과 같은 이름
bunx wrangler d1 migrations apply DB --remote               # database_id가 없으면 database_name으로 찾는다
```

`wrangler.jsonc`에 `database_id`를 적지 않아도 된다. `wrangler deploy`는 같은 `database_name`의 D1이 있으면 새로 만들지 않고 연결한다.

**3. `TOKEN_PEPPER`를 만들고 비밀 저장소에 보관한다.** `secrets.required`의 secret이 없으면 새 Worker는 배포되지 않으므로
첫 배포에 함께 올린다. Cloudflare secret은 다시 읽을 수 없으므로 **다음 단계로 넘어가기 전에** 이 값을 비밀 저장소에 옮긴다.

```sh
secrets="$(mktemp)"
printf 'TOKEN_PEPPER=%s\n' "$(openssl rand -hex 32)" > "$secrets"
cat "$secrets"                                     # 이 값을 비밀 저장소에 옮긴다
```

**4. 배포한다.** 보관을 마친 뒤 같은 셸에서 실행한다.

```sh
bunx wrangler deploy --secrets-file "$secrets"     # D1은 2에서 만든 것에 연결, R2 bucket은 없으면 만든다
rm "$secrets"
curl https://npm.example.com/-/ping
```

- 계정 없이 설정과 번들만 확인하려면 `bunx wrangler deploy --dry-run --outdir dist`(예시의 `bun run check`)를 쓴다.
- 이후 배포는 `bunx wrangler deploy`만 하면 된다. secret은 배포로 지워지지 않는다.
- `TOKEN_PEPPER`를 바꾸면 기존 토큰 해시가 맞지 않게 되어 발급한 토큰을 모두 다시 만들어야 한다.
  Cloudflare secret은 다시 읽을 수 없으므로 값을 비밀 저장소에 보관한다. 다른 계정으로 복원할 때 기존 토큰을 쓰려면 같은 값이 필요하다.

minpm 버전을 올리는 절차는 [업그레이드](upgrade.md)에 있다.

## 이 저장소에서 시험 배포

`apps/worker/wrangler.jsonc`는 로컬 개발(`wrangler dev`)과 테스트(vitest), 시험 배포용이다. 운영 값은 이 파일에 적거나 커밋하지 않는다.

```sh
cd apps/worker
bun run wrangler deploy --dry-run --outdir dist    # 계정 없이 설정과 번들 확인 (CI와 같다)
bun run wrangler login
bun run wrangler d1 create minpm-metadata --no-update-config
bun run wrangler d1 migrations apply DB --remote
bun run wrangler deploy --secrets-file <TOKEN_PEPPER=... 한 줄이 든 파일>   # 첫 시험 배포
```

순서는 위 첫 배포와 같다. migration을 먼저 적용하고, pepper는 파일을 지우기 전에 보관한다.

## 확인할 것

- R2 bucket에 public URL(r2.dev, custom domain)이 없어야 한다 (§6.1).
- private 응답에 `Cache-Control: private, no-store`가 붙는지 확인한다.
- `*.workers.dev`와 preview URL에서 레지스트리가 응답하지 않는지 확인한다.
