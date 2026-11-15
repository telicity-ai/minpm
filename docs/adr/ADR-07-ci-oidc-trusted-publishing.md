# ADR-07: CI OIDC 교환 (npm trusted publishing)

- 상태: 채택 (구현: [#20](https://github.com/telicity-ai/minpm/issues/20), 운영 문서: [CI에서 게시하기](../operations/ci-publishing.md))
- 관련: [ADR-06](ADR-06-token-issuance.md) §1(자격증명), §4(만료), §6(인증 없는 auth 엔드포인트), §8(로그), INV-4

## 배경

CI가 게시하려면 지금은 운영자가 `minpm token create --permission publish`로 만든 장기 토큰(최대 90일)을 CI secret에 저장해야 한다.
ADR-06은 이것을 CI OIDC JWT를 짧은 minpm 토큰으로 바꾸는 방식으로 대체하기로 하고, 경로를 `/-/oidc/exchange`로 적어 두었다.

그런데 npm CLI(11.5.1 이상)에는 이 교환이 이미 들어 있다(npmjs.com의 trusted publishing). npm 11.19.0의 `lib/utils/oidc.js`와
`lib/commands/publish.js`로 확인한 클라이언트 동작은 아래와 같다.

- `npm publish`는 실제 게시 전에 항상 교환을 시도한다. GitHub Actions, GitLab CI, CircleCI에서만 동작한다.
- GitHub Actions에서는 `ACTIONS_ID_TOKEN_REQUEST_URL`로 OIDC JWT를 받는다(`permissions: id-token: write` 필요).
  `audience`는 `npm:<레지스트리 hostname>`이다. GitLab·CircleCI는 `NPM_ID_TOKEN` 환경 변수로 JWT를 넘긴다.
- 교환 요청은 `POST /-/npm/v1/oidc/token/exchange/package/<escapedName>`이고, JWT를 `Authorization: Bearer`로 보낸다. 본문은 없다.
- 응답 본문의 `token`을 그 레지스트리의 `_authToken`으로 설정한 뒤 게시한다.
- 교환이 실패하면 오류 없이 넘어가고 기존 자격증명으로 게시를 시도한다. 실패 이유는 `--loglevel verbose`에서 응답의 `message`로만 보인다.
- 교환 주소를 `new URL('/-/npm/...', registry)`로 만들기 때문에 레지스트리 주소의 하위 경로가 빠진다.
  `https://example.com/npm/`이면 `https://example.com/-/npm/v1/oidc/token/exchange/package/...`로 보낸다.

npmjs.com 쪽 규칙([trusted publishers](https://docs.npmjs.com/trusted-publishers)):

- trusted publisher는 패키지마다 설정한다(패키지당 최대 10개).
- GitHub Actions는 organization 또는 user, repository, workflow 파일 이름이 필수이고 environment는 선택이다. 모든 값은 대소문자를 구분해 정확히 맞아야 한다.
- GitHub-hosted runner만 지원한다. self-hosted runner는 지원하지 않는다.
- `workflow_call`로 불린 workflow는 부른 쪽(caller) workflow 이름으로 검사한다.
- 교환한 자격증명은 짧게 살고, 그 workflow와 패키지에만 쓰이며, 다시 쓸 수 없다.
- private 의존성 설치(`npm install`)에는 trusted publishing을 쓰지 않는다. 설치에는 read-only 토큰을 쓰라고 안내한다.

pnpm, Yarn, Bun이 같은 교환을 하는지는 확인하지 못했다. npm 문서는 npm CLI만 다루고, 로컬 Bun 1.4.3 바이너리에는 교환 경로가 없다.

실제 npm CLI(11.19.0)가 minpm의 교환 경로를 `@scope%2fname` 형태로 부르고 401 응답의 `message`를 읽는 것은
e2e(`tests/e2e`, `wrangler dev`)로 확인했다. 성공 경로는 GitHub 서명 키가 필요해서 worker 테스트(로컬 JWKS)로 본다.

## 결정

npmjs.com의 trusted publishing을 그대로 따른다. CLAUDE.md의 "npm 레지스트리 표준을 따른다. 독자 규칙을 만들지 않는다"를 적용한 것이다.

### 1. 엔드포인트는 npm 표준 경로 하나다

```
POST /-/npm/v1/oidc/token/exchange/package/{name}
Authorization: Bearer <CI OIDC JWT>

200 { "token": "minpm_<id>_<secret>" }
```

- ADR-06의 `/-/oidc/exchange`는 만들지 않는다. 교환 스크립트나 composite action도 만들지 않는다.
  CI에는 `permissions: id-token: write`, npm 11.5.1 이상(Node 22.14.0 이상), `.npmrc`의 레지스트리 설정만 있으면 된다.
- `{name}`은 다른 라우트처럼 `@scope%2fname`과 `@scope/name`을 모두 받는다. 게시 대상이므로 신규 패키지 이름 규칙으로 검증한다.
- 응답은 `Cache-Control: no-store`다.
- 실패 응답은 모두 같은 401이고, 본문에 npm이 읽는 `message`를 담는다. 서명·`aud`·만료·정책 불일치·재사용을 응답으로 구분하지 않는다.
- pnpm·Yarn·Bun을 쓰는 프로젝트도 CI 게시 단계는 `npm publish`로 한다고 문서에 적는다.

### 2. 호스트 루트 배포에서만 지원한다

npm이 교환 주소에서 하위 경로를 버리므로 `REGISTRY_URL`에 하위 경로가 있는 배포에서는 이 교환을 쓸 수 없다.
그런 배포를 위한 별도 엔드포인트는 만들지 않는다. 그것은 독자 규칙이고, 이를 부를 스크립트도 따로 유지해야 한다.
하위 경로 배포는 운영자가 발급한 `publish` 토큰을 그대로 쓴다. 배포 문서에 이 제약을 적는다.

하위 경로 배포에서도 npm은 교환 요청을 보낸다. 그래서 `id-token: write`가 있는 job(provenance 때문에 흔하다)의
`npm publish`는 OIDC JWT를 호스트 루트에서 응답하는 다른 서비스에 Bearer로 보낸다. 그 서비스는 수 분 동안 유효하고
`aud`가 `npm:<hostname>`인 JWT를 받는다. 이 `aud`를 받아 주는 곳이라면 어디든 그 JWT로 교환을 시도할 수 있다.
배포 문서에 이 위험을 함께 적고, 하위 경로 배포의 게시 job에는 `id-token: write`를 주지 말라고 안내한다.

### 3. JWT 검증

provider 설정(issuer, JWKS 주소, 클레임 매핑)은 운영자가 바꾸는 설정이 아니라 코드 안의 상수 표로 둔다.
운영자가 JWKS 주소를 넣을 수 있으면 아무 키나 신뢰하게 되기 때문이다. 처음 지원하는 provider는 GitHub Actions 하나다.

| 항목     | GitHub Actions                                                 |
| -------- | -------------------------------------------------------------- |
| `iss`    | `https://token.actions.githubusercontent.com`                  |
| JWKS     | `https://token.actions.githubusercontent.com/.well-known/jwks` |
| 알고리즘 | `RS256` 고정                                                   |
| `aud`    | `npm:<ctx.registryUrl의 hostname>`과 정확히 같아야 한다        |
| runner   | `runner_environment`가 `github-hosted`여야 한다                |

- 서명, `iss`, `aud`, `exp`, `nbf`는 jose(`jwtVerify`)로 검사한다. JWKS는 Access 검증(`apps/worker/src/access.ts`)처럼 isolate 안에서 재사용한다.
- `jti`, `sub`, `repository`, `repository_owner`, `workflow_ref`가 없으면 거부한다.
- GitHub Enterprise의 사용자 지정 issuer와 self-hosted runner는 지원하지 않는다(npmjs.com과 같다).
- GitLab·CircleCI는 npm 클라이언트가 이미 지원하므로, 나중에 이 표에 issuer와 클레임 매핑을 더하는 것으로 지원한다.

### 4. 신뢰 정책은 패키지 단위다

npmjs.com의 trusted publisher와 같은 모양으로 D1에 둔다(migration 0004).

| 필드        | GitHub 클레임과의 비교                                                                |
| ----------- | ------------------------------------------------------------------------------------- |
| package     | 요청 경로의 패키지 이름과 같아야 한다                                                 |
| owner       | `repository_owner`와 같아야 한다                                                      |
| repository  | `repository`가 `<owner>/<repository>`와 같아야 한다                                   |
| workflow    | `workflow_ref`(`owner/repo/.github/workflows/<file>@<ref>`)의 파일 이름과 같아야 한다 |
| environment | 지정하면 `environment` 클레임과 같아야 한다. 비우면 검사하지 않는다                   |

- 모든 비교는 대소문자를 구분하는 정확 일치다. 와일드카드와 scope 단위 정책은 두지 않는다.
- 패키지당 정책은 최대 10개다. 하나라도 맞으면 교환한다. 어느 정책이 맞든 결과(그 패키지의 `publish` 토큰)는 같다.
- `workflow`는 caller workflow의 파일 이름이다. `workflow_ref`가 caller를 가리키므로 npmjs.com의 `workflow_call` 동작과 같다.
- npmjs.com과 달리 패키지가 아직 없어도 정책을 등록할 수 있다. npmjs.com의 제한은 소유권 확인 때문인데,
  minpm에서는 운영자가 모든 패키지의 소유자다. 그래서 첫 게시부터 OIDC로 할 수 있다.
- 정책 조회는 auth 상태다. 패키지 데이터(packages·versions·dist_tags)를 읽지 않는다(6절).

### 5. 교환 토큰은 그 패키지 하나에만 쓸 수 있다

| 항목         | 값                                                  |
| ------------ | --------------------------------------------------- |
| 권한         | `publish`                                           |
| 패키지 제한  | 요청한 패키지 하나                                  |
| 수명         | 15분 고정 (`OIDC_TOKEN_TTL_MS`)                     |
| `subject`    | OIDC `sub` (예: `repo:acme/ui:environment:release`) |
| `label`      | `github:<repository>` (`/-/whoami`의 `username`)    |
| `issued_via` | `oidc`                                              |

- 지금 토큰 제한은 scope 단위(`packageScopes`)뿐이라 `@acme/ui` 정책이 `@acme/*` 전체에 게시할 수 있는 토큰을 주게 된다.
  그래서 토큰에 패키지 단위 허용 목록을 더하고, `checkAccess`가 scope 허용과 패키지 허용을 한 목록으로 판정하게 한다.
- 클라이언트가 수명을 요청하지 않으므로 ADR-06 §4의 "기본 15분, 최대 1시간"은 15분 고정으로 바꾼다.
- 정책을 지워도 이미 발급한 토큰(최대 15분)은 남는다. 바로 막으려면 `minpm token revoke --subject <sub>`를 쓴다.

#### 토큰 권한은 JSON이 아니라 컬럼에 둔다

지금 `tokens.scopes_json`은 `{"permission": ..., "packageScopes": [...]}`이고, `packageScopes`가 없으면 제한이 없다.
패키지 목록을 이 JSON에 키로 더하면 아래 문제가 생긴다.

- **fail-open.** `parseScopes`(`metadata-d1/src/d1-auth-store.ts`)는 모르는 키를 무시한다.
  롤백했거나 배포 중인 이전 버전 Worker가 `{"permission":"publish","packages":["@acme/ui"]}`를 읽으면 모든 패키지에 게시할 수 있는 토큰이 된다.
- **DB 제약이 없다.** `tokens`에는 Worker(`insertToken`)와 CLI(`token-sql.ts`가 `wrangler d1 execute`로 쓰는 SQL) 두 곳이 쓴다.
  두 경로가 함께 기대는 검사는 DB의 CHECK인데, JSON 안의 `permission`에는 그것이 없다. 같은 auth 상태인 `issued_via`·`auth_codes.permission`은 CHECK가 있는 컬럼이다.
- **SQL로 찾을 수 없다.** "publish 토큰 목록", "`@acme/ui`에 게시할 수 있는 토큰 회수" 같은 조회를 SQL로 할 수 없다.

그래서 migration 0004에서 `tokens`를 다시 만들고 권한을 컬럼과 하위 테이블로 옮긴다.

```sql
CREATE TABLE tokens (
  -- ... 기존 컬럼 (scopes_json 제외)
  permission TEXT NOT NULL CHECK (permission IN ('read', 'publish', 'admin')),
  -- 'all' = 패키지 제한 없음, 'listed' = token_grants에 있는 것만 허용 (행이 없으면 아무것도 허용하지 않는다)
  package_access TEXT NOT NULL CHECK (package_access IN ('all', 'listed')),
  -- ...
);

CREATE TABLE token_grants (
  token_id INTEGER NOT NULL REFERENCES tokens (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('scope', 'package')),
  -- scope는 `@acme`, package는 `@acme/ui`
  value TEXT NOT NULL,
  PRIMARY KEY (token_id, kind, value)
);

CREATE INDEX token_grants_value ON token_grants (kind, value);
```

- **"제한 없음"은 명시적인 값이다.** "grant 행이 없으면 제한 없음"으로 두면 grant INSERT가 빠지거나 실패했을 때 다시 fail-open이 된다.
  그래서 `package_access = 'listed'`에 행이 없으면 아무것도 허용하지 않는다(지금 `packageScopes: []`의 의미와 같다).
- **토큰과 grant는 넓어지지 않는 순서로 쓴다.** Worker는 D1 `batch`(트랜잭션)로 한 번에 쓴다.
  CLI(`wrangler d1 execute --command`)는 트랜잭션을 기대하지 않는다. `'listed'` 토큰을 먼저 넣고 다음 문장에서 grant를 넣으므로,
  두 번째 문장이 실패해도 토큰은 더 적게 허용할 뿐이다. 제한 없는 토큰(`'all'`)은 한 문장이다.
- **인증 조회는 D1 왕복 한 번이다.** `public_id`로 토큰을 찾을 때 grant를 JOIN이나 서브쿼리로 함께 읽는다.
- **기존 행은 변환해 옮긴다.** `permission`은 그대로, `packageScopes`가 없으면 `all`, 있으면 `listed`와 `scope` grant로 옮긴다.
  지금 코드도 쓰지 못하는 깨진 `scopes_json` 행은 `read`·`listed`·grant 없음·회수된 상태로 옮긴다. 아무것도 허용하지 않고, 기록만 남는다.
- **`scopes_json`은 지운다.** 이전 버전 Worker는 이 컬럼을 SELECT하다 실패하므로 fail-closed다.
  업그레이드 순서("migration 먼저, 배포 나중")에서는 migration 적용부터 Worker 배포까지 인증 요청이 500이 된다. 업그레이드 문서에 적는다.
- 테이블을 다시 만드는 destructive migration이므로 업그레이드 문서의 규칙대로 백업 필요 표시를 단다.
- 포트(`TokenRecord`)와 도메인(`TokenScopes`)은 `permission`과 `grants`(scope·package 목록, 또는 제한 없음)로 바꾼다.
  `d1-auth-store`, `token-sql`, CLI `token create/list`, `authStoreContract`를 함께 고친다.

### 6. 같은 JWT는 한 번만 교환한다

- `(iss, jti)`를 JWT의 `exp`까지 D1에 기록한다(migration 0004). 이미 있으면 401이다.
- `auth_codes`처럼 기록할 때 만료된 행을 함께 지운다.
- 순서는 JWT 검증 → 정책 일치 → `jti` 기록 → 토큰 발급이다. 검증이나 정책에서 떨어진 JWT는 `jti`를 쓰지 않는다.

### 7. INV-4와 라우팅

- ADR-06 §6의 auth 엔드포인트에 `auth: "oidc"` 종류를 더한다. `access`가 Access JWT를 게이트에서 검증하듯,
  게이트가 요청 상한(`AUTH_RATE_LIMIT`) → 패키지 이름(신규 규칙, 400) → OIDC JWT(401) 순서로 검사한 뒤에만 핸들러를 부른다.
  그래서 서명을 검증하기 전에는 auth 상태(신뢰 정책, `jti`)도 조회하지 않는다.
- 핸들러는 `OidcContext`(`FlowContext` + 검증한 패키지 이름과 클레임)를 받는다. 패키지 데이터 포트와 `env`는 없다(INV-4 예외의 경계).
- 하위 경로 `REGISTRY_URL`에서 호스트 루트로 온 교환 요청은 레지스트리 밖 경로라 404다.
- `toRoutingPath()`가 `/-/npm/v1/oidc/token/exchange/package/` 뒤의 이름을 한 세그먼트로 합치게 한다.
  `test/routing.differential.test.ts`의 오라클(`test/support/legacy-router.ts`)도 함께 고친다.
- `AuthStore`에 정책 조회와 `jti` 기록을 더한다. `authStoreContract`도 함께 늘린다.

### 8. 운영자 CLI

`minpm token`처럼 `wrangler d1 execute`로 D1에 직접 쓴다.

```
minpm trust add <package> --github <owner>/<repository> --workflow <file.yml> [--environment <name>]
minpm trust list [<package>]
minpm trust remove <id>
```

- 패키지 이름은 `parsePackageName()`의 신규 패키지 규칙으로 검증한다.
- `--workflow`는 `.yml`·`.yaml`로 끝나는 파일 이름만 받는다(경로 없음).

### 9. 로그와 정리

- OIDC JWT와 발급한 토큰은 로그에 남기지 않는다(ADR-06 §8).
- 서명 검증을 통과한 JWT가 정책에서 떨어지면 운영자가 정책을 고칠 수 있도록 실패 단계와 `repository`, `workflow_ref`, `environment` 클레임을 로그에 남긴다.
  서명된 클레임은 비밀이 아니다. 서명 검증 전에는 실패했다는 사실만 남긴다.
- 게시할 때마다 `tokens`에 행이 하나씩 늘어난다. `scheduled`에서 만료 후 30일이 지난 `oidc` 토큰 행을 지운다(초기값).

## 결정하지 않은 것

- **CI에서 private 의존성 설치.** npm 방식은 게시만 다룬다. 지금은 read 토큰을 CI secret으로 저장한다(npmjs.com 안내와 같다).
  OIDC로 read 토큰을 받으려면 npm 표준에 없는 엔드포인트와 교환 스크립트가 필요하므로 별도로 정한다.
- **GitLab·CircleCI 지원 시기.** 3절의 표에 더하는 것으로 지원한다.
- **`repository_id`·`repository_owner_id` 고정.** 저장소를 지우거나 이름을 바꾼 뒤 같은 이름을 다시 등록하는 공격을 막는다.
  npmjs.com 설정 항목에는 없다. 조직 소유 private 저장소에서는 위험이 낮으므로 나중에 보안 강화 항목으로 정한다.
- **dist-tag 변경.** npm 11.21.0 이상은 trusted publishing으로 dist-tag도 바꿀 수 있다. 그때 같은 교환 엔드포인트를 부르는지 확인한다.
  부른다면 교환 토큰이 `publish` 권한이라 그대로 동작한다.
- **rate limit 키.** GitHub-hosted runner는 여러 조직이 IP 대역을 함께 쓴다. IP별 상한이 정상 CI 요청을 막는지 확인하고 필요하면 키를 바꾼다.
  알려진 경우: 예시 설정(분당 10회)에서 한 job이 패키지를 10개 넘게 게시하면 11번째부터 429다. 지금은 운영 문서에서 상한을 올리라고 안내한다.

## 결과

- 호스트 루트에 배포한 minpm에서는 CI에 저장하는 게시용 비밀이 없어진다. CI 설정은 npmjs.com trusted publishing과 같다.
- npm 표준에 없는 엔드포인트와 스크립트를 유지하지 않는다.
- 하위 경로 배포와 npm 외 매니저로 게시하는 CI는 이 교환을 쓰지 못한다. 전자는 장기 `publish` 토큰을 쓰고, 후자는 게시 단계만 `npm publish`로 바꾼다.
- 토큰 모델에 패키지 단위 제한이 생긴다. 토큰 권한이 JSON에서 CHECK가 있는 컬럼과 `token_grants`로 옮겨 가서, 모르는 필드 때문에 권한이 넓어지는 일이 없다.
- D1 migration 0004가 `tokens`를 다시 만들고 `token_grants`, 신뢰 정책, `jti` 테이블을 만든다. `SCHEMA_VERSION`은 4다. destructive migration이다.

## 구현 순서

1. ~~토큰 권한 저장 변경: migration 0004의 `tokens` 재생성과 `token_grants`, `TokenRecord`·`TokenScopes`·`checkAccess`, `token-sql`·CLI, 계약 테스트~~
2. ~~migration 0004의 신뢰 정책·`jti` 테이블, `AuthStore`의 정책 조회·`jti` 기록과 계약 테스트~~
3. ~~라우팅(`toRoutingPath`, `auth: "oidc"` 라우트)과 differential test~~
4. ~~JWT 검증과 교환 핸들러. 로컬 JWKS로 서명한 JWT로 정책 일치·불일치, 만료, 다른 `aud`·`iss`, self-hosted runner, 재사용, 로그를 검사한다~~
5. ~~`minpm trust add/list/remove`~~
6. ~~`scheduled`의 만료 토큰 정리~~
7. ~~운영 문서: GitHub Actions workflow 예시, 하위 경로 제약, `--loglevel verbose` 디버깅~~ ([CI에서 게시하기](../operations/ci-publishing.md))
