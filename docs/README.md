# 문서

## 결정 상태 (spec §1.4)

| ID     | 결정                                                                              | 상태               |
| ------ | --------------------------------------------------------------------------------- | ------------------ |
| ADR-01 | User-owned Cloudflare Worker + R2 + D1                                            | 채택               |
| ADR-02 | R2를 tarball 원본, D1을 가변 상태의 source of truth로 사용                        | 채택               |
| ADR-03 | Private scoped package 우선, 공개 패키지 fallback은 P1                            | 채택               |
| ADR-04 | 기존 native cache 통합 및 Local Agent                                             | 보류               |
| ADR-05 | AWS S3·MinIO 등 대체 Object Storage                                               | 어댑터 경계만 설계 |
| ADR-06 | [토큰 모델과 발급 경로](adr/ADR-06-token-issuance.md)                             | 채택               |
| ADR-07 | [CI OIDC 교환 (npm trusted publishing)](adr/ADR-07-ci-oidc-trusted-publishing.md) | 채택               |

## 마일스톤 (spec §11.1)

| 마일스톤            | 범위                                       | 출하 기준                         |
| ------------------- | ------------------------------------------ | --------------------------------- |
| M0 Protocol spike   | npm publish payload·packument·R2 상한 검증 | 실제 Worker에 8 MiB 게시 성공     |
| M1 Private Core     | D1 모델, R2, 인증, publish/read            | 표준 npm publish + install 성공   |
| M2 Compatibility    | pnpm/Yarn/Bun, tags, lockfiles             | 4개 설치 매트릭스 통과            |
| M3 Ops              | CLI, backup, reconcile, limits             | 새 계정 재배포·복구 검증          |
| P1 Public Proxy     | scope routing, upstream cache              | private fallback 차단 + 비용 상한 |
| P2 Storage adapters | S3/MinIO BlobStore                         | 계약·실환경 검증 후 결정          |

## 결정된 사항

스펙 이후에 확정한 항목. 스펙 본문과 다른 부분은 여기가 우선한다.

### URL 규칙: npm 레지스트리 표준을 따른다

- **레지스트리 주소는 운영자가 정한다.** 셀프 호스팅이므로 호스트와 하위 경로를 배포 프로젝트 `wrangler.jsonc`의 `REGISTRY_URL`로 지정한다
  (예: `https://npm.example.com/`, `https://example.com/npm/`). 비우면 요청 origin을 쓴다.
- **레지스트리 안의 경로는 registry.npmjs.org와 같다.**

  | 용도      | 경로                                                                 |
  | --------- | -------------------------------------------------------------------- |
  | packument | `/@scope%2fname` (클라이언트 기본), `/@scope/name`도 허용            |
  | 버전      | `/@scope/name/1.0.0`                                                 |
  | tarball   | `/@scope/name/-/name-1.0.0.tgz` (unscoped: `/name/-/name-1.0.0.tgz`) |
  | dist-tag  | `/-/package/@scope%2fname/dist-tags[/tag]`                           |

- packument의 `dist.tarball`은 `REGISTRY_URL` + 위 tarball 경로로 조회할 때마다 만든다. 클라이언트가 보낸 값은 저장하지 않는다.
- 스펙 §3.1 예시(`/@acme%2Fui/-/ui-1.0.0.tgz`) 대신 npm 표준 형태를 쓴다. 라우터는 호환을 위해 두 형태를 모두 받는다.

### 패키지 이름: npm 이름 규칙을 따른다

- npm 공식 검증기 [`validate-npm-package-name`](https://github.com/npm/validate-npm-package-name)을 그대로 쓴다.
- 게시는 신규 패키지 규칙(`validForNewPackages`), 조회는 기존 패키지 규칙(`validForOldPackages`)을 적용한다.
- 이름 형태는 `@organization/package-name`을 기본으로 한다. 어느 scope에 게시할 수 있는지는 이름 규칙이 아니라 정책(§7.1)에서 정한다.

## 열린 결정

스펙에서 확정되지 않았거나 서로 충돌하는 항목. 결정되면 이 표에서 지우고 코드/스펙에 반영한다.

| 항목               | 현재 상태                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FAILED 버전 재게시 | `UNIQUE(package_id, version)` 때문에 FAILED 행이 남으면 같은 버전을 다시 예약할 수 없다. 재사용(행 갱신) 여부를 정한다.                                             |
| 8 MiB 게시 상한    | M0 벤치마크 후 재결정 (§11.2).                                                                                                                                      |
| Unpublish          | v0.1 미지원, immutable version (§11.2).                                                                                                                             |
| 사용자별 권한 제한 | 셀프 발급 상한을 올리는 규칙(Access 그룹, scope·패키지별 권한, RBAC). 별도 ADR로 정한다. 그때까지 셀프 발급은 `read`만 ([ADR-06](adr/ADR-06-token-issuance.md) §5). |

## 구조

- [아키텍처](architecture.md) — 계층, 패키지 이름 해석의 소유, 의존 규칙(dependency-cruiser)과 knip

## 운영

- [배포](operations/deploy.md) — 별도 배포 프로젝트, 바인딩 계약, 첫 배포
- [CI에서 게시하기](operations/ci-publishing.md) — npm trusted publishing(GitHub Actions OIDC)과 `minpm trust`
- [백업](operations/backup.md)
- [복원·이전](operations/restore.md)
- [업그레이드](operations/upgrade.md)
- [릴리스](operations/release.md) — `@minpm/*` 버전과 게시 절차
