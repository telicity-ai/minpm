# ADR-06: 토큰 모델과 발급 경로

- 상태: 채택 (토큰 형식·만료·Bearer 인증·운영자 CLI는 M1에서, `minpm login`은 [#3](https://github.com/telicity-ai/minpm/issues/3)에서 구현)
- 관련: spec §6.1(토큰), §6.2(`npm login` 미지원), INV-4, ADR-02

## 배경

minpm을 운영하는 팀은 조직 구성원과 CI에게 레지스트리 접근 권한을 줘야 한다. 운영자가 `minpm token create`로
토큰을 하나씩 발급하는 방식만으로는 아래 문제가 남는다.

- 사람이 늘수록 운영자가 발급과 재발급을 모두 맡는다.
- 토큰 원문을 사람에게 전달하는 경로가 정해져 있지 않다. 복사·붙여넣기는 브라우저 확장 등의 clipboard 공격에 노출된다.
- CI에 장기 publish 토큰을 저장해야 한다.
- §6.1은 "prefix 조회 + 시간 일정 비교"를 요구하지만, 토큰 형식과 조회 키가 정해지지 않았었다.

패키지 매니저(npm, pnpm, Yarn Modern, Bun)는 `.npmrc`의 `_authToken`을 `Authorization: Bearer`로 보내는 것 말고는 인증 방식이 없다.
SSO 리디렉션도, Cloudflare Access service token 헤더도 공통으로 처리하지 못한다. 플러그인 방식도 공통으로 쓸 수 있는 것이 없다
(npm·Bun은 플러그인이 없고, Yarn과 pnpm만 일부 지원한다).

## 결정

### 1. 레지스트리 API의 자격증명은 minpm 토큰 하나다

npm API 경로(packument, tarball, publish, dist-tag, whoami)는 minpm 토큰(Bearer)으로만 인증한다.
이 경로에는 Cloudflare Access를 걸지 않는다. 다른 자격증명(Access JWT, OIDC JWT)은 minpm 토큰을 **발급받는 데만** 쓴다.

| 자격증명              | 발급                                | 쓰는 곳                                                                                         | 검사                                                         |
| --------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| minpm 토큰            | CLI, SSO 셀프 발급, OIDC 교환       | npm API 경로                                                                                    | Worker: id 조회 + pepper keyed hash 시간 일정 비교           |
| Cloudflare Access JWT | Cloudflare Access (조직 IdP 로그인) | `/-/web/*`                                                                                      | Worker: 서명(팀 JWKS), `iss`, `aud`, `exp`                   |
| CI OIDC JWT           | GitHub Actions 등                   | `/-/npm/v1/oidc/token/exchange/package/{name}` ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md)) | Worker: 서명(provider JWKS), `iss`, `aud`, `exp` + 신뢰 정책 |

권한은 `read` < `publish` < `admin` 계층과 패키지 제한(scope·패키지 허용 목록, `registry-core/src/domain/policy.ts`)을 쓴다.
패키지 단위 허용과 저장 형태(컬럼과 `token_grants`)는 [ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §5에서 정한다.

JWT 서명 검증은 [`jose`](https://github.com/panva/jose)를 쓴다. JWKS 조회·캐시, 알고리즘 고정, `exp`·`nbf` 시계 오차 처리를
직접 구현하면 보안 코드가 늘어나고, jose는 의존성이 없고 Web Crypto만 쓰므로 Workers에서 그대로 돈다.
Access는 Cloudflare 전용이라 검증 코드는 `apps/worker`에 두고, jose도 worker의 런타임 의존성으로만 둔다.

### 2. 토큰 형식: `minpm_<id>_<secret>`

```
minpm_<id: base32 소문자 16자>_<secret: base62 43자 (약 256비트)>
```

- 두 부분 모두 `_`가 없는 알파벳(base32 소문자, base62)을 쓴다. 그래서 `_`로 나누면 항상 세 조각이 나오고,
  터미널에서 더블클릭 한 번으로 토큰 전체가 선택된다. base64url은 `_`와 `-`를 포함하므로 쓰지 않는다.
- `id`는 공개 식별자다. D1 `tokens.public_id`(UNIQUE)로 한 번에 찾는다. 이것이 §6.1의 "prefix 조회"다.
- `secret`은 `HMAC-SHA256(TOKEN_PEPPER, secret)`으로 해시해 `token_hash`와 시간 일정 비교한다. 원문은 저장하지 않는다.
- `minpm_` 접두어는 secret scanning(GitHub custom pattern 등)과 로그 마스킹이 토큰을 알아보게 한다.
- 형식이 맞지 않거나 id가 없거나 해시가 다르면 모두 같은 401을 돌려준다. 어느 단계에서 실패했는지 응답과 로그로 구분하지 않는다.
- 형식 파싱과 검증 규칙은 `registry-core/src/domain/token.ts`에 둔다. 해시 계산(Web Crypto)은 런타임 중립이므로 같은 곳에 둔다.

### 3. 토큰 전달은 화면을 거치지 않는다

| 대상          | 방식                                                                                                   | 토큰 원문이 브라우저·클립보드에 나오나 |
| ------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| 개발자 기기   | `minpm login`: loopback redirect + PKCE (RFC 8252)                                                     | 아니오                                 |
| SSH·원격 환경 | `minpm login --device`: device authorization flow (RFC 8628)                                           | 아니오                                 |
| CI            | npm trusted publishing: OIDC JWT를 짧은 토큰으로 교환 ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md)) | 아니오                                 |
| 운영자        | `minpm token create`                                                                                   | 터미널에 1회                           |

