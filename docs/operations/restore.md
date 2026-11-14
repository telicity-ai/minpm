# 복원·이전 (spec §8.2)

> 초안. `minpm backup import`가 구현되면(M3) 실제 절차로 채운다.

1. 대상 Cloudflare 계정에 레지스트리를 배포한다 ([배포](deploy.md)). 기존 토큰을 그대로 쓰려면 원래 `TOKEN_PEPPER`를 넣는다.
2. export의 blob과 D1 덤프를 가져온다.
3. 각 버전의 `integrity`와 blob 내용을 대조해 검증한다.
4. metadata의 `dist.tarball` URL은 요청 hostname으로 생성되므로 새 도메인에 맞게 자동으로 바뀐다.

## lockfile 주의

기존 lockfile에 기록된 tarball URL은 자동으로 바뀌지 않는다. hostname을 유지하거나 lockfile을 갱신해야 한다.
