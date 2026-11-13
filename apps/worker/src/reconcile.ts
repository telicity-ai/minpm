/**
 * 임대가 만료된 STAGING 버전을 검사해 복구하거나 FAILED로 바꾼다 (§5.2).
 * blob은 참조 여부를 확인하기 전에 즉시 삭제하지 않는다 (INV-6).
 *
 * TODO(M3): MetadataStore에 reconcile용 조회/전이 메서드를 추가한 뒤 구현한다.
 */
export async function reconcileStaging(_env: Env): Promise<void> {}
