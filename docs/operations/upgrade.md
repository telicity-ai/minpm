# 업그레이드 (spec §8.2)

- D1 스키마는 `packages/metadata-d1/migrations/`의 순번 migration으로 올린다.
  적용 이력은 wrangler의 `d1_migrations` 테이블에, 현재 버전은 `settings.schema_version`에 기록한다.
- 코드의 `SCHEMA_VERSION`(`@minpm/metadata-d1`)은 최신 migration과 항상 일치해야 한다. 테스트가 이를 확인한다.
- destructive migration은 백업 필요 표시와 별도 승인을 요구한다.

## 배포 프로젝트에서 버전 올리기

[배포 프로젝트](deploy.md#배포-프로젝트)의 `@minpm/worker`와 `@minpm/metadata-d1`을 같은 새 버전으로 올린 뒤,
migration을 먼저 적용하고 배포한다. migration은 설치된 `node_modules/@minpm/metadata-d1/migrations`에서 읽는다.

```sh
bun add --exact @minpm/worker@<version> @minpm/metadata-d1@<version>
bunx wrangler d1 migrations apply DB --remote
bunx wrangler deploy
```

이 저장소의 `apps/worker`로 시험 배포한 Worker는 `apps/worker`에서 같은 두 명령(`bun run wrangler ...`)을 실행한다.

## migration별 주의

### 0004 (`SCHEMA_VERSION` 4): 토큰 권한 저장 형태 변경 — destructive

[ADR-07](../adr/ADR-07-ci-oidc-trusted-publishing.md) §5. `tokens`를 다시 만들고 `scopes_json`을 `permission`·`package_access` 컬럼과
`token_grants` 테이블로 옮긴다. 신뢰 정책(`trusted_publishers`)과 OIDC `jti`(`oidc_jtis`) 테이블도 만든다.

- **적용 전에 D1을 백업한다**([백업](backup.md)).
- 기존 토큰은 그대로 쓸 수 있다. 권한과 scope 제한은 변환해 옮긴다.
  이전 코드도 읽지 못하던 깨진 `scopes_json` 행은 아무것도 허용하지 않는 회수된 토큰으로 옮긴다(`minpm token list`에서 `revoked`).
- migration을 적용한 뒤 새 Worker를 배포하기 전까지, 이전 Worker는 토큰을 읽지 못해 인증이 필요한 요청에 500을 돌려준다
  (권한이 넓어지지 않고 닫힌다). 두 명령을 이어서 실행해 이 시간을 줄인다.
- 롤백하려면 백업에서 D1을 복원하고 이전 버전 Worker를 배포한다. 0004 이후 발급한 토큰과 신뢰 정책은 복원본에 없다.
