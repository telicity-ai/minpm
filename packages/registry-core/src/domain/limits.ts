/**
 * 초기 tarball 크기 상한. Cloudflare 공식 최대치가 아닌 설계값이며,
 * M0 메모리·CPU 벤치마크 후 재결정한다 (§4.3, §11.2).
 */
export const MAX_TARBALL_BYTES = 8 * 1024 * 1024;

/**
 * `npm publish` PUT 본문 상한. tarball이 base64(4/3배)로 들어가고 manifest·readme가 더해진다.
 * 본문을 읽기 전에 Content-Length와 스트리밍 길이로 검사한다 (§4.3, §10.2).
 */
export const MAX_PUBLISH_BODY_BYTES = Math.ceil((MAX_TARBALL_BYTES * 4) / 3) + 1024 * 1024;

/** publish 본문 JSON의 최대 중첩 깊이 (§10.2). */
export const MAX_JSON_DEPTH = 32;

/** STAGING 예약의 임대 시간. 만료되면 reconcile이 복구하거나 FAILED로 바꾼다 (§5.2). */
export const STAGING_LEASE_MS = 15 * 60 * 1000;

/** 토큰 수명 (ADR-06 §4, 초기값). 만료 없는 토큰은 만들지 않는다. admin은 CLI로만 발급한다. */
export const TOKEN_TTL_DAYS = {
  read: { default: 90, max: 180 },
  publish: { default: 30, max: 90 },
  admin: { default: 7, max: 30 },
} as const;

/** `minpm login`의 일회용 code 수명 (ADR-06 §3). 승인 직후 CLI가 바로 교환하므로 짧게 둔다. */
export const AUTH_CODE_TTL_MS = 60 * 1000;
