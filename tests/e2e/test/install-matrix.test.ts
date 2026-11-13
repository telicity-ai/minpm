import { describe, it } from "vitest";

/**
 * v0.1 클라이언트 호환성 매트릭스 (§10.1, NFR-05).
 *
 * 구현 방향: `wrangler dev`로 띄운 레지스트리에 대해, 클라이언트별 fixture 프로젝트를
 * 테스트 시점에 임시 디렉터리에 생성해 설치한다. 저장소에 중첩 프로젝트를 커밋하지 않는다
 * (상위 디렉터리의 package.json·packageManager·workspaces 설정이 각 클라이언트의 동작에 섞여 들지 않게 한다).
 */
const CLIENTS = ["npm", "pnpm", "yarn-modern", "bun"] as const;

const INSTALL_SCENARIOS = [
  "scoped private package install",
  "transitive deps install",
  "private token usage",
  "dist-tag / integrity",
  "existing lockfile resolution",
] as const;

for (const client of CLIENTS) {
  describe(client, () => {
    for (const scenario of INSTALL_SCENARIOS) {
      it.todo(scenario);
    }
    // v0.1 정식 publish 지원은 npm 기준이다. 나머지는 탐색 결과로 확정한다.
    it.todo(client === "npm" ? "native publish (required)" : "native publish (exploratory)");
  });
}

describe("namespace routing", () => {
  it.todo("reserved private scope는 미발견이어도 npmjs.org로 나가지 않는다 (§7.1, §10.2)");
});
