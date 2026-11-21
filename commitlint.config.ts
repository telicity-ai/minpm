// Conventional Commits rules. Checked by lefthook's commit-msg hook.
export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    // scope is the workspace package name. Omit scope for repo-wide changes.
    "scope-enum": [
      2,
      "always",
      [
        "worker",
        "cli",
        "registry-core",
        "storage-ports",
        "storage-r2",
        "metadata-d1",
        "protocol-tests",
        "e2e",
        "fault-injection",
        "deps",
        "release",
      ],
    ],
  },
};
