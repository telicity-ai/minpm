# CI에서 게시하기 (trusted publishing)

GitHub Actions의 `npm publish`가 CI secret에 저장한 토큰 없이 minpm에 게시하게 한다 ([ADR-07](../adr/ADR-07-ci-oidc-trusted-publishing.md)).
npmjs.com의 [trusted publishing](https://docs.npmjs.com/trusted-publishers)과 같은 방식이다. CI 쪽 설정도 npmjs.com과 같다.

1. job이 GitHub에서 OIDC JWT를 받는다(`permissions: id-token: write`).
2. `npm publish`가 그 JWT로 `POST /-/npm/v1/oidc/token/exchange/package/<name>`을 부른다.
3. minpm이 JWT 서명과 신뢰 정책을 확인하고, **그 패키지 하나에만** 쓸 수 있는 15분짜리 `publish` 토큰을 준다.
4. npm이 그 토큰으로 게시한다.

## 조건

- `REGISTRY_URL`이 **호스트 루트**여야 한다(`https://npm.example.com/`). 하위 경로(`https://example.com/npm/`)에서는 동작하지 않는다(아래 "하위 경로 배포").
- npm CLI 11.5.1 이상, Node 22.14.0 이상.
- GitHub-hosted runner. self-hosted runner와 GitHub Enterprise의 사용자 지정 issuer는 지원하지 않는다(npmjs.com과 같다).
- 게시 명령은 `npm publish`다. pnpm·Yarn·Bun이 같은 교환을 하는지는 확인하지 않았다. 이 매니저를 쓰는 프로젝트도 게시 단계만 `npm publish`로 한다.
- 배포에 `AUTH_RATE_LIMIT` 바인딩이 있어야 한다([배포 계약](deploy.md#env-계약)). 없으면 교환은 503이다.
- `npm publish` 한 번이 교환을 한 번 부르고, 교환에는 IP·라우트별 요청 상한이 걸린다. 예시 설정(`simple: { limit: 10, period: 60 }`)이면
  한 job에서 1분 안에 패키지를 10개 넘게 게시할 때 11번째부터 429가 나고, npm은 조용히 저장된 토큰으로 넘어가 401로 실패한다.
  workspace·monorepo를 한 job에서 게시한다면 배포 프로젝트의 `ratelimits`에서 `limit`을 게시할 패키지 수보다 넉넉히 올리거나 게시를 여러 job으로 나눈다.
  GitHub-hosted runner는 여러 조직이 IP 대역을 함께 쓰므로 상한을 너무 낮게 두지 않는다.

## 1. 신뢰 정책 등록 (운영자)

[CLI 실행 준비](deploy.md#cli-실행-준비)와 같은 디렉터리에서 실행한다. 정책은 D1에 `wrangler d1 execute`로 쓴다.

```sh
minpm trust add @acme/ui --github acme/ui --workflow release.yml
minpm trust add @acme/ui --github acme/ui --workflow release.yml --environment npm   # GitHub environment도 요구
minpm trust list [@acme/ui]
minpm trust remove <id>
```

| 옵션                    | 비교하는 OIDC 클레임                                                   |
| ----------------------- | ---------------------------------------------------------------------- |
| `<package>`             | 요청 경로의 패키지 이름                                                |
| `--github <owner/repo>` | `repository_owner`, `repository`                                       |
| `--workflow <file>`     | `workflow_ref`의 파일 이름. `.github/workflows/` 아래 파일 이름만 쓴다 |
| `--environment <name>`  | `environment`. 생략하면 검사하지 않는다                                |

- 모든 값은 대소문자를 구분해 정확히 비교한다. 와일드카드는 없다.
- 정책은 패키지마다 둔다(패키지당 최대 10개). 저장소 하나가 여러 패키지를 게시하면 패키지마다 등록한다.
- 패키지가 아직 없어도 등록할 수 있다. 첫 게시부터 CI로 할 수 있다.
- `--workflow`는 `npm publish`를 실행하는 job이 속한 workflow 파일이다. `workflow_call`로 불린 reusable workflow라면
  그것을 부른 쪽(caller) workflow 파일을 적는다(npmjs.com과 같다).
- 정책을 지워도 이미 발급한 토큰(최대 15분)은 남는다. 바로 막으려면 `minpm token revoke --subject <sub>`를 쓴다.
  `sub`는 `repo:acme/ui:ref:refs/heads/main`이나 `repo:acme/ui:environment:npm` 형태다(`minpm token list`의 SUBJECT 열).

## 2. GitHub Actions workflow

```yaml
# .github/workflows/release.yml
name: release
on:
  push:
    tags: ["v*"]

permissions:
  contents: read
  id-token: write # npm이 OIDC JWT를 받는 데 필요하다

jobs:
  publish:
    runs-on: ubuntu-latest
    # environment: npm   # 정책에 --environment를 줬다면 같은 이름
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm install -g npm@latest # 11.5.1 이상
      - run: npm ci
      - run: npm publish
```

레지스트리는 저장소의 `.npmrc`로 정한다. 토큰 줄은 적지 않는다.

```ini
@acme:registry=https://npm.example.com/
```

- private 의존성을 설치하려면(`npm ci`) 여전히 `read` 토큰이 필요하다. trusted publishing은 게시만 다룬다(npmjs.com과 같다).
  `read` 토큰을 secret으로 두고 `//npm.example.com/:_authToken=${NODE_AUTH_TOKEN}` 줄을 설치 단계에만 쓴다.
- 교환이 성공하면 npm은 받은 토큰을 그 레지스트리의 `_authToken`으로 덮어쓴다. 같은 job에 `read` 토큰 줄이 있어도 게시에는 교환 토큰을 쓴다.

## 실패했을 때

npm은 교환이 실패해도 **오류를 내지 않고** 기존 자격증명으로 게시를 시도한다. 토큰이 없으면 401로 끝난다.
원인은 `npm publish --loglevel verbose`에서 보인다.

```text
npm http fetch POST 401 https://npm.example.com/-/npm/v1/oidc/token/exchange/package/@acme%2fui 45ms
npm verbose oidc Failed token exchange request with body message: OIDC token exchange error - unauthorized
```

`POST 429`이면 요청 상한에 걸린 것이다(위 "조건"). 401은 이유를 구분하지 않는다. Worker 로그(`wrangler tail`, Workers Logs)의 `oidc exchange rejected`에서 단계를 확인한다.

| `stage`  | 뜻                                          | 확인할 것                                                              |
| -------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| `jwt`    | 서명·`iss`·`aud`·만료·필수 클레임 검증 실패 | `id-token: write`, `REGISTRY_URL`의 hostname, GitHub-hosted runner     |
| `runner` | self-hosted runner                          | GitHub-hosted runner로 바꾼다                                          |
| `policy` | 이 패키지에 맞는 정책이 없다                | 로그의 `repository`, `workflowRef`, `environment`와 `minpm trust list` |
| `replay` | 같은 JWT를 두 번 교환했다                   | 보통 재시도다. 새 job에서 다시 실행한다                                |

`jwt` 단계에서는 서명을 확인하기 전이라 클레임을 로그에 남기지 않는다. JWT와 발급한 토큰은 어느 단계에서도 남기지 않는다.

## 하위 경로 배포

npm은 교환 주소를 `new URL('/-/npm/v1/...', registry)`로 만들어 `REGISTRY_URL`의 하위 경로를 버린다.
`https://example.com/npm/`이면 `https://example.com/-/npm/v1/oidc/token/exchange/package/...`로 보내므로 minpm에 닿지 않는다.

- 하위 경로 배포는 운영자가 발급한 `publish` 토큰을 secret으로 쓴다([일상용 토큰](deploy.md#일상용-토큰)).
- 그런 배포의 게시 job에는 `id-token: write`를 주지 않는다. 주면 npm이 OIDC JWT를 호스트 루트에서 응답하는 **다른 서비스**에
  Bearer로 보낸다. 그 JWT는 수 분 동안 유효하고 `aud`가 `npm:<hostname>`이다.

## 교환 토큰

| 항목         | 값                                     |
| ------------ | -------------------------------------- |
| 권한         | `publish`                              |
| 패키지       | 요청한 패키지 하나                     |
| 수명         | 15분                                   |
| `subject`    | OIDC `sub`                             |
| `label`      | `github:<owner>/<repo>` (`npm whoami`) |
| `issued_via` | `oidc`                                 |

같은 JWT는 한 번만 교환할 수 있다. 만료 후 30일이 지난 교환 토큰 행은 cron(`scheduled`)이 지운다.
