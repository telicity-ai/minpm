# 아키텍처

코드는 안쪽 계층일수록 바깥(저장소·HTTP·런타임)을 모른다. 의존은 바깥에서 안쪽으로만 향하고,
이 방향은 [dependency-cruiser](../.dependency-cruiser.cjs)가 `bun run check`와 CI에서 검사한다.

## 계층

```mermaid
flowchart TB
  subgraph apps["apps — 컨트롤러·진입점"]
    worker["worker<br/>HTTP, 라우팅, 인증 게이트"]
    cli["cli<br/>운영 명령"]
  end
  subgraph core["registry-core"]
    usecases["usecases/<br/>publish · resolve · tags"]
    domain["domain/<br/>이름 · 경로 · tarball · 정책 · 한도 · 오류"]
  end
  ports["storage-ports<br/>BlobStore · MetadataStore"]
  subgraph adapters["어댑터"]
    r2["storage-r2"]
    d1["metadata-d1"]
  end

  worker --> usecases
  cli --> domain
  usecases --> domain
  usecases --> ports
  r2 -. 구현 .-> ports
  d1 -. 구현 .-> ports
  worker -- "deps.ts에서만 조립" --> r2
  worker -- "deps.ts에서만 조립" --> d1
```

| 계층       | 위치                         | 책임                                          | 알아도 되는 것                    |
| ---------- | ---------------------------- | --------------------------------------------- | --------------------------------- |
| 컨트롤러   | `apps/worker`, `apps/cli`    | HTTP·CLI 입출력, 라우팅, 인증 게이트          | registry-core 공개 API            |
| 유스케이스 | `registry-core/src/usecases` | 게시, 조회, dist-tag 같은 동작                | domain, storage-ports             |
| 도메인     | `registry-core/src/domain`   | 이름·경로·tarball 규칙, 권한 정책, 한도, 오류 | 같은 domain, 이름 검증 라이브러리 |
| 포트       | `storage-ports`              | 저장소 계약(인터페이스)                       | 없음                              |
| 어댑터     | `storage-r2`, `metadata-d1`  | 포트 구현                                     | 자기 자신과 storage-ports         |

`registry-core`와 `storage-ports`는 런타임 중립이다. Node 내장 모듈과 Workers 전용 API를 쓰지 않는다.

## 패키지 이름은 한 곳에서 해석한다

이름을 읽고, 검증하고, 경로로 만드는 규칙은 `registry-core/src/domain`에만 있다.
worker는 이 함수를 호출할 뿐 `@`, `/`, `-` 같은 형태를 직접 해석하지 않는다.

| 관심사                  | 소유                     | 비고                                                       |
| ----------------------- | ------------------------ | ---------------------------------------------------------- |
| 이름 검증, scope 분해   | `domain/package-name.ts` | `parsePackageName()`만 `PackageName`을 만든다 (brand 타입) |
| URL 경로에서 이름 분리  | `domain/package-path.ts` | `splitPackagePath()`, 예약 세그먼트 `-`                    |
| tarball 경로·파일명·URL | `domain/tarball.ts`      | `tarballPath()`가 `splitPackagePath()`의 역함수            |
| scope 허용 판정         | `domain/policy.ts`       | `isInScope()`                                              |

경로를 만드는 쪽과 읽는 쪽은 서로의 역함수여야 하므로
[package-path.test.ts](../packages/registry-core/test/domain/package-path.test.ts)가 왕복을 검사한다.

## worker의 요청 처리

