/**
 * 초기 tarball 크기 상한. Cloudflare 공식 최대치가 아닌 설계값이며,
 * M0 메모리·CPU 벤치마크 후 재결정한다 (§4.3, §11.2).
 */
export const MAX_TARBALL_BYTES = 8 * 1024 * 1024;

/** STAGING 예약의 임대 시간. 만료되면 reconcile이 복구하거나 FAILED로 바꾼다 (§5.2). */
export const STAGING_LEASE_MS = 15 * 60 * 1000;
