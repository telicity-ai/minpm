# 배포 (spec §8.1)

> 초안. `minpm deploy`가 구현되면(M3) 아래 수동 절차를 대신한다.
> `@minpm/*`는 아직 public npm에 없다. 지금은 운영자의 사설 레지스트리에 올려 설치한다([릴리스](release.md)).

배포 소유자는 사용자의 Cloudflare 계정이다. 운영자에게 플랫폼 전체 Cloudflare 자격증명을 넘기는 방식은 쓰지 않는다.

## 절차

1. 사용자가 자신의 Cloudflare 계정으로 로그인하고 배포 권한을 승인한다.
2. R2 bucket, D1 database, Worker를 만들거나 기존 자원에 연결한다.
3. D1 migration을 적용하고 `TOKEN_PEPPER` secret을 주입한다. 같은 pepper 값을 토큰 발급용으로도 보관한다.
4. 운영자 CLI(`minpm token create`)로 첫 admin token을 로컬에서 만들어 해시만 D1에 기록한다. 원문은 한 번만 출력된다.
5. `REGISTRY_URL` 주소에서 `/-/ping`을 확인한다.
6. 일상용 publish/read 토큰을 발급하고 `.npmrc`를 설정한 뒤 npm publish/install smoke test를 수행한다.

각 단계의 명령은 아래 [첫 배포](#첫-배포-수동-v01), [첫 admin token](#첫-admin-token-발급), [클라이언트 설정](#클라이언트-설정-npmrc), [smoke test](#smoke-test)에 있다.
계정 없이 같은 흐름을 연습하려면 [로컬에서 연습](#로컬에서-연습)을 본다.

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

| 바인딩               | 종류          | 내용                                                                                                                        |
| -------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `BLOBS`              | R2 bucket     | tarball 원본 (§3.1). public 접근을 열지 않는다 (§6.1).                                                                      |
| `DB`                 | D1 database   | 패키지·버전·태그·토큰 해시의 source of truth (ADR-02). migration은 `@minpm/metadata-d1/migrations`.                         |
| `REGISTRY_URL`       | var           | 레지스트리 공개 주소. 아래 [레지스트리 주소 정하기](#레지스트리-주소-정하기)를 본다.                                        |
| `TOKEN_PEPPER`       | secret        | 토큰 keyed hash용 pepper (§6.1). vars가 아니라 secret으로 넣고 `secrets.required`에 선언한다.                               |
| `ACCESS_TEAM_DOMAIN` | var           | `minpm login` 승인 화면을 보호하는 Cloudflare Access 팀 도메인(`<team>.cloudflareaccess.com`). 비우면 `/-/web/*`는 403이다. |
| `ACCESS_AUD`         | var           | 그 Access 애플리케이션의 AUD 태그(64자 hex).                                                                                |
| `AUTH_RATE_LIMIT`    | Rate Limiting | 인증 없이 받는 `/-/auth/*`의 IP별 요청 상한. 없으면 그 엔드포인트는 503으로 닫힌다.                                         |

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

**3. `TOKEN_PEPPER`를 만들고 보관한다.** `secrets.required`의 secret이 없으면 새 Worker는 배포되지 않으므로 첫 배포에 함께 올린다.
Cloudflare secret은 다시 읽을 수 없고, **토큰을 발급할 때마다 CLI도 같은 값을 써야 한다**([pepper는 worker와 CLI가 같은 값이어야 한다](#tokenpepper는-worker와-cli가-같은-값이어야-한다)).
그래서 값만 담은 파일을 프로젝트 밖에 만들고, `wrangler`에 줄 secret 파일은 거기서 파생한다.

```sh
pepper="$HOME/.config/minpm/token-pepper"          # 프로젝트 밖. 커밋되지 않는 경로
mkdir -p "$(dirname "$pepper")"
(umask 077; openssl rand -hex 32 > "$pepper")      # 값만 한 줄. 'TOKEN_PEPPER=' 접두사를 붙이지 않는다
cat "$pepper"                                      # 이 값을 비밀 저장소에도 옮긴다

secrets="$(mktemp)"                                # wrangler용 .env 형식 파일(임시)
printf 'TOKEN_PEPPER=%s\n' "$(cat "$pepper")" > "$secrets"
```

- `$pepper`(값만)는 CLI의 `--pepper-file`용이고, `$secrets`(`TOKEN_PEPPER=<값>` 한 줄)는 `wrangler deploy --secrets-file`용이다.
  **두 형식을 바꿔 쓰지 않는다.** `--pepper-file`은 파일 내용 전체를 pepper로 읽고 끝의 줄바꿈 하나만 뗀다(아래 [`.dev.vars` 형식 주의](#tokenpepper는-worker와-cli가-같은-값이어야-한다)).
- 이 값은 비밀 저장소(패스워드 매니저 등)에 옮겨 두고, `$pepper` 파일을 계속 둘지 지울지는 운영자가 정한다.
  지우면 토큰을 발급할 때마다 저장소에서 꺼내 파일이나 `TOKEN_PEPPER` 환경변수로 다시 줘야 한다.
  첫 admin token을 발급하기 전에는 지우지 않는다.

**4. 배포한다.** 보관을 마친 뒤 같은 셸에서 실행한다.

```sh
bunx wrangler deploy --secrets-file "$secrets"     # D1은 2에서 만든 것에 연결, R2 bucket은 없으면 만든다
rm "$secrets"                                      # 임시 secret 파일만 지운다. $pepper는 5에서 쓴다
curl https://npm.example.com/-/ping
```

- 계정 없이 설정과 번들만 확인하려면 `bunx wrangler deploy --dry-run --outdir dist`(예시의 `bun run check`)를 쓴다.
- 이후 배포는 `bunx wrangler deploy`만 하면 된다. secret은 배포로 지워지지 않는다.
- `TOKEN_PEPPER`를 바꾸면 기존 토큰 해시가 맞지 않게 되어 발급한 토큰을 모두 다시 만들어야 한다(아래 증상과 복구).
  다른 계정으로 복원할 때 기존 토큰을 쓰려면 같은 값이 필요하다.

**5. 첫 admin token을 발급한다.** 아래 [첫 admin token 발급](#첫-admin-token-발급)을 따른다.

## `TOKEN_PEPPER`는 worker와 CLI가 같은 값이어야 한다

토큰은 `HMAC-SHA256(TOKEN_PEPPER, secret)`의 해시만 D1에 저장된다. CLI가 발급할 때 쓴 pepper와 Worker가 검증할 때 쓰는 `TOKEN_PEPPER` secret이 다르면 해시가 맞지 않는다.

**증상.** `minpm token create`는 성공(종료 코드 0)하고 토큰도 출력되지만, 그 토큰으로 하는 모든 요청이 `401 {"error":"unauthorized"}`가 된다(npm에서는 `E401`).
CLI는 Worker의 pepper를 알 수 없어 어긋남을 발급 시점에 알아내지 못한다. 만료·회수·`.npmrc` 오류도 같은 401이라 실패 이유는 응답으로 구분되지 않는다.

**확인.** 발급한 토큰으로 `/-/whoami`를 호출한다.

```sh
curl -sS -H "Authorization: Bearer $MINPM_TOKEN" https://npm.example.com/-/whoami
# 정상: {"username":"<label>"}    pepper 불일치 등: {"error":"unauthorized"}
```

**복구.** 맞는 pepper로 토큰을 다시 발급하고, 잘못 만든 토큰은 회수한다.

```sh
minpm token list                                   # 잘못 만든 토큰의 id를 찾는다
minpm token revoke <id>
minpm token create --label bootstrap-admin --permission admin --pepper-file "$pepper"
```

Worker 쪽 pepper를 바꿔야 하면 `wrangler secret put TOKEN_PEPPER`로 바꾸되, 그러면 **기존 토큰이 전부 401이 되므로 모두 다시 발급한다.**
secret을 바꾸는 것보다 CLI에 맞는 값을 주는 쪽이 대개 쉽다.

**`.dev.vars` 형식 주의.** `--pepper-file`은 파일 내용 전체를 pepper로 읽는다. `.dev.vars`나 `--secrets-file`용 파일처럼 `TOKEN_PEPPER=<값>` 한 줄이 든 파일을 주면
`TOKEN_PEPPER=<값>` 문자열 전체가 pepper가 되어 Worker의 값(`<값>`)과 어긋난다. 이때도 위 증상(발급 성공, 이후 전부 401)이 나온다.
CLI 코드로 확인한 동작이다. `--pepper-file`에는 값만 든 파일을, `wrangler`에는 `TOKEN_PEPPER=<값>` 형식의 파일을 준다.

## 첫 admin token 발급

첫 admin token도 일반 토큰과 같은 경로로 만든다. 별도 bootstrap 엔드포인트는 없다. CLI가 토큰을 로컬에서 만들고 **해시만** `wrangler d1 execute`로 D1에 기록한다.
(이 경로는 ADR-06 초안과 M1 계획의 임시 기본값이다.)

### CLI 실행 준비

`@minpm/cli`는 아직 npm에 게시되지 않았다. 지금은 이 저장소에서 빌드해 실행한다.

```sh
# minpm 저장소에서
bun install
bun run --filter @minpm/cli build                  # apps/cli/dist/index.mjs 생성

# 배포 프로젝트 디렉터리에서 (셸 함수로 줄여 쓴다)
minpm() { node "<minpm 저장소 경로>/apps/cli/dist/index.mjs" "$@"; }
```

- **배포 프로젝트 디렉터리에서 실행한다.** CLI는 현재 디렉터리에서 위로 올라가며 `node_modules/.bin/wrangler`를 찾고, 없으면 PATH의 `wrangler`를 쓴다(내려받지 않는다).
  wrangler는 현재 디렉터리의 wrangler 설정(`wrangler.jsonc`)으로 `DB` 바인딩을 해석하므로, 다른 디렉터리에서 실행하면 설정이나 wrangler를 찾지 못한다.
  다른 위치의 설정을 쓰려면 `--config <path>`를 준다(`-`로 시작하는 값은 거부된다. 상대 경로는 `./`를 붙인다).
- 원격 D1에 쓰려면 wrangler 인증이 필요하다: `wrangler login`을 했거나 `CLOUDFLARE_API_TOKEN`(필요하면 `CLOUDFLARE_ACCOUNT_ID`)을 환경에 둔다.
- `@minpm/cli`가 게시된 뒤 설치·실행 방법은 정해지지 않았다. 이 문서는 게시 이후를 단정하지 않는다.

### admin token 만들기

토큰 원문은 **stdout에 한 번만** 나온다. 버리지 말고 셸 변수나 비밀 저장소로 받는다.

```sh
MINPM_TOKEN="$(minpm token create --label bootstrap-admin --permission admin --pepper-file "$pepper")"
```

- 요약(id, label, permission, scopes, 만료 시각)은 **stderr**로 나온다. 원문은 D1에 저장되지 않으므로(해시만) 잃어버리면 다시 볼 수 없다. 새로 발급하고 이전 것은 회수한다.
- 원문은 D1에 쓰기가 성공한 뒤에만 출력된다. `wrangler`가 실패하면 원문은 나오지 않는다. 실패 메시지가 행이 쓰였을 수 있다고 알리면 `minpm token list`로 확인하고 있으면 `revoke`한다.
- 기본 대상은 원격 D1이다. `--database DB`는 wrangler 설정의 바인딩으로 해석되며, `database_id` 없이 `database_name`만 있는 배포 프로젝트에서
  `d1 execute --remote`가 대상을 찾는 동작은 실제 계정으로 확인하지 못했다(`migrations apply`와 같다고 가정한 것이다). 실패하면 `--database minpm-metadata`나 id를 준다.
- `$MINPM_TOKEN`은 셸 변수로만 둔다. 파일이나 셸 기록에 원문이 남지 않게 한다.
- 이후 `minpm token ...`은 모두 같은 디렉터리에서 같은 방식으로 실행한다.

`token create` 옵션(`minpm token create --help`로 확인한 값)

| 옵션                   | 내용                                                                                                                               |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `--label <label>`      | 필수. 사람이 읽는 이름. `/-/whoami`의 `username`으로 돌아온다.                                                                     |
| `--permission <level>` | `read`(기본), `publish`, `admin`. 서열은 read < publish < admin이고 상위가 하위를 포함한다.                                        |
| `--scope <scope...>`   | 접근할 패키지 scope를 제한한다(예: `--scope @acme`). 생략하면 제한 없음. unscoped 패키지는 scope를 지정한 토큰으로 접근할 수 없다. |
| `--expires-in <days>`  | 유효 기간(일, 양의 정수). 생략하면 권한별 기본값. 상한을 넘으면 거부된다.                                                          |
| `--subject <subject>`  | 토큰의 주체. `revoke --subject`로 한꺼번에 회수할 때 쓴다.                                                                         |
| `--pepper-file <path>` | 값만 든 pepper 파일. 생략하면 환경변수 `TOKEN_PEPPER`를 읽는다. 둘 다 없으면 실패한다.                                             |
| `--database <name>`    | D1 database 이름·바인딩·id. 기본 `DB`.                                                                                             |
| `--config <path>`      | wrangler 설정 파일 경로.                                                                                                           |
| `--local`              | 원격 대신 로컬 D1에 쓴다. [로컬 연습](#로컬에서-연습)용이다. 생략하면 원격(`--remote`)이다.                                        |

권한별 유효 기간(`TOKEN_TTL_DAYS`). 만료 없는 토큰은 만들 수 없다.

| 권한      | 기본 | 최대  |
| --------- | ---- | ----- |
| `read`    | 90일 | 180일 |
| `publish` | 30일 | 90일  |
| `admin`   | 7일  | 30일  |

### 조회와 회수

```sh
minpm token list                                   # id, label, subject, 권한, scope, 상태(active/expired/revoked), 만료
minpm token revoke <id>                            # 즉시 회수
minpm token revoke --subject <subject>             # 주체의 미회수 토큰을 모두 회수
```

`list`는 해시와 원문을 보여 주지 않는다. `revoke`는 `<id>`와 `--subject` 중 정확히 하나를 받고, 회수할 토큰이 없으면 종료 코드 1이다.
원격 `--json` 출력의 모양은 이 문서가 보증하지 않는다.

### 일상용 토큰

admin token은 유효 기간이 짧고(기본 7일) 권한이 가장 넓다. 일상 작업에는 필요한 만큼만 권한을 준 토큰을 따로 발급해 쓴다.

```sh
MINPM_PUBLISH_TOKEN="$(minpm token create --label ci-publish --permission publish --scope @acme --pepper-file "$pepper")"
MINPM_READ_TOKEN="$(minpm token create --label dev-read --permission read --scope @acme --pepper-file "$pepper")"
```

- publish 토큰은 read 권한을 포함한다. 설치만 하는 환경에는 read 토큰을 준다.
- 사람이나 CI마다 `--subject`와 `--label`을 달리해 두면 유출 시 `revoke --subject`로 한꺼번에 회수할 수 있다.
- 만료가 다가오면 새 토큰을 발급해 교체한다. 회수·만료·권한 부족 중 무엇인지는 응답으로 구분되지 않는다(401 또는 403).

## 셀프 로그인 (`minpm login`)

구성원이 운영자를 거치지 않고 자기 `read` 토큰을 받는 방법이다 ([ADR-06](../adr/ADR-06-token-issuance.md)).
브라우저에서 Cloudflare Access로 로그인해 승인하면 CLI가 토큰을 받아 `~/.npmrc`에 쓴다. 토큰 원문은 브라우저·클립보드·터미널에 나오지 않는다.
게시 권한은 주지 않는다. `publish` 토큰은 위 절차로 운영자가 발급한다.

아래 Access 설정 절차는 Cloudflare 문서 기준이며 이 저장소에서 실제 계정으로 확인하지 않았다.

1. Zero Trust 대시보드에서 self-hosted Access 애플리케이션을 만든다. 도메인은 `REGISTRY_URL`의 호스트, 경로는 그 아래 `-/web/`이다.
   예: `REGISTRY_URL`이 `https://npm.example.com/`이면 `npm.example.com/-/web/*`, `https://example.com/npm/`이면 `example.com/npm/-/web/*`.
2. 정책에 토큰을 받을 사람(이메일, IdP 그룹)을 넣는다. 이 정책이 "누가 패키지를 설치할 수 있는가"가 된다.
3. 애플리케이션의 AUD 태그와 팀 도메인을 배포 프로젝트 `wrangler.jsonc`의 `ACCESS_AUD`, `ACCESS_TEAM_DOMAIN`에 적고 다시 배포한다.

- **Access를 레지스트리 전체에 걸지 않는다.** 패키지 매니저는 SSO 로그인을 처리하지 못하므로 npm API 경로는 minpm 토큰으로만 인증한다.
  상위 도메인(`*.example.com`, `example.com`)에 이미 Access 애플리케이션이 있으면 레지스트리 주소도 그 정책에 걸려 install·publish가 로그인 페이지로 리디렉션된다.
  이때는 레지스트리 경로에 Bypass 정책을 두고 `/-/web/*`만 위 애플리케이션으로 보호한다. Access가 앞에서 막은 요청은 Worker에 닿지 않으므로 Worker 쪽에서는 고칠 수 없다.
- Worker는 Access가 붙여 주는 `Cf-Access-Jwt-Assertion`의 서명·`iss`·`aud`·`exp`를 직접 검증한다. `workers_dev`·`preview_urls`를 켜면 Access를 거치지 않는 주소가 생기므로 이 기능에서는 **반드시 끈다.**
- `ratelimits`의 `AUTH_RATE_LIMIT` 바인딩은 `examples/deployment/wrangler.jsonc`의 값을 그대로 둔다. 상한(`simple.limit`)은 바꿔도 된다.

구성원은 이렇게 로그인한다.

```sh
minpm login --registry https://npm.example.com/ --scope @acme
```

- `~/.npmrc`(또는 `NPM_CONFIG_USERCONFIG`)에 `//npm.example.com/:_authToken=<토큰>`과 `@acme:registry=…`를 쓰고 파일 권한을 `0600`으로 둔다.
- 받는 토큰은 `read`, 90일이다. 만료되면 다시 `minpm login`을 한다. `/-/whoami`의 `username`은 Access 이메일이다.
- SSH 등 브라우저가 없는 기기에서는 `--no-browser`로 주소를 출력할 수 있지만, 승인 뒤 돌아오는 주소가 그 기기의 `127.0.0.1`이라 다른 기기의 브라우저로는 끝낼 수 없다. device flow(`minpm login --device`)는 아직 없다.
- Access 정책에서 사람을 빼도 이미 받은 토큰은 남는다. `minpm token revoke --subject <email>`로 그 사람의 토큰을 한꺼번에 회수한다.
- 프로젝트 `.npmrc`에 같은 레지스트리의 인증 줄(`//npm.example.com/:_authToken=${MINPM_TOKEN}`)이 있으면 그 줄이 사용자 `.npmrc`보다 우선한다.
  `MINPM_TOKEN`이 비어 있으면 `minpm login`을 했어도 `E401`이 난다. `minpm login`을 쓰는 사람에게는 프로젝트 `.npmrc`에 `@acme:registry=…` 줄만 둔다.

## 클라이언트 설정 (`.npmrc`)

프로젝트 또는 사용자 `.npmrc`에 scope별 레지스트리와 인증 줄을 둔다.

```ini
@acme:registry=https://npm.example.com/
//npm.example.com/:_authToken=${MINPM_TOKEN}
```

- 토큰 원문을 파일에 적지 말고 환경변수 치환(`${MINPM_TOKEN}`)을 쓴다. 파일을 커밋해도 비밀이 남지 않는다.
  인증 줄이 있는데 `MINPM_TOKEN`이 unset이거나 빈 값이면 install·publish가 `E401`로 실패한다. `ENEEDAUTH`(`need auth`)는 해당 레지스트리에 대한 인증 줄 자체가 없을 때(`.npmrc`가 없는 디렉터리, 호스트·경로가 맞지 않는 인증 줄)만 난다.
- 인증 줄의 호스트·경로는 `REGISTRY_URL`과 같아야 하고 **끝의 `/`를 맞춘다.** 어긋나면 토큰이 붙지 않아 401이 난다.
- 하위 경로 레지스트리(`REGISTRY_URL`이 `https://example.com/npm/`)는 경로까지 적는다.

  ```ini
  @acme:registry=https://example.com/npm/
  //example.com/npm/:_authToken=${MINPM_TOKEN}
  ```

- `@acme` scope만 이 레지스트리로 보내고 나머지는 npmjs로 간다. unscoped 패키지는 이 레지스트리를 쓰지 않는다.
  전체를 이 레지스트리로 돌리는 `registry=` 방식은 npmjs에서 받는 패키지를 처리하지 못한다. M1에는 public proxy가 없다(P1).

## smoke test

배포한 레지스트리가 npm 클라이언트로 쓸 만한지 확인한다. **버전은 불변이라 smoke test용 패키지와 버전은 지울 수 없다.** 운영 패키지와 겹치지 않는 전용 이름(예: `@acme/minpm-smoke`)을 쓴다.

```sh
export MINPM_TOKEN="$MINPM_PUBLISH_TOKEN"          # publish 이상 토큰. scope를 제한했다면 패키지 scope와 같아야 한다
REG=https://npm.example.com/                       # REGISTRY_URL과 같게. 끝의 / 포함

# 1. 패키지와 .npmrc를 만들고 인증을 확인한다 (임시 디렉터리에서)
mkdir /tmp/smoke-pub && cd /tmp/smoke-pub
cat > package.json <<'EOF'
{ "name": "@acme/minpm-smoke", "version": "0.0.1", "description": "minpm smoke test" }
EOF
echo "module.exports = 'ok';" > index.js
cat > .npmrc <<'EOF'
@acme:registry=https://npm.example.com/
//npm.example.com/:_authToken=${MINPM_TOKEN}
EOF
npm whoami --registry "$REG"                       # 토큰 label이 나와야 한다. 위에서 만든 .npmrc가 있는 이 디렉터리에서 실행한다

# 2. publish
npm publish

# 3. 새 디렉터리에서 install
mkdir /tmp/smoke-install && cd /tmp/smoke-install
cp /tmp/smoke-pub/.npmrc .
npm init -y > /dev/null
npm install @acme/minpm-smoke                      # audit 엔드포인트는 없지만 npm은 404를 무시하고 설치를 마친다. --no-audit은 불필요한 요청을 줄이는 선택이다
grep -A2 '"node_modules/@acme/minpm-smoke"' package-lock.json   # resolved가 $REG@acme/minpm-smoke/-/minpm-smoke-0.0.1.tgz 형태인지 확인

# 4. 같은 버전 재게시는 거부되어야 한다
cd /tmp/smoke-pub && npm publish                   # "You cannot publish over the previously published versions: 0.0.1."로 실패하면 정상
```

- `.npmrc`의 `<<'EOF'`는 따옴표가 있어 `${MINPM_TOKEN}`이 셸에서 풀리지 않고 그대로 적힌다(npm이 읽을 때 환경변수로 치환한다). 토큰 원문이 파일에 들어가지 않았는지 확인한다.
- `npm whoami`와 `npm publish`는 `.npmrc`가 있는 디렉터리에서 실행한다. 1단계의 `--registry`는 scope 설정 없이 인증을 확인하려는 것이며, 현재 디렉터리의 `.npmrc`에 인증 줄이 있어야 토큰이 붙는다.
- 같은 버전 재게시(4단계)는 npm이 packument를 먼저 보고 클라이언트에서 거부하므로 서버로 PUT이 나가지 않는다.

흔한 실패

| 증상                                        | 원인                                                                                                                                                                                                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401` / `E401` (`{"error":"unauthorized"}`) | `TOKEN_PEPPER` 불일치(위 절), 토큰 만료·회수, `MINPM_TOKEN`이 비어 있음, `.npmrc` 호스트·경로·끝 `/`가 `REGISTRY_URL`과 다름. 이유는 구분되지 않는다. `/-/whoami`로 토큰만 먼저 확인한다.                                                                         |
| `403` / `E403`                              | 권한 부족(read 토큰으로 publish) 또는 토큰 scope가 패키지 scope와 다름(scope를 제한한 토큰은 unscoped 패키지에도 접근할 수 없다).                                                                                                                                 |
| `409` / `E409`                              | 같은 이름·버전이 이미 있거나 게시 중이다. 버전은 불변이므로 버전을 올린다. npm은 보통 클라이언트에서 먼저 거부해 `You cannot publish over the previously published versions` 문구가 나온다. 서버의 409는 사전 조회를 하지 않는 클라이언트나 직접 PUT할 때 보인다. |
| `dist.tarball` 호스트가 다름                | `REGISTRY_URL`이 비었거나 다르다. 요청 origin이 lockfile에 기록된다. `wrangler.jsonc`의 `vars.REGISTRY_URL`을 고쳐 다시 배포하고 lockfile을 갱신한다.                                                                                                             |

## 로컬에서 연습

Cloudflare 계정 없이 같은 흐름(migration → 토큰 발급 → publish/install)을 로컬에서 해 볼 수 있다. 이 저장소의 `apps/worker`와 Miniflare를 쓴다.

```sh
# 1. 이 저장소의 루트에서
bun install
bun run --filter @minpm/cli build
cp apps/worker/.dev.vars.example apps/worker/.dev.vars          # TOKEN_PEPPER=change-me-local-only
printf '%s\n' 'change-me-local-only' > /tmp/minpm-local-pepper   # .dev.vars의 값만. 값을 바꿨다면 같은 값으로

# 2. 로컬 D1에 migration
bun run --filter @minpm/worker db:migrate:local

# 3. 로컬 D1에 토큰 발급 (apps/worker에서 실행한다)
cd apps/worker
MINPM_TOKEN="$(node ../cli/dist/index.mjs token create --local --label local-admin --permission admin --pepper-file /tmp/minpm-local-pepper)"
export MINPM_TOKEN

# 4. 다른 터미널에서 서버 실행 (루트에서)
bun run --filter @minpm/worker dev                 # http://127.0.0.1:8787/
```

- `.dev.vars`와 `.wrangler/state`(로컬 D1·R2)는 wrangler 설정 파일이 있는 디렉터리(`apps/worker`) 기준이다. CLI도 `apps/worker`에서 실행해야 같은 로컬 D1에 쓴다.
- `--local`로 넣은 토큰은 실행 중인 `wrangler dev`에 재시작 없이 반영된다.
- `wrangler d1 migrations apply --local`은 비대화형에서도 프롬프트 없이 적용된다.
- `.dev.vars`는 `TOKEN_PEPPER=<값>` 형식이고 `--pepper-file`에는 값만 든 파일을 준다(위 주의). 예시처럼 값 한 줄 파일을 따로 만들거나 `TOKEN_PEPPER` 환경변수를 쓴다.
- publish/install은 위 smoke test와 같되 주소를 `http://127.0.0.1:8787/`로 하고 `.npmrc`는 `@acme:registry=http://127.0.0.1:8787/`, `//127.0.0.1:8787/:_authToken=${MINPM_TOKEN}`로 쓴다.
  `REGISTRY_URL`이 비어 있어 `dist.tarball`은 요청 origin(`http://127.0.0.1:8787/`)을 쓴다. audit 엔드포인트는 없지만 npm은 404를 무시하고 설치를 마치므로 `--no-audit`은 불필요한 요청을 줄이는 선택이다.
- 이 로컬 흐름은 `tests/e2e`의 자동 테스트(`tests/e2e/test/install-matrix.test.ts`)로 검증된다.
  이 e2e는 시스템의 `npm` 바이너리와 로컬 `wrangler dev`(임시 디렉터리의 로컬 D1·R2)를 쓰고 `bun run test`·`bun run check`에서 기본으로 돈다. `MINPM_E2E=0`을 주면 실제 npm 테스트를 건너뛴다.

## M1에서 아직 안 되는 것

코드(`apps/worker/src/routes/`, `apps/cli/src/index.ts`)로 확인한 현재 범위다. 아래는 오류가 나거나 동작하지 않는 것이 정상이다.

- `npm dist-tag add|rm|ls`: dist-tag 라우트(`GET/PUT/DELETE /-/package/{name}/dist-tags[/{tag}]`)는 있으나 usecase가 구현되지 않아 501을 돌려준다(M2). 게시할 때 `latest`(또는 `npm publish --tag`)는 기록된다.
- pnpm, Yarn, Bun: M2에서 검증한다. M1은 npm만 검증한다.
- `minpm deploy`, `doctor`, `reconcile`, `backup`: 명령은 등록되어 있으나 미구현이다(M3). 배포는 이 문서의 wrangler 절차로 한다.
- 인증은 Bearer 토큰만 쓴다. `npm login` 웹 플로우는 없다. 셀프 발급은 `minpm login`(loopback)만 있고 `--device`는 없다.
  CI 게시는 npm trusted publishing으로 할 수 있다([CI에서 게시하기](ci-publishing.md)). 호스트 루트 배포와 GitHub Actions만 지원한다.
- `minpm login`은 `~/.npmrc`만 쓴다. Yarn Modern(`~/.yarnrc.yml`)은 M2에서 Yarn을 검증할 때 더한다.
- public proxy(npmjs 대리)와 unpublish는 없다.

minpm 버전을 올리는 절차는 [업그레이드](upgrade.md)에 있다.

## 이 저장소에서 시험 배포

`apps/worker/wrangler.jsonc`는 로컬 개발(`wrangler dev`)과 테스트(vitest), 시험 배포용이다. 운영 값은 이 파일에 적거나 커밋하지 않는다.

```sh
cd apps/worker
bun run wrangler deploy --dry-run --outdir dist    # 계정 없이 설정과 번들 확인 (CI와 같다)
bun run wrangler login
bun run wrangler d1 create minpm-metadata --no-update-config
bun run wrangler d1 migrations apply DB --remote
bun run wrangler deploy --secrets-file <TOKEN_PEPPER=<값> 한 줄이 든 파일>   # 첫 시험 배포
```

순서는 위 첫 배포와 같다. migration을 먼저 적용하고, pepper는 값만 담은 파일로 보관해 같은 값으로 secret 파일을 만들고 토큰을 발급한다.
토큰 발급은 `apps/worker`에서 `--config wrangler.jsonc`(기본)로 실행한다.

## 확인할 것

- R2 bucket에 public URL(r2.dev, custom domain)이 없어야 한다 (§6.1).
- private 응답에 `Cache-Control: private, no-store`가 붙는지 확인한다.
- `*.workers.dev`와 preview URL에서 레지스트리가 응답하지 않는지 확인한다.
