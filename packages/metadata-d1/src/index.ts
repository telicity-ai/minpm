export { D1AuthStore } from "./d1-auth-store.ts";
export { D1MetadataStore } from "./d1-metadata-store.ts";

/** migrations/ 에 적용된 최신 스키마 버전. settings.schema_version과 일치해야 한다 (§8.2). */
export const SCHEMA_VERSION = 4;