loopback 흐름:

1. CLI가 `code_verifier`(32바이트 난수의 base64url), `code_challenge = base64url(SHA-256(code_verifier))`, `state`를 만든다.
2. CLI가 `127.0.0.1`의 임의 포트에 임시 서버를 열고 브라우저로 `GET /-/web/authorize`를 연다.
   `redirect_uri`는 `http://127.0.0.1:<port>/` 형태만 허용한다(경로 `/`, 쿼리·fragment·userinfo 없음). `code_challenge_method`는 `S256`만 받는다.
3. 사용자가 Access로 로그인하면 Worker가 Access JWT를 검증하고 승인 화면을 보여 준다.
   화면에는 Access 이메일, 발급할 권한과 수명, 돌아갈 주소(포트), CLI가 보낸 기기 이름을 표시한다.
4. 승인(`POST /-/web/authorize`)하면 Worker는 **일회용 code만** `redirect_uri?code=…&state=…`로 리디렉션한다. 거부하면 `error=access_denied`를 보낸다.
5. CLI는 `state`가 자신이 보낸 값과 같은지 확인한 뒤 `POST /-/auth/token`에 `code`, `code_verifier`, `redirect_uri`를 보내 토큰을 받는다.
6. CLI는 받은 토큰을 `~/.npmrc`에 레지스트리 주소 키(`//host/path/:_authToken`)로 쓰고 파일 권한을 `0600`으로 둔다.

- code는 256비트 난수이고, D1에는 SHA-256 해시만 저장한다. 60초 안에 만료되고 한 번만 쓸 수 있다(꺼낼 때 지운다).
- 교환은 `redirect_uri`가 승인 때와 같고 `code_verifier`가 `code_challenge`와 맞을 때만 성공한다. 실패 이유는 구분하지 않고 `invalid_grant`다.
- 승인 `POST`는 `Origin`이 레지스트리 origin과 같아야 받는다(CSRF). 승인 화면은 `frame-ancestors 'none'`으로 다른 사이트에 끼워 넣지 못한다.
  승인 화면의 `Referrer-Policy`는 `same-origin`이다(`no-referrer`면 브라우저가 폼 POST에 `Origin: null`을 보낸다).
- `/-/auth/token` 응답과 승인 화면은 `Cache-Control: no-store`다.
- device: 승인 화면에 요청한 기기 정보와 권한을 보여 준다. user code는 10분 안에 만료된다. CLI 폴링에는 간격 제한을 둔다.
- Yarn Modern(`~/.yarnrc.yml`) 기록은 M2 설치 매트릭스에서 Yarn을 검증할 때 더한다.
- `~/.npmrc`가 평문인 것은 사용자 기기 보안의 책임 범위로 본다. minpm은 전달 경로와 토큰의 수명·권한·회수만 책임진다.

### 4. 만료는 필수다

