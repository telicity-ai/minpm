# 배포 (spec §8.1)

> 초안. `minpm deploy`가 구현되면(M3) 실제 절차로 채운다.

배포 소유자는 사용자의 Cloudflare 계정이다. 운영자에게 플랫폼 전체 Cloudflare 자격증명을 넘기는 방식은 쓰지 않는다.

## 절차

1. 사용자가 자신의 Cloudflare 계정으로 로그인하고 배포 권한을 승인한다.
2. R2 bucket, D1 database, Worker를 만들거나 기존 자원에 연결한다.
3. D1 migration을 적용하고 `TOKEN_PEPPER` secret을 주입한다.
4. bootstrap admin token을 로컬에 한 번만 출력한다.
5. registry hostname 또는 workers.dev 주소에서 `/-/ping`을 확인한다.
6. npm publish/install smoke test를 수행하고 클라이언트 설정 예시를 안내한다.

## 레지스트리 주소 정하기

`apps/worker/wrangler.jsonc`의 `vars.REGISTRY_URL`에 레지스트리 공개 주소를 적는다.

```jsonc
"vars": { "REGISTRY_URL": "https://npm.example.com/" }   // 또는 "https://example.com/npm/"
```

- 하위 경로를 쓰면 Worker는 그 경로 아래 요청만 처리한다. Worker route도 같은 경로(`example.com/npm/*`)로 연결한다.
- **첫 설치 전에 정한다.** lockfile에 tarball URL이 그대로 기록되므로 나중에 바꾸면 기존 lockfile을 갱신해야 한다 (§8.2).
- 대시보드에서 바꾼 vars는 다음 `wrangler deploy` 때 이 파일 값으로 덮어써진다. 반드시 이 파일에서 설정한다.
- 비워 두면 요청이 들어온 origin을 쓴다. custom domain과 workers.dev를 함께 열어 두면 클라이언트마다 다른 URL이 lockfile에 남을 수 있다.

## 수동 배포 (v0.1)

```sh
cd apps/worker
bun run wrangler login
bun run wrangler deploy                              # D1/R2는 database_id 생략 시 자동 프로비저닝
bun run wrangler d1 migrations apply DB --remote
openssl rand -hex 32 | bun run wrangler secret put TOKEN_PEPPER
```

## 확인할 것

- R2 bucket에 public URL(r2.dev, custom domain)이 없어야 한다 (§6.1).
- private 응답에 `Cache-Control: private, no-store`가 붙는지 확인한다.
