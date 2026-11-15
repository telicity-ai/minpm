import type { AuthDeps, GitHubOidcClaims, PackageName, Principal, RegistryDeps } from "@minpm/registry-core";

export interface RequestContext {
  request: Request;
  env: Env;
  /** 인증을 통과한 뒤에만 만들어진다 (INV-4). */
  deps: RegistryDeps;
  /** 인증된 호출자. `permission: null`(공개) 라우트에서는 null이다. */
  principal: Principal | null;
  /** dist.tarball 등 공개 URL의 기준. REGISTRY_URL, 없으면 요청 origin. pathname은 `/`로 끝난다. */
  registryUrl: URL;
}

/** Cloudflare Access가 로그인시키고 Worker가 JWT 서명을 검증한 사람 (ADR-06 §1). */
export interface AccessIdentity {
  email: string;
}

/**
 * `auth: "flow"` 라우트의 핸들러가 받는 값 (ADR-06 §6).
 * auth 상태 포트(`AuthDeps`)만 있다. 패키지 데이터 포트(`RegistryDeps`)와 바인딩(`env`)은 없으므로
 * 이 핸들러는 R2와 D1의 패키지 테이블에 닿을 수 없다 (INV-4 예외의 경계).
 */
export interface FlowContext {
  request: Request;
  auth: AuthDeps;
  registryUrl: URL;
}

/** `auth: "access"` 라우트의 핸들러가 받는 값. 게이트가 Access JWT를 검증한 뒤에만 만든다. */
export interface AccessContext extends FlowContext {
  identity: AccessIdentity;
}

/**
 * `auth: "oidc"` 라우트(CI OIDC 교환, ADR-07)의 핸들러가 받는 값.
 * 게이트가 패키지 이름과 OIDC JWT 서명·`iss`·`aud`·`exp`를 검증한 뒤에만 만든다.
 */
export interface OidcContext extends FlowContext {
  pkg: PackageName;
  claims: GitHubOidcClaims;
}