만료 없는 토큰은 만들지 않는다. 기본값과 최댓값은 `registry-core/src/domain/limits.ts`의 `TOKEN_TTL_DAYS`로 두고 CLI와 웹이 같은 규칙을 쓴다.
OIDC 교환 토큰은 분 단위라 `OIDC_TOKEN_TTL_MS`를 따로 둔다([ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §5).
아래 숫자는 초기값이며 구현하면서 조정할 수 있다.

| 토큰                    | 기본 | 최대                                                           |
| ----------------------- | ---- | -------------------------------------------------------------- |
| `read`                  | 90일 | 180일                                                          |
| `publish`               | 30일 | 90일                                                           |
| `admin` (CLI로만 발급)  | 7일  | 30일                                                           |
| OIDC 교환으로 받은 토큰 | 15분 | 15분 (고정, [ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §5) |

- 토큰마다 발급 주체(`subject`: Access 이메일, OIDC `sub`, CLI 운영자 라벨)와 발급 경로(`issued_via`)를 기록한다.
  `issued_via`는 `cli`(운영자 CLI), `web`(브라우저 승인 화면을 거친 `minpm login`), `device`, `oidc`다.
- Access 정책에서 사람을 빼도 이미 받은 토큰은 남는다. 그래서 `minpm token revoke --subject <email>`로 한꺼번에 회수한다.
- 남은 기간을 `minpm token list`, 웹 화면, `/-/whoami` 응답에 보여 준다.
- `TOKEN_PEPPER`를 바꾸면 모든 토큰이 무효가 된다. 이것은 비상 수단이며 정기 교체 절차로 쓰지 않는다.

### 5. 셀프 발급은 `read`만 준다

Access를 통과한 사람이 스스로 받는 토큰(`web`, `device`)은 `read` 권한, scope 제한 없음, `read` 기본 수명이다.
Access 정책은 "누가 패키지를 설치하고 토큰을 받을 수 있는가"만 정하고, 게시 권한은 정하지 않는다.
게시는 운영자가 CLI로 발급한 `publish` 토큰이나 CI의 OIDC 교환으로 한다.

나중에 상한을 올려도(그룹에 따라 `publish` 허용 등) 이미 발급된 토큰과 호환된다. 반대로 처음부터 열었다가 닫으면 그렇지 않다.
상한을 바꾸는 규칙(그룹, RBAC)은 별도 ADR로 정한다.

### 6. 인증 없는 auth 엔드포인트와 INV-4

아래 엔드포인트는 minpm 토큰 없이 받는다. 라우트 선언에서 `permission: null`과 함께 `auth`를 적는다.

| 경로                                                | `auth`   | 받는 자격증명                 | 구현 시기                                                     |
| --------------------------------------------------- | -------- | ----------------------------- | ------------------------------------------------------------- |
| `GET /-/web/authorize`                              | `access` | Access JWT                    | #3 (`minpm login`)                                            |
| `POST /-/web/authorize`                             | `access` | Access JWT                    | #3 (`minpm login`)                                            |
| `POST /-/auth/token`                                | `flow`   | 일회용 code + `code_verifier` | #3 (`minpm login`)                                            |
| `POST /-/auth/device`                               | `flow`   | 없음 (device 세션 시작)       | `--device`                                                    |
| `POST /-/auth/device/token`                         | `flow`   | device code (폴링)            | `--device`                                                    |
| `POST /-/npm/v1/oidc/token/exchange/package/{name}` | `oidc`   | CI OIDC JWT                   | OIDC 교환 ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §7) |

INV-4("인증 전에는 R2/D1을 조회하지 않는다")에 아래 예외를 둔다.

- 이 엔드포인트들은 **auth 상태**(auth code, device 세션, OIDC 신뢰 정책, `tokens` 발급)만 읽고 쓴다.
  패키지 데이터(R2, D1의 packages·versions·dist_tags)에는 닿지 않는다.
- 이 경계는 타입으로 강제한다. `auth`를 적은 라우트의 핸들러는 `RequestContext`(패키지 포트와 `env`)가 아니라
  `FlowContext`(`flow`)나 `AccessContext`(`access`, 검증된 Access 신원 포함)를 받는다. 여기에는 `AuthStore`와 pepper(`AuthDeps`)만 있고 바인딩(`env`)은 없다.
  게이트(`routing/define.ts`)는 이 라우트에서 패키지 데이터 어댑터 팩토리(`makeContext`)를 부르지 않는다. `auth-flow.test.ts`가 이를 검사한다.
- `auth: "access"` 라우트는 Access JWT 검증을 통과하기 전에는 auth 상태도 조회하지 않는다. 검증 실패와 설정 누락은 fail-closed(403)다.
- `auth: "flow"` 라우트에는 Workers Rate Limiting 바인딩(`AUTH_RATE_LIMIT`, 클라이언트 IP + 라우트 이름 기준)을 건다.
  바인딩이 없으면 fail-closed(503)다. `/-/web/*`는 Access가 앞에서 막으므로 rate limit을 걸지 않는다.

### 7. 배포 요구사항

- `workers_dev: false`, `preview_urls: false`는 권장이 아니라 **필수**다. Access를 거치지 않는 주소가 생기기 때문이다.
  Worker의 Access JWT 직접 검증이 이를 이중으로 막는다.
- Access 애플리케이션은 `REGISTRY_URL` 아래 `/-/web/*` 경로에만 만든다. `wrangler.jsonc`로는 만들 수 없으므로 배포 문서의 수동 절차로 안내하고, 이후 `minpm deploy`가 맡는다.
- 배포 프로젝트와의 계약이 늘어난다.

  | 이름                 | 종류                 | 값                                                         |
  | -------------------- | -------------------- | ---------------------------------------------------------- |
  | `ACCESS_TEAM_DOMAIN` | var                  | `<team>.cloudflareaccess.com`. 비우면 `/-/web/*`는 403이다 |
  | `ACCESS_AUD`         | var                  | Access 애플리케이션의 AUD 태그                             |
  | `AUTH_RATE_LIMIT`    | Rate Limiting 바인딩 | auth 엔드포인트의 IP별 요청 상한                           |

- OIDC 신뢰 정책은 D1에 두고 CLI(`minpm trust ...`)로 관리한다. 정책 모델은 [ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §4다.

### 8. 로그

Authorization 헤더, 토큰, code, `code_verifier`, device code, Access JWT, OIDC JWT를 로그에 남기지 않는다.
토큰을 가리킬 때는 `public_id`만 쓴다.

## 결정하지 않은 것

- **셀프 발급 상한을 올리는 규칙.** Access 그룹에 따라 `publish`를 줄지, scope·패키지별 권한, 사용자·그룹(RBAC) 개념을 둘지. 별도 ADR로 정한다.
- 웹에서 토큰을 복사하는 방식(fallback)을 둘지. 지금은 만들지 않는다. `minpm login`이 막히는 환경이 확인되면 `--device`와 함께 정한다.

## 결과

- 운영자는 Access 정책으로 "누가 패키지를 쓰고 토큰을 받을 수 있는가"를 한곳에서 정한다. 개별 `read` 토큰 발급은 운영자가 맡지 않는다.
- 패키지 매니저 쪽은 바뀌지 않는다. 네 매니저 모두 `.npmrc`의 Bearer 토큰만 쓴다.
- 일반 사용자도 `minpm login`을 위해 CLI를 한 번 실행한다(`@minpm/cli`를 npm에 공개하면 `npx`로 충분하다). 운영자만 minpm을 알면 된다는 전제가 이만큼 약해진다.
- 인증이 없는 라우트가 `/-/ping` 하나에서 여러 개로 늘어난다. 6절의 경계(`FlowContext`·`AccessContext`, rate limit)가 INV-4를 대신 지킨다.
- D1 스키마: migration 0002가 `tokens`에 `public_id`, `subject`, `issued_via`를 더하고 `expires_at`을 NOT NULL로 바꿨다.
  migration 0003이 `auth_codes`를 만든다. device 세션 테이블은 그 기능과 함께 추가한다. OIDC 신뢰 정책과 `jti` 테이블은 migration 0004([ADR-07](ADR-07-ci-oidc-trusted-publishing.md))가 만든다.
  migration 0004는 `tokens.scopes_json`도 `permission`·`package_access` 컬럼과 `token_grants` 테이블로 바꾼다(ADR-07 §5).

## 구현 순서

1. ~~토큰 형식·해시·만료 정책, `AuthStore` 포트와 D1 migration~~ (M1)
2. ~~Bearer 토큰 인증, `minpm token create/list/revoke`~~ (M1)
3. Access JWT 검증, `/-/web/authorize`, `/-/auth/token`, `minpm login`(loopback + PKCE)
4. `minpm login --device`
5. OIDC 교환과 신뢰 정책 ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md))
6. 배포 문서의 Access 설정 절차, e2e 설치 매트릭스
