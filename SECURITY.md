# 보안 정책

minpm은 private 패키지와 인증 토큰을 다루는 레지스트리다. 취약점 제보를 환영한다.

## 지원 버전

1.0 전에는 가장 최근 minor 버전만 보안 수정을 받는다.

| 버전  | 지원 |
| ----- | ---- |
| 0.1.x | ✅   |

## 취약점 알리기

**공개 이슈, PR, Discussions에 올리지 않는다.**

GitHub의 비공개 취약점 제보를 쓴다. 저장소의
[Security 탭 → Report a vulnerability](https://github.com/telicity-ai/minpm/security/advisories/new)에서 작성한다.

제보에 아래 내용이 있으면 확인이 빠르다.

- 영향받는 패키지와 버전 (`@minpm/worker`, `@minpm/cli` 등)
- 재현 절차나 개념 증명
- 예상되는 영향 (예: 인증 없이 tarball 읽기, 다른 scope에 게시)
- 배포 형태 (호스트 루트 / 하위 경로, Cloudflare Access 사용 여부)

실제 토큰, pepper, 사내 패키지 내용은 제보에 넣지 않는다. 가짜 값으로 바꿔서 보낸다.

## 처리 과정

- 영업일 기준 3일 안에 접수를 확인한다.
- 확인된 취약점은 수정 버전을 내고 GitHub Security Advisory로 공개한다.
- 수정이 나오기 전에는 내용을 공개하지 않기를 부탁한다. 제보자가 원하면 advisory에 이름을 적는다.

## 범위

대상

- 인증·권한 우회: 인증 전에 R2/D1을 조회함, 토큰 권한이나 scope 제한을 벗어남
- `minpm login`(Cloudflare Access JWT 검증, PKCE, 일회용 code)과 CI OIDC 교환(JWT 검증, 신뢰 정책)의 결함
- 토큰·pepper·Authorization 헤더가 로그나 응답에 노출됨
- private 응답이 공유 캐시에 저장됨
- 경로·패키지 이름 처리의 결함: 다른 패키지의 tarball을 읽거나 덮어씀, 게시된 버전을 바꿈
- `@minpm/cli`가 토큰을 저장하거나 `.npmrc`를 고치는 과정의 결함

대상이 아닌 것

- 운영자의 배포 설정에서 생긴 문제. 예: `workers_dev`를 켜 둠, R2 bucket을 public으로 엶, pepper를 유출함.
  배포할 때 지켜야 할 설정은 [배포 문서](docs/operations/deploy.md)에 있다. 문서가 틀리거나 위험한 설정을 권하면 그것은 제보 대상이다.
- Cloudflare 플랫폼(Workers, R2, D1, Access) 자체의 취약점. Cloudflare에 제보한다.
- 의존성의 취약점 중 minpm에서 실제로 닿지 않는 것
- 인증된 `publish` 권한자가 자기 scope에 올린 패키지의 내용