worker는 [Hono](https://hono.dev)로 라우팅한다. 컨트롤러 계층 안에서도 역할을 나눈다.

```
index.ts → app.ts(handleRequest) ──→ routing/path.ts   경로 정규화
                │                  └→ routing/define.ts  라우트 선언 → Hono 앱 (메서드·이름 검증·인증 게이트)
                └→ routes/index.ts  라우트 선언 표 (경로·권한·핸들러 연결)
                        └→ routes/*.ts  핸들러 (RequestContext를 받아 Response를 만든다)
```

요청 하나의 처리 순서: 레지스트리 주소 확인(500) → base 경로 제거(404) → **경로 정규화(400/404)** → Hono 라우팅(405/404) →
이름 검증(400) → **인증 게이트(INV-4)** → 핸들러.

- **경로 정규화**(`routing/path.ts`): Hono가 경로를 해석하기 전에 원본 pathname을 세그먼트별로 정확히 한 번만 디코딩하고,
  `splitPackagePath()`로 이름을 한 세그먼트로 합친 뒤 다시 인코딩해 Hono에 넘긴다(`getPath` 옵션).
  그래서 `@scope%2fname`과 `@scope/name`이 같은 `/:name` 라우트가 되고, `%252f`는 슬래시가 되지 않으며,
  `%2d` 같은 인코딩된 예약 세그먼트(`-`)도 라우트 구조 판별을 우회하지 못한다.
- **라우트 선언**(`routes/index.ts`): 경로, 메서드, 필요 권한, 이름 검증 목적을 표로 적는다. `permission`은 필수 필드라서
  권한을 안 적은 라우트는 컴파일되지 않는다. null(공개)이 아닌 라우트는 인증을 통과하기 전에는 핸들러와 R2/D1에 닿지 않는다.
- **오라클**: 직접 만들었던 라우터를 `apps/worker/test/support/legacy-router.ts`에 남겨 두었다.
  `routing.differential.test.ts`가 같은 입력 20,000개를 오라클과 실제 파이프라인에 넣어 결과가 같은지 비교한다.
  라우팅이나 Hono 버전을 바꾸면 이 테스트가 인코딩 회귀를 잡는다.

## 포트 계약 테스트와 in-memory 구현

`packages/protocol-tests`는 npm 프로토콜 fixture 외에 포트의 참조 구현(`/memory`)과 계약 스위트(`/contract`)를 둔다.
usecase 테스트는 in-memory 구현으로 어댑터를 기다리지 않고, D1·R2 어댑터는 같은 계약 스위트를 통과해야 한다.
이 두 폴더는 `storage-ports`와 vitest만 import하고, 배포되는 `src`는 가져가지 않는다.
`createMemoryPorts()`는 in-memory 포트 인스턴스 묶음(`blobs`, `metadata`, `tokens`)을 돌려주며, 키 이름이 `RegistryDeps`·`AuthDeps`와 같아 registry-core·worker·fault-injection 테스트가 공유한다.
`metadata-d1/src/token-sql.ts`는 운영자 CLI가 쓰는 순수 SQL 문자열 함수이며, 어댑터 조립 규칙(`composition-root-only`)의 유일한 예외다.
작업 분할과 계약 목록은 [M1 계획](plan/m1.md)을 본다.

## 규칙

`.dependency-cruiser.cjs`의 규칙과 이유. 위반하면 `bun run deps`가 실패한다.

| 규칙                                      | 막는 것                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| `domain-is-pure`                          | domain이 usecases·포트·어댑터·앱·Node 내장 모듈에 의존                    |
| `usecases-depend-inward-only`             | usecases가 domain과 storage-ports 밖을 import (구체 어댑터 포함)          |
| `core-internals-no-barrel`                | registry-core 내부가 `index.ts`를 거쳐 순환                               |
| `core-public-api-only`                    | registry-core 밖에서 domain/usecases 파일을 직접 import                   |
| `ports-are-self-contained`                | storage-ports가 다른 패키지나 npm 패키지에 의존                           |
| `adapters-implement-ports-only`           | 어댑터가 core·앱·다른 어댑터를 import                                     |
| `composition-root-only`                   | `apps/worker/src/deps.ts` 밖에서 R2/D1 어댑터 import                      |
| `worker-routing-is-thin`                  | `routing/`이 core 공개 API·context·http·hono 외에 의존 (핸들러·deps 포함) |
| `worker-handlers-do-not-call-up`          | `routes/` 핸들러가 app·deps·index·routing·라우트 테이블을 import          |
| `worker-route-table-is-wiring-only`       | `routes/index.ts`가 핸들러와 `RouteDef` 타입 외에 의존                    |
| `worker-routes-assembled-in-app-only`     | `app.ts` 밖에서 라우트 테이블을 import                                    |
| `test-support-uses-ports-only`            | protocol-tests의 in-memory 구현·계약 스위트가 포트와 vitest 외에 의존     |
| `production-must-not-import-test-support` | 배포되는 src가 in-memory 구현·계약 스위트를 import                        |
| `no-circular`                             | 순환 의존                                                                 |
| `src-must-not-import-tests`               | 프로덕션 코드가 테스트를 import                                           |
| `no-undeclared-deps`                      | 자기 package.json에 없는 npm 패키지 import                                |
| `no-dev-deps-in-src`                      | src가 devDependencies를 import                                            |

새 패키지나 계층을 만들면 규칙부터 추가한다. 규칙을 바꿀 때는 일부러 위반하는 파일을 만들어
실제로 잡히는지 확인한다. 설정 실수로 규칙이 아무것도 못 보는 경우가 있었다(아래 주의 참고).

## 도구

- `bun run deps` — 계층 규칙 검사. 출력의 `N modules cruised`가 0이면 소스를 못 읽은 것이므로 통과로 보지 않는다.
- `bun run deps:graph` — 현재 의존 그래프를 mermaid로 출력한다. 리뷰에서 구조 변화를 볼 때 쓴다.
- `bun run knip` — 안 쓰는 파일·export·의존성, 선언하지 않은 의존성을 검사한다 (`knip.json`).

### 주의

- dependency-cruiser는 아직 TypeScript 7을 지원하지 않는다. 기본 `tsc` 파서는 소스를 하나도 읽지 못하고
  "위반 없음"으로 끝난다. 그래서 `parser: "swc"`(실험적)를 쓰고 `@swc/core`를 devDependency로 둔다.
  dependency-cruiser가 TypeScript 7을 지원하면 `tsc` 파서로 되돌리고 `@swc/core`와 `knip.json`의
  `ignoreDependencies`를 지운다.
- `exclude`를 넓게(`dist/` 등) 잡으면 npm 패키지 진입점까지 사라져 해당 패키지를 import해도 규칙이 보지 못한다.
- knip은 패키지 공개 API(`index.ts`)의 export를 미사용으로 보고하지 않는다. M1에서 usecases를 구현한 뒤
  `includeEntryExports`를 켜서 죽은 공개 API를 잡는 것을 검토한다.
