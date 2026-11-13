# 백업 (spec §8.2)

> 초안. `minpm backup export`가 구현되면(M3) 실제 절차로 채운다.

- 백업 대상은 D1 메타데이터 덤프와 R2의 `blobs/sha512/*.tgz` 객체다.
- export 결과는 `exports/<snapshot-id>/metadata.jsonl`(선택)과 blob 목록으로 구성한다 (§3.1).
- 제품을 제거해도 사용자 데이터는 자동 삭제하지 않는다. R2/D1 삭제는 별도의 명시적 동작으로만 수행한다.
