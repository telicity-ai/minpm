import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  dts: false,
  // Internal packages are exported as TypeScript source, so bundle them into the published artifact.
  deps: { alwaysBundle: [/^@minpm\//] },
});
