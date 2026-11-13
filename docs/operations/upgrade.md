# 업그레이드 (spec §8.2)

- D1 스키마는 `packages/metadata-d1/migrations/`의 순번 migration으로 올린다.
  적용 이력은 wrangler의 `d1_migrations` 테이블에, 현재 버전은 `settings.schema_version`에 기록한다.
- 코드의 `SCHEMA_VERSION`(`@minpm/metadata-d1`)은 최신 migration과 항상 일치해야 한다. 테스트가 이를 확인한다.
- destructive migration은 백업 필요 표시와 별도 승인을 요구한다.

```sh
cd apps/worker
bun run wrangler d1 migrations apply DB --remote
bun run wrangler deploy
```
