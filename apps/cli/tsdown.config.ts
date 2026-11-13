import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  dts: false,
  // 내부 패키지는 TS 소스로 export되므로 배포물에 함께 번들한다.
  deps: { alwaysBundle: [/^@minpm\//] },
});
