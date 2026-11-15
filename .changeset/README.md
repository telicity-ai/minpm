# Changesets

배포하는 패키지(`@minpm/storage-ports`, `registry-core`, `storage-r2`, `metadata-d1`, `worker`, `cli`)의 버전을 관리한다.
여섯 패키지는 `fixed` 그룹이라 항상 같은 버전으로 함께 올라간다. 배포 프로젝트가 `@minpm/worker`와 `@minpm/metadata-d1`을 같은 버전으로 고정하기 때문이다.

- 패키지 동작을 바꾸는 PR에 `bun run changeset`으로 만든 파일을 넣는다.
- 절차는 [릴리스 문서](../docs/operations/release.md)에 있다.
