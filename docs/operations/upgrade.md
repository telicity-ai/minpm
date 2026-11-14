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
